import "dotenv/config";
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
  TESTNET_PASSPHRASE,
  buildInvoke,
  getAquariusQuote,
  loadDeployment,
  readOraclePrice,
  simulateView,
  tokenBalance,
  type Deployment,
} from "@autopilot/sdk";

const DECIMALS = 7;
const FEE = 0.003; // demo pool fee fraction 30 = 0.30%
const DEFAULT_TOLERANCE_BPS = 50;
const KEEP_XLM = 10_000_000n; // keep 1 XLM for fees

let logSink: (line: string) => void = (line) => console.log(`[move-price] ${line}`);

function log(line: string): void {
  logSink(line);
}

const addr = (value: string): xdr.ScVal => Address.fromString(value).toScVal();
const u128 = (value: bigint): xdr.ScVal => nativeToScVal(value, { type: "u128" });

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
  const res = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(pub)}`);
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

async function ensureTrustline(horizon: Horizon.Server, kp: Keypair, asset: Asset): Promise<void> {
  const account = await horizon.loadAccount(kp.publicKey());
  const has = account.balances.some(
    (b) =>
      (b.asset_type === "credit_alphanum4" || b.asset_type === "credit_alphanum12") &&
      "asset_code" in b &&
      b.asset_code === asset.getCode() &&
      b.asset_issuer === asset.getIssuer(),
  );
  if (has) return;
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: TESTNET_PASSPHRASE })
    .addOperation(Operation.changeTrust({ asset }))
    .setTimeout(60)
    .build();
  tx.sign(kp);
  await horizon.submitTransaction(tx);
}

/**
 * Swap XLM to the quote asset until `user` holds at least `need` raw units.
 * The official testnet USDC issuer key is not ours, so the quote is bought on Aquarius.
 */
async function ensureQuote(
  server: rpc.Server,
  horizon: Horizon.Server,
  user: Keypair,
  deployment: Deployment,
  need: bigint,
): Promise<void> {
  const asset = new Asset(deployment.quoteAsset.code, deployment.quoteAsset.issuer);
  await ensureTrustline(horizon, user, asset);
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    let bal = 0n;
    try {
      bal = await tokenBalance(server, TESTNET_PASSPHRASE, user.publicKey(), deployment.quoteAsset.sac, user.publicKey());
    } catch {
      bal = 0n;
    }
    if (bal >= need) return;
    const short = need - bal;
    const probe = parseUnits("5");
    const probeQuote = await quoteWithRetry(deployment.xlm, deployment.quoteAsset.sac, probe);
    if (probeQuote.amountWithFee <= 0n) throw new Error("no route from XLM to the quote asset");
    const xlmIn = (short * probe * 105n) / (probeQuote.amountWithFee * 100n);
    const xlmBal = await nativeBalance(horizon, user.publicKey());
    if (xlmBal < xlmIn + KEEP_XLM) {
      throw new Error(
        `swap needs ${formatUnits(xlmIn + KEEP_XLM)} XLM but ${user.publicKey()} has ${formatUnits(xlmBal)} XLM`,
      );
    }
    const q = await quoteWithRetry(deployment.xlm, deployment.quoteAsset.sac, xlmIn);
    const tx = await buildInvoke(server, TESTNET_PASSPHRASE, user.publicKey(), deployment.router, "swap_chained", [
      addr(user.publicKey()),
      xdr.ScVal.fromXDR(q.swapChainXdr, "base64"),
      addr(deployment.xlm),
      u128(xlmIn),
      u128(q.amountWithFee),
    ]);
    const done = await submit(server, tx, user);
    const out = BigInt(done.returnValue as bigint);
    log(`bought ${formatUnits(out)} ${deployment.quoteAsset.code} with ${formatUnits(xlmIn)} XLM (${done.hash})`);
  }
  throw new Error(`could not acquire enough ${deployment.quoteAsset.code} for the pool move`);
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

/** Quote with retries: the Aquarius API can lag a little after a new pool is created. */
async function quoteWithRetry(tokenIn: string, tokenOut: string, amountIn: bigint) {
  let lastError = "no route";
  for (let attempt = 1; attempt <= 8; attempt += 1) {
    try {
      const q = await getAquariusQuote(tokenIn, tokenOut, amountIn);
      if (q.success && q.swapChainXdr) return { ...q, swapChainXdr: q.swapChainXdr };
      lastError = "no Aquarius route";
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    log(`quote not ready (${lastError}); retry ${attempt}/8 in 5 s`);
    await new Promise((r) => setTimeout(r, 5000));
  }
  throw new Error(`Aquarius quote failed after retries: ${lastError}`);
}

function parseArgs(argv: string[]): { to: string; toleranceBps: number } {
  let to: string | null = null;
  let toleranceBps = DEFAULT_TOLERANCE_BPS;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!;
    if (a === "--to") to = argv[i + 1] ?? null;
    else if (a.startsWith("--to=")) to = a.slice("--to=".length);
    else if (a === "--tolerance-bps") toleranceBps = Number(argv[i + 1]);
    else if (a.startsWith("--tolerance-bps=")) toleranceBps = Number(a.slice("--tolerance-bps=".length));
  }
  if (!to) throw new Error("usage: npm run move-price -- --to <USDC per XLM> [--tolerance-bps 50]");
  if (!Number.isInteger(toleranceBps) || toleranceBps < 0 || toleranceBps > 2000) {
    throw new Error("--tolerance-bps must be an integer from 0 to 2000");
  }
  return { to, toleranceBps };
}

export interface MovePoolPriceOptions {
  /** Target pool price in USDC per XLM, as a decimal string (max 7 decimals). */
  to: string;
  /** Accept the pool if it is within this many bps of the target. Default 50. */
  toleranceBps?: number;
  /** Log sink. Default: lines prefixed with [move-price]. */
  log?: (line: string) => void;
}

/** Move the demo pool price to `to` USDC per XLM (down = sell XLM, up = buy XLM with USDC). */
export async function movePoolPrice(opts: MovePoolPriceOptions): Promise<void> {
  const { to } = opts;
  const toleranceBps = opts.toleranceBps ?? DEFAULT_TOLERANCE_BPS;
  if (!Number.isInteger(toleranceBps) || toleranceBps < 0 || toleranceBps > 2000) {
    throw new Error("toleranceBps must be an integer from 0 to 2000");
  }
  logSink = opts.log ?? ((line) => console.log(`[move-price] ${line}`));
  const target7 = parseUnits(to);
  if (target7 <= 0n) throw new Error("--to must be positive");

  const deployment = loadDeployment();
  if (!deployment.demoPool) {
    throw new Error("deployments/testnet.json has no demoPool; run `npm run seed` first");
  }
  const server = new rpc.Server(process.env.RPC_URL ?? deployment.rpcUrl);
  const horizon = new Horizon.Server(process.env.HORIZON_URL ?? deployment.horizonUrl);
  const actor = secretKey("DEPLOY_SECRET");
  await ensureFunded(server, actor.publicKey());

  const tokens = sortTokens([deployment.quoteAsset.sac, deployment.xlm]);
  const tokenVals = tokens.map(addr);
  const quoteIdx = tokens.indexOf(deployment.quoteAsset.sac);
  const xlmIdx = tokens.indexOf(deployment.xlm);
  const price7 = (r: bigint[]): bigint => (r[quoteIdx] * 10_000_000n) / r[xlmIdx];
  const diffBps = (a: bigint, b: bigint): bigint => {
    const d = a > b ? a - b : b - a;
    return b > 0n ? (d * 10_000n) / b : 0n;
  };

  const pools = await listPools(server, actor.publicKey(), deployment.router, tokenVals);
  const pool = pools.find((p) => p.pool === deployment.demoPool);
  if (!pool) throw new Error("demoPool is not listed by router.get_pools; run `npm run seed`");

  let reserves = await readReserves(server, actor.publicKey(), deployment.router, tokenVals, pool.indexHex);
  let current7 = price7(reserves);
  log(
    `pool ${deployment.demoPool}: ${formatUnits(reserves[quoteIdx])} ${deployment.quoteAsset.code}, ` +
      `${formatUnits(reserves[xlmIdx])} XLM, price ${formatUnits(current7)} (target ${formatUnits(target7)})`,
  );
  if (diffBps(current7, target7) <= BigInt(toleranceBps)) {
    log("pool price is already within tolerance; no swap");
    await printOracle(server, deployment, actor, current7);
    return;
  }

  for (let iter = 1; iter <= 3; iter += 1) {
    reserves = await readReserves(server, actor.publicKey(), deployment.router, tokenVals, pool.indexHex);
    current7 = price7(reserves);
    if (diffBps(current7, target7) <= BigInt(toleranceBps)) break;

    // Size the swap with the constant-product formula and the pool fee.
    const Rq = Number(reserves[quoteIdx]);
    const Rx = Number(reserves[xlmIdx]);
    const P = Number(target7) / 10_000_000;
    const k = Rq * Rx;
    const sellXlm = target7 < current7;
    let amountIn: bigint;
    if (sellXlm) {
      // Sell XLM into the pool: price = k / X'^2, so X' = sqrt(k / P).
      const xp = Math.sqrt(k / P);
      amountIn = BigInt(Math.ceil((xp - Rx) / (1 - FEE)));
    } else {
      // Buy XLM with quote: price = Y'^2 / k, so Y' = sqrt(P * k).
      const yp = Math.sqrt(P * k);
      amountIn = BigInt(Math.ceil((yp - Rq) / (1 - FEE)));
    }
    if (amountIn <= 0n) break;

    const tokenIn = sellXlm ? deployment.xlm : deployment.quoteAsset.sac;
    const tokenOut = sellXlm ? deployment.quoteAsset.sac : deployment.xlm;

    if (sellXlm) {
      const bal = await nativeBalance(horizon, actor.publicKey());
      if (bal < amountIn + KEEP_XLM) {
        throw new Error(
          `swap needs ${formatUnits(amountIn + KEEP_XLM)} XLM but ${actor.publicKey()} has ${formatUnits(bal)} XLM`,
        );
      }
    } else {
      await ensureQuote(server, horizon, actor, deployment, amountIn);
    }

    let done: { hash: string; returnValue: unknown } | null = null;
    let swapError = "swap failed";
    for (let attempt = 1; attempt <= 3 && !done; attempt += 1) {
      try {
        const quote = await quoteWithRetry(tokenIn, tokenOut, amountIn);
        const tx = await buildInvoke(server, TESTNET_PASSPHRASE, actor.publicKey(), deployment.router, "swap_chained", [
          addr(actor.publicKey()),
          xdr.ScVal.fromXDR(quote.swapChainXdr, "base64"),
          addr(tokenIn),
          u128(amountIn),
          u128(quote.amountWithFee),
        ]);
        done = await submit(server, tx, actor);
      } catch (err) {
        swapError = err instanceof Error ? err.message : String(err);
        log(`swap attempt ${attempt}/3 failed (${swapError})`);
        if (attempt < 3) await new Promise((r) => setTimeout(r, 3000));
      }
    }
    if (!done) throw new Error(swapError);
    const out = BigInt(done.returnValue as bigint);
    log(
      `swap ${sellXlm ? "XLM -> " + deployment.quoteAsset.code : deployment.quoteAsset.code + " -> XLM"}: ` +
        `${formatUnits(amountIn)} in, ${formatUnits(out)} out, tx ${done.hash}`,
    );
    reserves = await readReserves(server, actor.publicKey(), deployment.router, tokenVals, pool.indexHex);
    current7 = price7(reserves);
    log(`pool price now ${formatUnits(current7)}`);
  }

  reserves = await readReserves(server, actor.publicKey(), deployment.router, tokenVals, pool.indexHex);
  current7 = price7(reserves);
  const finalDiff = diffBps(current7, target7);
  log(
    `final: ${formatUnits(reserves[quoteIdx])} ${deployment.quoteAsset.code}, ${formatUnits(reserves[xlmIdx])} XLM, ` +
      `price ${formatUnits(current7)} (target ${formatUnits(target7)}, difference ${finalDiff} bps)`,
  );
  if (finalDiff > BigInt(toleranceBps)) {
    throw new Error(`pool price is ${finalDiff} bps away from target after 3 swaps`);
  }
  await printOracle(server, deployment, actor, current7);
}

async function printOracle(server: rpc.Server, deployment: Deployment, actor: Keypair, poolPrice7: bigint): Promise<void> {
  try {
    const oracle = await readOraclePrice(server, deployment.oracle, actor.publicKey(), {
      networkPassphrase: TESTNET_PASSPHRASE,
    });
    const d = poolPrice7 > oracle.price7 ? poolPrice7 - oracle.price7 : oracle.price7 - poolPrice7;
    const bps = oracle.price7 > 0n ? (d * 10_000n) / oracle.price7 : 0n;
    const side = poolPrice7 >= oracle.price7 ? "above" : "below";
    log(`oracle price ${formatUnits(oracle.price7)}; pool is ${bps} bps ${side} the oracle`);
    if (poolPrice7 < oracle.price7) {
      log("note: sell-XLM orders pass only when the pool price is within the slippage cap below the oracle; move the pool closer to the oracle if they wait");
    }
  } catch (err) {
    log(`oracle read skipped: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function main(): Promise<void> {
  const { to, toleranceBps } = parseArgs(process.argv.slice(2));
  await movePoolPrice({ to, toleranceBps });
}

const invokedAsScript = (process.argv[1] ?? "").replace(/\\/g, "/").endsWith("/scripts/move-price.ts");
if (invokedAsScript) {
  main().catch((err) => {
    console.error(`[move-price] failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
