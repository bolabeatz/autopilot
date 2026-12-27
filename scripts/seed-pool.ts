import "dotenv/config";
import { writeFileSync } from "node:fs";
import {
  Address,
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Operation,
  StrKey,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import {
  FRIENDBOT_URL,
  TESTNET_PASSPHRASE,
  buildInvoke,
  loadDeployment,
  repoPath,
  simulateView,
  tokenBalance,
  type Deployment,
} from "@autopilot/sdk";

// Aquarius AQUA token (testnet) and the 1 AQUA fee for init_standard_pool (spike S2).
const AQUA_SAC = "CDNVQW44C3HALYNVQ4SOBXY5EWYTGVYXX6JPESOLQDABJI5FC5LTRRUE";
const AQUA_ISSUER = "GAHPYWLK6YRN7CVYZOO4H3VDRZ7PVF5UJGLZCSPAEIKJE2XSWF5LAGER";
const AQUA_FEE = 10_000_000n; // 1 AQUA, 7 decimals
const POOL_FEE_FRACTION = 10; // 0.10% concentrated pool, tick spacing 20
// Full-range ticks for tick spacing 20 (inside the +-887272 bounds).
const FULL_LOWER_TICK = -887260;
const FULL_UPPER_TICK = 887260;
const KEEP_XLM = 10_000_000n; // 1 XLM kept for fees
const DECIMALS = 7;
/** Testnet USDC kept in the faucet account (ADMIN_SECRET) for the local demo faucet: 1,000 USDC. */
const FAUCET_RESERVE = 1000n * 10_000_000n;

function log(line: string): void {
  console.log(`[seed] ${line}`);
}

const addr = (value: string): xdr.ScVal => Address.fromString(value).toScVal();
const u128 = (value: bigint): xdr.ScVal => nativeToScVal(value, { type: "u128" });
const i128 = (value: bigint): xdr.ScVal => nativeToScVal(value, { type: "i128" });
const u32 = (value: number): xdr.ScVal => nativeToScVal(value, { type: "u32" });

function parseUnits(value: string, decimals = DECIMALS): bigint {
  if (!/^\d+(\.\d+)?$/.test(value)) throw new Error(`invalid decimal: ${value}`);
  const [whole, frac = ""] = value.split(".");
  if (frac.length > decimals) throw new Error(`too many decimals (max ${decimals}): ${value}`);
  return BigInt(whole + frac.padEnd(decimals, "0"));
}

function formatUnits(raw: bigint, decimals = DECIMALS): string {
  const s = raw.toString().padStart(decimals + 1, "0");
  return `${s.slice(0, -decimals)}.${s.slice(-decimals)}`;
}

function secretKey(name: string): Keypair {
  const value = process.env[name];
  if (!value || !/^S[A-Z2-7]{55}$/.test(value)) {
    throw new Error(`${name} is not set in .env`);
  }
  return Keypair.fromSecret(value);
}

async function ensureFunded(server: rpc.Server, pub: string): Promise<void> {
  try {
    await server.getAccount(pub);
    return;
  } catch {
    // fall through to Friendbot (testnet only)
  }
  const res = await fetch(`${FRIENDBOT_URL}/?addr=${encodeURIComponent(pub)}`);
  if (!res.ok) throw new Error(`Friendbot failed with HTTP ${res.status}`);
  for (let i = 0; i < 20; i += 1) {
    try {
      await server.getAccount(pub);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  throw new Error("account not visible after Friendbot funding");
}

async function submit(
  server: rpc.Server,
  tx: Transaction,
  signer: Keypair,
): Promise<{ hash: string; returnValue: unknown }> {
  tx.sign(signer);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") {
    throw new Error(`send failed: ${JSON.stringify(sent.errorResult ?? sent.status)}`);
  }
  const final = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (final.status !== "SUCCESS") {
    throw new Error(`tx ${sent.hash} failed with status ${final.status}`);
  }
  return {
    hash: sent.hash,
    returnValue: final.returnValue ? scValToNative(final.returnValue) : undefined,
  };
}

async function nativeBalance(horizon: Horizon.Server, pub: string): Promise<bigint> {
  const account = await horizon.loadAccount(pub);
  const native = account.balances.find((b) => b.asset_type === "native");
  return native ? parseUnits(native.balance) : 0n;
}

async function ensureTrustline(horizon: Horizon.Server, kp: Keypair, asset: Asset): Promise<boolean> {
  const account = await horizon.loadAccount(kp.publicKey());
  const has = account.balances.some(
    (b) =>
      (b.asset_type === "credit_alphanum4" || b.asset_type === "credit_alphanum12") &&
      "asset_code" in b &&
      b.asset_code === asset.getCode() &&
      b.asset_issuer === asset.getIssuer(),
  );
  if (has) return false;
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: TESTNET_PASSPHRASE })
    .addOperation(Operation.changeTrust({ asset }))
    .setTimeout(60)
    .build();
  tx.sign(kp);
  await horizon.submitTransaction(tx);
  return true;
}

async function safeBalance(
  server: rpc.Server,
  source: string,
  token: string,
  holder: string,
): Promise<bigint> {
  try {
    return await tokenBalance(server, TESTNET_PASSPHRASE, source, token, holder);
  } catch {
    return 0n;
  }
}

const aquariusApi = (): string =>
  (process.env.AQUARIUS_API_URL ?? "https://amm-api-testnet.aqua.network/api/external/v2").replace(/\/+$/, "");

/** Quote amount out through the Aquarius API with a few retries. */
async function aquaOut(tokenIn: string, tokenOut: string, amountIn: bigint): Promise<bigint | null> {
  const apiUrl = aquariusApi();
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try {
      const res = await fetch(`${apiUrl}/find-path/`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          token_in_address: tokenIn,
          token_out_address: tokenOut,
          amount: amountIn.toString(),
        }),
      });
      if (res.ok) {
        const body = (await res.json()) as { success?: boolean; amount_with_fee?: string };
        if (body.success === true && body.amount_with_fee) return BigInt(body.amount_with_fee);
      }
    } catch {
      // retry below
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  return null;
}

/** Swap through the Aquarius router. `user` is the source account, so the envelope signs its auth. */
async function swap(
  server: rpc.Server,
  user: Keypair,
  router: string,
  tokenIn: string,
  tokenOut: string,
  amountIn: bigint,
): Promise<{ hash: string; out: bigint }> {
  const apiUrl = aquariusApi();
  let quote: { success?: boolean; swap_chain_xdr?: string; amount_with_fee?: string } | null = null;
  let lastError = "no route";
  for (let attempt = 1; attempt <= 8; attempt += 1) {
    try {
      const res = await fetch(`${apiUrl}/find-path/`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          token_in_address: tokenIn,
          token_out_address: tokenOut,
          amount: amountIn.toString(),
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { success?: boolean; swap_chain_xdr?: string; amount_with_fee?: string };
      if (body.success === true && body.swap_chain_xdr) {
        quote = body;
        break;
      }
      lastError = "no Aquarius route";
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    log(`quote not ready (${lastError}); retry ${attempt}/8 in 5 s`);
    await new Promise((r) => setTimeout(r, 5000));
  }
  if (!quote) throw new Error(`Aquarius quote failed after retries: ${lastError}`);
  const swapChainXdr = quote.swap_chain_xdr;
  if (!swapChainXdr) throw new Error(`Aquarius quote failed after retries: ${lastError}`);
  const outMin = BigInt(quote.amount_with_fee ?? "0");
  const tx = await buildInvoke(server, TESTNET_PASSPHRASE, user.publicKey(), router, "swap_chained", [
    addr(user.publicKey()),
    xdr.ScVal.fromXDR(swapChainXdr, "base64"),
    addr(tokenIn),
    u128(amountIn),
    u128(outMin),
  ]);
  const done = await submit(server, tx, user);
  return { hash: done.hash, out: BigInt(done.returnValue as bigint) };
}

/**
 * Testnet USDC is the official Circle testnet asset, so there is no issuer mint.
 * Buy the shortfall with XLM through the Aquarius router instead.
 */
async function acquireQuote(
  server: rpc.Server,
  horizon: Horizon.Server,
  holder: Keypair,
  deployment: Deployment,
  need: bigint,
): Promise<void> {
  const code = deployment.quoteAsset.code;
  const asset = new Asset(code, deployment.quoteAsset.issuer);
  if (await ensureTrustline(horizon, holder, asset)) {
    log(`${code} trustline created for ${holder.publicKey()}`);
  }
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    const bal = await safeBalance(server, holder.publicKey(), deployment.quoteAsset.sac, holder.publicKey());
    if (bal >= need) return;
    const short = need - bal;
    const probeIn = parseUnits("5");
    const probeOut = await aquaOut(deployment.xlm, deployment.quoteAsset.sac, probeIn);
    if (!probeOut || probeOut <= 0n) throw new Error(`no Aquarius route XLM -> ${code}`);
    let xlmIn = (short * probeIn * 105n) / (probeOut * 100n);
    if (xlmIn < parseUnits("2")) xlmIn = parseUnits("2");
    log(`need ${formatUnits(short)} ${code}; buying with about ${formatUnits(xlmIn)} XLM on Aquarius`);
    await topUpXlm(server, horizon, holder, xlmIn + KEEP_XLM);
    const res = await swap(server, holder, deployment.router, deployment.xlm, deployment.quoteAsset.sac, xlmIn);
    log(`swap ${res.hash}: ${formatUnits(xlmIn)} XLM -> ${formatUnits(res.out)} ${code}`);
  }
  const bal = await safeBalance(server, holder.publicKey(), deployment.quoteAsset.sac, holder.publicKey());
  if (bal < need) {
    throw new Error(`could not acquire enough ${code}: have ${formatUnits(bal)}, need ${formatUnits(need)}`);
  }
}

/** Transfer testnet USDC from one account to another (both need the USDC trustline). */
async function sendQuote(
  server: rpc.Server,
  from: Keypair,
  to: string,
  sac: string,
  amount: bigint,
): Promise<string> {
  const tx = await buildInvoke(server, TESTNET_PASSPHRASE, from.publicKey(), sac, "transfer", [
    addr(from.publicKey()),
    addr(to),
    i128(amount),
  ]);
  const res = await submit(server, tx, from);
  return res.hash;
}

/** Testnet-only: fund fresh accounts with Friendbot and send their XLM to `to`. */
async function topUpXlm(
  server: rpc.Server,
  horizon: Horizon.Server,
  to: Keypair,
  needed: bigint,
): Promise<void> {
  let bal = await nativeBalance(horizon, to.publicKey());
  let rounds = 0;
  while (bal < needed) {
    if (rounds >= 10) throw new Error("could not collect enough XLM from Friendbot");
    const donor = Keypair.random();
    await ensureFunded(server, donor.publicKey());
    const donorBal = await nativeBalance(horizon, donor.publicKey());
    const send = donorBal - parseUnits("2");
    if (send <= 0n) throw new Error("Friendbot account has too little XLM");
    const account = await horizon.loadAccount(donor.publicKey());
    const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: TESTNET_PASSPHRASE })
      .addOperation(
        Operation.payment({
          destination: to.publicKey(),
          asset: Asset.native(),
          amount: formatUnits(send),
        }),
      )
      .setTimeout(60)
      .build();
    tx.sign(donor);
    await horizon.submitTransaction(tx);
    rounds += 1;
    bal = await nativeBalance(horizon, to.publicKey());
    log(`collected XLM from Friendbot account ${donor.publicKey()} (${rounds} round(s), balance ${formatUnits(bal)})`);
  }
}

function sortTokens(addrs: string[]): string[] {
  return [...addrs].sort((a, b) =>
    Buffer.compare(Buffer.from(StrKey.decodeContract(a)), Buffer.from(StrKey.decodeContract(b))),
  );
}

interface PoolEntry {
  indexHex: string;
  pool: string;
}

async function listPools(server: rpc.Server, source: string, router: string, tokenVals: xdr.ScVal[]): Promise<PoolEntry[]> {
  const raw = await simulateView<unknown>(server, TESTNET_PASSPHRASE, source, router, "get_pools", [
    xdr.ScVal.scvVec(tokenVals),
  ]);
  const pairs: Array<[unknown, unknown]> =
    raw instanceof Map ? [...raw.entries()] : Object.entries(raw as Record<string, unknown>);
  return pairs.map(([k, v]) => {
    let indexHex: string;
    if (k instanceof Uint8Array) indexHex = Buffer.from(k).toString("hex");
    else if (typeof k === "string" && k.includes(",")) indexHex = Buffer.from(k.split(",").map(Number)).toString("hex");
    else indexHex = String(k);
    return { indexHex, pool: String(v) };
  });
}

async function readReserves(
  server: rpc.Server,
  source: string,
  router: string,
  tokenVals: xdr.ScVal[],
  indexHex: string,
): Promise<bigint[]> {
  const raw = await simulateView<Array<bigint | string | number>>(
    server,
    TESTNET_PASSPHRASE,
    source,
    router,
    "get_reserves",
    [xdr.ScVal.scvVec(tokenVals), xdr.ScVal.scvBytes(Buffer.from(indexHex, "hex"))],
  );
  return raw.map((v) => BigInt(v));
}

function toHex(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Uint8Array) return Buffer.from(value).toString("hex");
  throw new Error("unexpected pool index value from init_standard_pool");
}

async function main(): Promise<void> {
  const deployment = loadDeployment();
  const server = new rpc.Server(process.env.RPC_URL ?? deployment.rpcUrl);
  const horizon = new Horizon.Server(process.env.HORIZON_URL ?? deployment.horizonUrl);
  const seeder = secretKey("DEPLOY_SECRET");
  const admin = secretKey("ADMIN_SECRET");
  await ensureFunded(server, seeder.publicKey());
  await ensureFunded(server, admin.publicKey());
  const code = deployment.quoteAsset.code;

  // The faucet account (ADMIN_SECRET) holds a testnet USDC reserve for the local faucet.
  const faucetAsset = new Asset(code, deployment.quoteAsset.issuer);
  if (await ensureTrustline(horizon, admin, faucetAsset)) {
    log(`${code} trustline created for faucet account ${admin.publicKey()}`);
  }
  const faucetBal = await safeBalance(server, admin.publicKey(), deployment.quoteAsset.sac, admin.publicKey());
  const faucetNeed = faucetBal >= FAUCET_RESERVE ? 0n : FAUCET_RESERVE - faucetBal;

  const topUpFaucet = async (): Promise<void> => {
    if (faucetNeed <= 0n) return;
    await acquireQuote(server, horizon, seeder, deployment, faucetNeed);
    const hash = await sendQuote(server, seeder, admin.publicKey(), deployment.quoteAsset.sac, faucetNeed);
    log(`sent ${formatUnits(faucetNeed)} testnet ${code} to the faucet account (${hash})`);
  };

  const tokens = sortTokens([deployment.quoteAsset.sac, deployment.xlm]);
  const tokenVals = tokens.map(addr);
  const quoteIdx = tokens.indexOf(deployment.quoteAsset.sac);
  const xlmIdx = tokens.indexOf(deployment.xlm);
  const seedQuote = parseUnits(deployment.seed?.quote ?? "3000");
  const seedXlm = parseUnits(deployment.seed?.xlm ?? "27450");
  const price7 = (reserves: bigint[]): bigint => (reserves[quoteIdx] * 10_000_000n) / reserves[xlmIdx];

  const pools = await listPools(server, seeder.publicKey(), deployment.router, tokenVals);
  const existing = deployment.demoPool ? pools.find((p) => p.pool === deployment.demoPool) : undefined;

  if (existing) {
    const reserves = await readReserves(server, seeder.publicKey(), deployment.router, tokenVals, existing.indexHex);
    log(
      `pool ${existing.pool} exists: ${formatUnits(reserves[quoteIdx])} ${code}, ` +
        `${formatUnits(reserves[xlmIdx])} XLM, price ${formatUnits(price7(reserves))}`,
    );
    // Healthy means at least 80% of the seed on both sides; demos can move the reserves a little.
    const minQuote = (seedQuote * 80n) / 100n;
    const minXlm = (seedXlm * 80n) / 100n;
    if (reserves[quoteIdx] >= minQuote && reserves[xlmIdx] >= minXlm) {
      await topUpFaucet();
      log("pool is healthy; nothing to do");
      return;
    }
    // Top up only the missing amounts. Router deposit needs both sides in pool ratio.
    const deficitQuote = reserves[quoteIdx] >= seedQuote ? 0n : seedQuote - reserves[quoteIdx];
    const deficitXlm = reserves[xlmIdx] >= seedXlm ? 0n : seedXlm - reserves[xlmIdx];
    let depositQuote = deficitQuote;
    let depositXlm = deficitXlm;
    const rQuote = reserves[quoteIdx];
    const rXlm = reserves[xlmIdx];
    if (depositQuote === 0n && depositXlm > 0n) {
      depositQuote = (depositXlm * rQuote + rXlm - 1n) / rXlm;
    }
    if (depositXlm === 0n && depositQuote > 0n) {
      depositXlm = (depositQuote * rXlm + rQuote - 1n) / rQuote;
    }
    if (depositQuote === 0n && depositXlm === 0n) {
      log("seed is full; nothing to do");
      return;
    }
    log(`topping up: ${formatUnits(depositQuote)} ${code}, ${formatUnits(depositXlm)} XLM`);
    await acquireQuote(server, horizon, seeder, deployment, depositQuote + faucetNeed);
    await topUpXlm(server, horizon, seeder, depositXlm + KEEP_XLM);
    const desired = tokens.map((t) => (t === deployment.quoteAsset.sac ? depositQuote : depositXlm));
    const tx = await buildInvoke(server, TESTNET_PASSPHRASE, seeder.publicKey(), existing.pool, "deposit_position", [
      addr(seeder.publicKey()),
      nativeToScVal(FULL_LOWER_TICK, { type: "i32" }),
      nativeToScVal(FULL_UPPER_TICK, { type: "i32" }),
      xdr.ScVal.scvVec(desired.map(u128)),
      u128(0n),
    ]);
    const done = await submit(server, tx, seeder);
    log(`deposit tx ${done.hash}`);
    await topUpFaucet();
    const after = await readReserves(server, seeder.publicKey(), deployment.router, tokenVals, existing.indexHex);
    log(
      `pool now: ${formatUnits(after[quoteIdx])} ${code}, ` +
        `${formatUnits(after[xlmIdx])} XLM, price ${formatUnits(price7(after))}`,
    );
    return;
  }

  log(`no demo pool found for ${code}/XLM; creating one`);
  log(`seeder: ${seeder.publicKey()}`);

  // 1. Buy the seed and faucet USDC with XLM on Aquarius (no issuer mint for testnet USDC).
  await acquireQuote(server, horizon, seeder, deployment, seedQuote + faucetNeed);

  // 2. XLM for the seed, the AQUA fee swap, and fees.
  await topUpXlm(server, horizon, seeder, seedXlm + parseUnits("10"));

  // 3. AQUA trustline and 1 AQUA for init_standard_pool.
  const aquaAsset = new Asset("AQUA", AQUA_ISSUER);
  if (await ensureTrustline(horizon, seeder, aquaAsset)) {
    log(`AQUA trustline created for ${seeder.publicKey()}`);
  }
  let aquaBal = await safeBalance(server, seeder.publicKey(), AQUA_SAC, seeder.publicKey());
  if (aquaBal < AQUA_FEE) {
    const oneXlm = parseUnits("1");
    const aquaSwap = await swap(server, seeder, deployment.router, deployment.xlm, AQUA_SAC, oneXlm);
    log(`swapped 1 XLM to AQUA for the pool fee (${aquaSwap.hash})`);
    aquaBal = await safeBalance(server, seeder.publicKey(), AQUA_SAC, seeder.publicKey());
    if (aquaBal < AQUA_FEE) throw new Error(`AQUA balance ${aquaBal} is below the 1 AQUA pool fee`);
  }

  // 4. A concentrated pool at the oracle price. The shared standard XLM/USDC pools on
  // testnet trade far from the Reflector oracle, so the demo uses our own concentrated
  // pool as the price-aligned venue. init_concentrated_pool returns the existing pool
  // for the fee tier if there is one.
  const initTx = await buildInvoke(
    server,
    TESTNET_PASSPHRASE,
    seeder.publicKey(),
    deployment.router,
    "init_concentrated_pool",
    [addr(seeder.publicKey()), xdr.ScVal.scvVec(tokenVals), u32(POOL_FEE_FRACTION)],
  );
  const initRes = await submit(server, initTx, seeder);
  const ret = initRes.returnValue;
  if (!Array.isArray(ret) || ret.length < 2) {
    throw new Error("init_concentrated_pool did not return (pool_index, pool)");
  }
  const poolIndexHex = toHex(ret[0]);
  const poolAddress = String(ret[1]);
  log(`concentrated 0.10% pool: ${poolAddress} (index ${poolIndexHex}, tx ${initRes.hash})`);

  // 5. Deposit the seed in sorted token order. deposit_position on the pool contract
  // opens a full-range position; the first deposit sets the price from the ratio.
  // The default seed (3000 USDC, 27450 XLM) sets about 9.15 XLM per USDC (about 0.1093
  // USDC per XLM), near the oracle price, so XLM buys clear the oracle floor with a buffer.
  const amounts = tokens.map((t) => (t === deployment.quoteAsset.sac ? seedQuote : seedXlm));
  const depTx = await buildInvoke(server, TESTNET_PASSPHRASE, seeder.publicKey(), poolAddress, "deposit_position", [
    addr(seeder.publicKey()),
    nativeToScVal(FULL_LOWER_TICK, { type: "i32" }),
    nativeToScVal(FULL_UPPER_TICK, { type: "i32" }),
    xdr.ScVal.scvVec(amounts.map(u128)),
    u128(0n),
  ]);
  const depRes = await submit(server, depTx, seeder);
  log(
    `seeded ${formatUnits(seedQuote)} ${code} and ${formatUnits(seedXlm)} XLM (tx ${depRes.hash})`,
  );

  // 6. Verify reserves and save the pool address.
  const after = await readReserves(server, seeder.publicKey(), deployment.router, tokenVals, poolIndexHex);
  log(
    `reserves: ${formatUnits(after[quoteIdx])} ${code}, ` +
      `${formatUnits(after[xlmIdx])} XLM, price ${formatUnits(price7(after))}`,
  );
  deployment.demoPool = poolAddress;
  writeFileSync(repoPath("deployments/testnet.json"), `${JSON.stringify(deployment, null, 2)}\n`);
  log("updated deployments/testnet.json demoPool");

  await topUpFaucet();
}

main().catch((err) => {
  console.error(`[seed] failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
