import "dotenv/config";
import { appendFileSync, existsSync } from "node:fs";
import {
  Address,
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  nativeToScVal,
  Operation,
  rpc,
  scValToNative,
  Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import {
  FRIENDBOT_URL,
  buildInvoke,
  cancelOrder,
  createDca,
  createTrigger,
  createVault,
  decodeEvent,
  deposit,
  getAquariusQuote,
  getConfig,
  getOrder,
  listOrders,
  loadDeployment,
  readOraclePrice,
  repoPath,
  submitSigned,
  TESTNET_PASSPHRASE,
  tokenBalance,
  withdraw,
  type Deployment,
  type Order,
} from "@autopilot/sdk";
import { openStore } from "../apps/keeper/src/db.js";
import { createChainCtx, readVaultSnapshot } from "../apps/keeper/src/chain.js";
import { tick } from "../apps/keeper/src/loop.js";

const DATA_DIR = process.env.DATA_DIR ?? "./data";
const EVIDENCE_PATH = repoPath("docs/evidence.md");
const NETWORK_PASSPHRASE = TESTNET_PASSPHRASE;
const XLM = 10_000_000n;
const QUOTE = 10_000_000n;
/** XLM sold per trigger order in the e2e run (small demo amount). */
const SELL_XLM_AMOUNT = 5n * XLM;
const MAX_SELL_SLIPPAGE_BPS = 200;

function log(line: string): void {
  console.log(`[e2e] ${line}`);
}

/** A local failed attempt with OrderNotActive means another keeper filled the order first. */
function isAnotherKeeperWon(reason: string | null): boolean {
  return Boolean(reason && /OrderNotActive/.test(reason));
}

function requireSecret(name: string): Keypair {
  const value = process.env[name];
  if (!value || !/^S[A-Z2-7]{55}$/.test(value)) {
    throw new Error(`${name} is required`);
  }
  return Keypair.fromSecret(value);
}

async function ensureFunded(server: rpc.Server, kp: Keypair): Promise<void> {
  try {
    await server.getAccount(kp.publicKey());
    return;
  } catch {
    // fund below
  }
  log(`funding ${kp.publicKey()} with Friendbot (testnet only)`);
  const res = await fetch(`${FRIENDBOT_URL}/?addr=${encodeURIComponent(kp.publicKey())}`);
  if (!res.ok) throw new Error(`Friendbot failed with HTTP ${res.status}`);
  for (let i = 0; i < 20; i += 1) {
    try {
      await server.getAccount(kp.publicKey());
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  throw new Error("account not visible after Friendbot funding");
}

interface SentTx {
  hash: string;
  returnValue: unknown;
  ledger: number;
}

async function send(server: rpc.Server, tx: Transaction, signer: Keypair): Promise<SentTx> {
  tx.sign(signer);
  const res = await submitSigned(server, tx);
  if (res.status !== "SUCCESS") {
    throw new Error(`tx failed: ${res.hash} ${res.error ?? res.status}`);
  }
  const full = await server.getTransaction(res.hash);
  if (full.status !== "SUCCESS") throw new Error(`tx ${res.hash} not successful`);
  return {
    hash: res.hash,
    returnValue: full.returnValue ? scValToNative(full.returnValue) : undefined,
    ledger: Number(full.ledger ?? 0),
  };
}

async function evidence(when: string, ledger: number, hash: string, proves: string): Promise<void> {
  if (!existsSync(EVIDENCE_PATH)) {
    appendFileSync(
      EVIDENCE_PATH,
      "# Testnet evidence\n\n| Date (UTC) | Ledger | Tx | What it proves |\n|---|---|---|---|\n",
    );
  }
  appendFileSync(
    EVIDENCE_PATH,
    `| ${when} | ${ledger} | \`${hash}\` | ${proves} |\n`,
  );
  log(`evidence: ${proves} (${hash})`);
}

function amountArg(value: bigint): xdr.ScVal {
  return nativeToScVal(value, { type: "i128" });
}
function addressArg(value: string): xdr.ScVal {
  return Address.fromString(value).toScVal();
}

async function waitFor<T>(
  label: string,
  timeoutMs: number,
  stepMs: number,
  fn: () => Promise<T | null>,
): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const result = await fn();
    if (result !== null) return result;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error(`timeout waiting for ${label}`);
}

async function main(): Promise<void> {
  const deployment: Deployment = loadDeployment();
  const Q = deployment.quoteAsset.code;
  if (!deployment.factory) throw new Error("deployment.factory is empty. Run `npm run deploy` first.");
  const server = new rpc.Server(deployment.rpcUrl);
  const keeper = requireSecret("KEEPER_SECRET");
  const admin = requireSecret("ADMIN_SECRET");
  await ensureFunded(server, keeper);

  const owner = Keypair.random();
  await ensureFunded(server, owner);
  log(`owner: ${owner.publicKey()}`);

  // 0. A classic G account needs a quote asset trustline before it can hold USDC.
  // The keeper needs one too: when an order sells XLM, the keeper fee is paid
  // in USDC and the vault transfer fails without a trustline.
  {
    const horizon = new Horizon.Server(deployment.horizonUrl);
    const asset = new Asset(deployment.quoteAsset.code, deployment.quoteAsset.issuer);
    for (const [label, kp] of [
      ["owner", owner],
      ["keeper (for fee income)", keeper],
    ] as const) {
      const account = await horizon.loadAccount(kp.publicKey());
      const has = account.balances.some(
        (b) =>
          (b.asset_type === "credit_alphanum4" || b.asset_type === "credit_alphanum12") &&
          "asset_code" in b &&
          b.asset_code === deployment.quoteAsset.code &&
          b.asset_issuer === deployment.quoteAsset.issuer,
      );
      if (has) continue;
      const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
        .addOperation(Operation.changeTrust({ asset }))
        .setTimeout(60)
        .build();
      tx.sign(kp);
      await horizon.submitTransaction(tx);
      log(`${label} ${Q} trustline created`);
    }
  }

  // 1. Send testnet USDC to the owner from the faucet reserve.
  // The official testnet USDC issuer key is not ours, so there is no mint.
  {
    const tx = await buildInvoke(
      server,
      NETWORK_PASSPHRASE,
      admin.publicKey(),
      deployment.quoteAsset.sac,
      "transfer",
      [addressArg(admin.publicKey()), addressArg(owner.publicKey()), amountArg(50n * QUOTE)],
    );
    const res = await send(server, tx, admin);
    await evidence(
      new Date().toISOString().slice(0, 10),
      res.ledger,
      res.hash,
      `sent 50 testnet ${Q} to the demo owner from the faucet reserve (testnet asset, no real value)`,
    );
  }

  // 2. Create a vault from the factory.
  const vaultRes = await (async () => {
    const tx = await createVault(server, NETWORK_PASSPHRASE, owner.publicKey(), deployment.factory, owner.publicKey(), {
      maxSlippageBps: 200,
      maxOracleAgeSecs: 300,
    });
    return send(server, tx, owner);
  })();
  const vault = String(vaultRes.returnValue ?? "");
  if (!vault.startsWith("C")) throw new Error("create_vault did not return a contract id");
  await evidence(new Date().toISOString().slice(0, 10), vaultRes.ledger, vaultRes.hash, `factory created vault ${vault}`);
  log(`vault: ${vault}`);

  const db = await openStore({
    dataDir: DATA_DIR,
    databaseUrl: process.env.DATABASE_URL?.trim() || undefined,
  });
  const vaultRow = await db.upsertVault({
    contractId: vault,
    owner: owner.publicKey(),
    now: Math.floor(Date.now() / 1000),
  });

  const config = await getConfig(server, NETWORK_PASSPHRASE, owner.publicKey(), vault);
  if (config.owner !== owner.publicKey()) throw new Error("vault owner mismatch");
  if (config.paused) throw new Error("new vault is paused");

  // 3. Deposit XLM and USDC.
  {
    const tx = await deposit(server, NETWORK_PASSPHRASE, owner.publicKey(), vault, deployment.xlm, 100n * XLM);
    const res = await send(server, tx, owner);
    await evidence(new Date().toISOString().slice(0, 10), res.ledger, res.hash, "owner deposited 100 XLM into the vault");
  }
  {
    const tx = await deposit(server, NETWORK_PASSPHRASE, owner.publicKey(), vault, deployment.quoteAsset.sac, 40n * QUOTE);
    const res = await send(server, tx, owner);
    await evidence(
      new Date().toISOString().slice(0, 10),
      res.ledger,
      res.hash,
      `owner deposited 40 testnet ${Q} into the vault`,
    );
  }

  const chain = createChainCtx({
    rpcUrl: deployment.rpcUrl,
    aquariusUrl: process.env.AQUARIUS_API_URL ?? "https://amm-api-testnet.aqua.network/api/external/v2",
    networkPassphrase: NETWORK_PASSPHRASE,
    keeperSecret: keeper.secret(),
  });

  // The testnet RPC can answer with a transient error object; retry the read a few times.
  const readOracle = async () => {
    let last: unknown;
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      try {
        return await readOraclePrice(server, deployment.oracle, keeper.publicKey(), {
          networkPassphrase: NETWORK_PASSPHRASE,
        });
      } catch (err) {
        last = err;
        const detail = err instanceof Error ? err.message : JSON.stringify(err).slice(0, 200);
        log(`oracle read failed (attempt ${attempt}/5): ${detail}`);
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
    throw last instanceof Error ? last : new Error(`oracle read failed: ${JSON.stringify(last)}`);
  };

  // The official testnet USDC pools are shared and trade far from the Reflector USD oracle.
  // The e2e does not move them: the keeper quotes the Aquarius router and the vault
  // enforces the oracle floor, so each fill must still pay at least the floor.
  const alignPool = async (_side: "below" | "above", why: string): Promise<void> => {
    const oracle = await readOracle();
    log(`oracle ${oracle.price7} before ${why}; shared testnet USDC pools are not moved`);
  };

  // 4. DCA buy: 10 USDC -> XLM, budget 10 USDC (exactly one run), every 60 s. With a one-run
  // budget the order is Completed after the single fill, so the public Railway keeper can
  // never fill a second run on the shared factory vault.
  const dcaRes = await (async () => {
    // The demo pool price can sit up to the 200 bps slip cap away from the oracle after buys.
    const tx = await createDca(server, NETWORK_PASSPHRASE, owner.publicKey(), vault, {
      tokenIn: deployment.quoteAsset.sac,
      tokenOut: deployment.xlm,
      amountPerRun: 10n * QUOTE,
      totalBudget: 10n * QUOTE,
      intervalSecs: 60,
      maxSlippageBps: 200,
    });
    return send(server, tx, owner);
  })();
  const dcaId = BigInt(dcaRes.returnValue as bigint);
  await evidence(
    new Date().toISOString().slice(0, 10),
    dcaRes.ledger,
    dcaRes.hash,
    `created DCA order #${dcaId}: 10 ${Q} -> XLM every 60 s, budget 10 ${Q}`,
  );
  log(`dca order id: ${dcaId}`);

  const before = await getOrder(server, NETWORK_PASSPHRASE, keeper.publicKey(), vault, dcaId);
  log(`dca next_run_at ${before.nextRunAt} (${new Date(before.nextRunAt * 1000).toISOString()})`);

  // XLM buys pass the oracle floor only when the pool is at or below the oracle.
  await alignPool("below", "DCA buy");

  // Fallback proof of a fill when the public Railway keeper wins the race: the local SQLite
  // history cursor can move past a ledger before the RPC returns its events, so read the
  // order_executed event for this order from chain, starting at the order creation ledger.
  const findFillTx = async (orderId: bigint, fromLedger: number): Promise<string | null> => {
    const latest = await server.getLatestLedger();
    let start = Math.max(1, fromLedger);
    while (start <= latest.sequence) {
      const end = Math.min(latest.sequence, start + 9999);
      const res = await server.getEvents({
        startLedger: start,
        endLedger: end,
        filters: [{ type: "contract", contractIds: [vault] }],
        limit: 100,
      });
      for (const raw of res.events) {
        const ev = decodeEvent(raw);
        if (ev.name === "order_executed" && String(ev.topics[0]) === orderId.toString() && ev.txHash) {
          return ev.txHash;
        }
      }
      start = end + 1;
    }
    return null;
  };

  // 5. Wait until due and let the keeper tick execute it (no manual execute call).
  await waitFor(
    "dca next_run_at",
    90_000,
    5000,
    async () => {
      const order = await getOrder(server, NETWORK_PASSPHRASE, keeper.publicKey(), vault, dcaId);
      const now = Math.floor(Date.now() / 1000);
      return now >= order.nextRunAt + 2 ? true : null;
    },
  );

  const dcaAttempt = await waitFor(
    "keeper to fill DCA",
    240_000,
    10_000,
    async () => {
      await tick(db, chain, {
        maxOrderXlm: 20,
        log: (line) => log(`keeper: ${line}`),
      });
      // Any successful fill for this order counts: the local keeper or the public Railway
      // keeper (its fill is imported from chain events with the event time, which can be
      // older than a later local waiting row, so check for an ok row directly).
      const ok = await db.getOkAttempt(vaultRow.id, dcaId);
      if (ok && ok.tx_hash) return ok;
      const onChain = await getOrder(server, NETWORK_PASSPHRASE, keeper.publicKey(), vault, dcaId);
      if (onChain.status === "completed") {
        const txHash = await findFillTx(dcaId, dcaRes.ledger);
        if (txHash) return { tx_hash: txHash };
      }
      const last = await db.getLastAttempt(vaultRow.id, dcaId);
      if (last && last.result === "failed") {
        if (isAnotherKeeperWon(last.reason)) return null;
        throw new Error(`keeper attempt failed: ${last.reason ?? "unknown"}`);
      }
      return null;
    },
  );
  const dcaFull = await server.getTransaction(dcaAttempt.tx_hash ?? "");
  await evidence(
    new Date().toISOString().slice(0, 10),
    "ledger" in dcaFull ? Number(dcaFull.ledger) : 0,
    dcaAttempt.tx_hash ?? "",
    `keeper filled DCA order #${dcaId} (10 ${Q} -> XLM) with no manual execute call`,
  );

  // Strict one-fill check: the 10 USDC budget is spent in exactly one run and the order is Completed.
  const afterDca = await getOrder(server, NETWORK_PASSPHRASE, keeper.publicKey(), vault, dcaId);
  if (afterDca.remainingIn !== 0n) {
    throw new Error(`unexpected remaining_in ${afterDca.remainingIn} (expected 0 after one run)`);
  }
  if (afterDca.status !== "completed") {
    throw new Error(`DCA order should be completed after one run: ${afterDca.status}`);
  }
  if (afterDca.nextRunAt <= before.nextRunAt) throw new Error("next_run_at did not advance");
  const snapAfterDca = await readVaultSnapshot(chain, vault);
  log(
    `after DCA: remaining ${afterDca.remainingIn}, next_run_at ${afterDca.nextRunAt}, balances XLM ${snapAfterDca.balances.xlm} ${Q} ${snapAfterDca.balances.quote}`,
  );

  // 6. Cancel a separate long-interval DCA order. Its first run is 3600 s away, so the public
  // Railway keeper cannot fill it (or complete it) before the owner cancels it.
  const cancelOrderRes = await (async () => {
    const tx = await createDca(server, NETWORK_PASSPHRASE, owner.publicKey(), vault, {
      tokenIn: deployment.xlm,
      tokenOut: deployment.quoteAsset.sac,
      amountPerRun: 5n * XLM,
      totalBudget: 5n * XLM,
      intervalSecs: 3600,
      maxSlippageBps: 100,
    });
    return send(server, tx, owner);
  })();
  const cancelId = BigInt(cancelOrderRes.returnValue as bigint);
  await evidence(
    new Date().toISOString().slice(0, 10),
    cancelOrderRes.ledger,
    cancelOrderRes.hash,
    `created DCA order #${cancelId}: 5 XLM -> ${Q} every 3600 s, budget 5 XLM (for the cancel test)`,
  );
  {
    const tx = await cancelOrder(server, NETWORK_PASSPHRASE, owner.publicKey(), vault, cancelId);
    const res = await send(server, tx, owner);
    await evidence(
      new Date().toISOString().slice(0, 10),
      res.ledger,
      res.hash,
      `owner cancelled DCA order #${cancelId} (long-interval order, never due)`,
    );
  }
  const cancelled = await getOrder(server, NETWORK_PASSPHRASE, keeper.publicKey(), vault, cancelId);
  if (cancelled.status !== "cancelled") throw new Error(`cancel did not work: ${cancelled.status}`);

  // 7. Buy-the-dip trigger: 10 USDC -> XLM when price <= target (target set 5% above the fresh oracle price).
  const oraclePrice = await readOracle();
  log(`oracle price7: ${oraclePrice.price7} (raw ${oraclePrice.rawPrice}, updatedAt ${oraclePrice.updatedAt})`);
  const target = (oraclePrice.price7 * 105n) / 100n;
  const triggerRes = await (async () => {
    // Buy direction uses the 200 bps slip cap: the demo pool can sit near the oracle floor after buys.
    const tx = await createTrigger(server, NETWORK_PASSPHRASE, owner.publicKey(), vault, {
      tokenIn: deployment.quoteAsset.sac,
      tokenOut: deployment.xlm,
      amountIn: 10n * QUOTE,
      triggerPrice: target,
      direction: "below",
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      maxSlippageBps: 200,
    });
    return send(server, tx, owner);
  })();
  const triggerId = BigInt(triggerRes.returnValue as bigint);
  await evidence(
    new Date().toISOString().slice(0, 10),
    triggerRes.ledger,
    triggerRes.hash,
    `created buy-the-dip trigger #${triggerId}: buy XLM with 10 ${Q} when price7 <= ${target}`,
  );

  const triggerAttempt = await waitFor(
    "keeper to fill trigger",
    240_000,
    10_000,
    async () => {
      await tick(db, chain, {
        maxOrderXlm: 20,
        log: (line) => log(`keeper: ${line}`),
      });
      const ok = await db.getOkAttempt(vaultRow.id, triggerId);
      if (ok && ok.tx_hash) return ok;
      const onChain = await getOrder(server, NETWORK_PASSPHRASE, keeper.publicKey(), vault, triggerId);
      if (onChain.status === "completed") {
        const txHash = await findFillTx(triggerId, triggerRes.ledger);
        if (txHash) return { tx_hash: txHash };
      }
      const last = await db.getLastAttempt(vaultRow.id, triggerId);
      if (last && last.result === "failed") {
        if (isAnotherKeeperWon(last.reason)) return null;
        throw new Error(`keeper trigger failed: ${last.reason ?? "unknown"}`);
      }
      return null;
    },
  );
  const triggerFull = await server.getTransaction(triggerAttempt.tx_hash ?? "");
  await evidence(
    new Date().toISOString().slice(0, 10),
    "ledger" in triggerFull ? Number(triggerFull.ledger) : 0,
    triggerAttempt.tx_hash ?? "",
    `keeper filled buy-the-dip trigger #${triggerId}`,
  );
  const triggerAfter = await getOrder(server, NETWORK_PASSPHRASE, keeper.publicKey(), vault, triggerId);
  if (triggerAfter.status !== "completed") throw new Error(`trigger did not complete: ${triggerAfter.status}`);

  // 8 and 9. Sell-XLM triggers: limit sell (above target) and stop-loss (below target).
  // Both targets sit on the firing side of the fresh oracle price, and the pool is moved
  // 150 bps above the oracle so the XLM sell quote passes the oracle floor.
  const runSellTrigger = async (kind: string, direction: "above" | "below", targetBpsOfOracle: bigint) => {
    await alignPool("above", kind);
    const oracle = await readOracle();
    log(`${kind}: oracle price7 ${oracle.price7} (updatedAt ${oracle.updatedAt})`);
    const target = (oracle.price7 * targetBpsOfOracle) / 100n;
    const condition = direction === "above" ? ">=" : "<=";
    const res = await (async () => {
      const tx = await createTrigger(server, NETWORK_PASSPHRASE, owner.publicKey(), vault, {
        tokenIn: deployment.xlm,
        tokenOut: deployment.quoteAsset.sac,
        amountIn: SELL_XLM_AMOUNT,
        triggerPrice: target,
        direction,
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
        maxSlippageBps: MAX_SELL_SLIPPAGE_BPS,
      });
      return send(server, tx, owner);
    })();
    const id = BigInt(res.returnValue as bigint);
    await evidence(
      new Date().toISOString().slice(0, 10),
      res.ledger,
      res.hash,
      `created ${kind} trigger #${id}: sell 5 XLM for ${Q} when price7 ${condition} ${target}`,
    );

    const attempt = await waitFor(
      `keeper to fill ${kind}`,
      240_000,
      10_000,
      async () => {
        await tick(db, chain, {
          maxOrderXlm: 20,
          log: (line) => log(`keeper: ${line}`),
        });
        const ok = await db.getOkAttempt(vaultRow.id, id);
        if (ok && ok.tx_hash) return ok;
        const onChain = await getOrder(server, NETWORK_PASSPHRASE, keeper.publicKey(), vault, id);
        if (onChain.status === "completed") {
          const txHash = await findFillTx(id, res.ledger);
          if (txHash) return { tx_hash: txHash };
        }
        const last = await db.getLastAttempt(vaultRow.id, id);
        if (last && last.result === "failed") {
          if (isAnotherKeeperWon(last.reason)) return null;
          throw new Error(`keeper ${kind} failed: ${last.reason ?? "unknown"}`);
        }
        return null;
      },
    );
    const full = await server.getTransaction(attempt.tx_hash ?? "");
    await evidence(
      new Date().toISOString().slice(0, 10),
      "ledger" in full ? Number(full.ledger) : 0,
      attempt.tx_hash ?? "",
      `keeper filled ${kind} trigger #${id} (5 XLM -> ${Q}, price7 ${condition} ${target})`,
    );
    const after = await getOrder(server, NETWORK_PASSPHRASE, keeper.publicKey(), vault, id);
    if (after.status !== "completed") throw new Error(`${kind} did not complete: ${after.status}`);
    const amountOut = "amount_out" in attempt ? attempt.amount_out : undefined;
    log(`${kind} trigger #${id}: completed, amount_out ${amountOut ?? "n/a"}`);
  };

  // Limit sell: 5% below the oracle price, so the oracle price is at or above the target.
  await runSellTrigger("limit sell", "above", 95n);
  // Stop-loss: 5% above the oracle price, so the oracle price is at or below the target.
  await runSellTrigger("stop-loss", "below", 105n);

  // 10. Withdraw everything back to the owner.
  const snap = await readVaultSnapshot(chain, vault);
  for (const [asset, amount, label] of [
    [deployment.quoteAsset.sac, snap.balances.quote, Q],
    [deployment.xlm, snap.balances.xlm, "XLM"],
  ] as const) {
    if (amount <= 0n) continue;
    const tx = await withdraw(server, NETWORK_PASSPHRASE, owner.publicKey(), vault, asset, amount);
    const res = await send(server, tx, owner);
    await evidence(
      new Date().toISOString().slice(0, 10),
      res.ledger,
      res.hash,
      `owner withdrew ${amount} raw ${label} from the vault`,
    );
  }
  const finalSnapshot = await readVaultSnapshot(chain, vault);
  if (finalSnapshot.balances.xlm !== 0n || finalSnapshot.balances.quote !== 0n) {
    throw new Error("vault still holds tokens after full withdraw");
  }

  // Sanity: list_orders includes all five orders (one completed DCA, one cancelled DCA, three triggers);
  // active candidates are now empty.
  const orders: Order[] = await listOrders(server, NETWORK_PASSPHRASE, keeper.publicKey(), vault);
  log(`orders on chain: ${orders.map((o) => `#${o.id}:${o.kind}:${o.status}`).join(", ")}`);
  log(`active candidates in DB: ${(await db.getActiveOrders()).length}`);
  await db.close();

  // Quote sanity for docs: 10 XLM -> USDC through the Aquarius router.
  const q = await getAquariusQuote(deployment.xlm, deployment.quoteAsset.sac, 10n * XLM);
  log(`sanity quote 10 XLM -> ${Q}: success=${q.success} amount_with_fee=${q.amountWithFee}`);
  log("E2E PASS");
}

main().catch((err) => {
  const detail = err instanceof Error ? err.message : JSON.stringify(err);
  console.error(`[e2e] FAILED: ${detail}`);
  process.exit(1);
});
