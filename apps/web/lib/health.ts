import { Horizon, Keypair } from "@stellar/stellar-sdk";
import {
  computeOracleFloor,
  getAquariusQuote,
  isOracleFresh,
  readOraclePrice,
  simulateView,
  TESTNET_PASSPHRASE,
} from "@autopilot/sdk";
import { errorMessage, getDb, getDeployment, getServer, keeperSecret, readSource } from "./server";

export interface HealthCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface HealthResult {
  ok: boolean;
  checkedAt: number;
  checks: HealthCheck[];
}

/** Short form of `scripts/doctor.ts` for the browser. */
export async function runHealthChecks(): Promise<HealthResult> {
  const checks: HealthCheck[] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });

  let deployment;
  try {
    deployment = getDeployment();
    const ok = Boolean(
      deployment.factory && deployment.router && deployment.oracle && deployment.xlm && deployment.quoteAsset?.sac,
    );
    add("deployment file", ok, ok ? "deployments/testnet.json has all addresses" : "missing addresses");
    if (!ok) return { ok: false, checkedAt: Date.now(), checks };
  } catch (err) {
    add("deployment file", false, errorMessage(err));
    return { ok: false, checkedAt: Date.now(), checks };
  }

  const server = getServer(deployment);
  const source = readSource(deployment);

  try {
    const net = await server.getNetwork();
    const latest = await server.getLatestLedger();
    add(
      "RPC reachable",
      net.passphrase === TESTNET_PASSPHRASE,
      `ledger ${latest.sequence}, ${net.passphrase === TESTNET_PASSPHRASE ? "testnet" : "NOT testnet"}`,
    );
  } catch (err) {
    add("RPC reachable", false, errorMessage(err));
  }

  try {
    const hash = await simulateView<string | Uint8Array>(
      server,
      TESTNET_PASSPHRASE,
      source,
      deployment.factory,
      "vault_wasm_hash",
    );
    const ok = typeof hash === "string" ? hash.length > 0 : hash instanceof Uint8Array && hash.length === 32;
    add("factory deployed", ok, "vault_wasm_hash readable");
  } catch (err) {
    add("factory deployed", false, errorMessage(err));
  }

  let oraclePrice7: bigint | null = null;
  try {
    const price = await readOraclePrice(server, deployment.oracle, source, {
      networkPassphrase: TESTNET_PASSPHRASE,
    });
    const now = Math.floor(Date.now() / 1000);
    const fresh = isOracleFresh(price.updatedAt, now, 300);
    oraclePrice7 = price.price7;
    add(
      "oracle feed",
      fresh && price.price7 > 0n,
      `price7 ${price.price7}, decimals ${price.decimals}, age ${now - price.updatedAt} s`,
    );
  } catch (err) {
    add("oracle feed", false, errorMessage(err));
  }

  // Both swap directions must route through Aquarius and clear the 100 bps oracle floor
  // for a demo size. Testnet USDC pools are shared and mispriced, so the router can use
  // different venues for sells and buys.
  try {
    if (oraclePrice7 === null || oraclePrice7 <= 0n) throw new Error("oracle price unavailable");
    const price7 = oraclePrice7;
    const quote = deployment.quoteAsset.code;
    const oneUnit = 10_000_000n;
    const tenXlm = 10n * oneUnit;
    const tenQuote = 10n * oneUnit;
    const quoteWithRetry = async (tokenIn: string, tokenOut: string, amount: bigint) => {
      let q = await getAquariusQuote(tokenIn, tokenOut, amount);
      for (let attempt = 0; !q.success && attempt < 4; attempt += 1) {
        await new Promise((r) => setTimeout(r, 4000));
        q = await getAquariusQuote(tokenIn, tokenOut, amount);
      }
      return q;
    };
    const sell = await quoteWithRetry(deployment.xlm, deployment.quoteAsset.sac, tenXlm);
    const buy = await quoteWithRetry(deployment.quoteAsset.sac, deployment.xlm, tenQuote);
    if (!sell.success || !sell.swapChainXdr) {
      add("demo pool quote", false, `no route for 10 XLM -> ${quote}`);
    } else if (!buy.success || !buy.swapChainXdr) {
      add("demo pool quote", false, `no route for 10 ${quote} -> XLM`);
    } else {
      const sellFloor = computeOracleFloor(tenXlm, price7, true, 100);
      const buyFloor = computeOracleFloor(tenQuote, price7, false, 100);
      const ok = sell.amountWithFee >= sellFloor && buy.amountWithFee >= buyFloor;
      add(
        "demo pool quote",
        ok,
        `10 XLM -> ${sell.amountWithFee} raw ${quote} (floor ${sellFloor}), 10 ${quote} -> ${buy.amountWithFee} raw XLM (floor ${buyFloor})`,
      );
    }
  } catch (err) {
    add("demo pool quote", false, errorMessage(err));
  }

  try {
    const secret = keeperSecret();
    if (!secret) throw new Error("KEEPER_SECRET is not set");
    const keeper = Keypair.fromSecret(secret);
    const horizon = new Horizon.Server(process.env.HORIZON_URL ?? deployment.horizonUrl);
    const account = await horizon.loadAccount(keeper.publicKey());
    const native = account.balances.find((b) => b.asset_type === "native");
    const xlm = native ? Number(native.balance) : 0;
    add("keeper funded", xlm >= 5, `${keeper.publicKey()} has ${xlm.toFixed(2)} XLM`);
  } catch (err) {
    add("keeper funded", false, errorMessage(err));
  }

  try {
    const db = await getDb();
    await db.setKv("doctor:web", String(Date.now()));
    const writable = (await db.getKv("doctor:web")) !== null;
    const target = db.backend === "postgres" ? "shared Postgres database" : "data/autopilot.db";
    add("db writable", writable, `${target} is writable`);
  } catch (err) {
    add("db writable", false, errorMessage(err));
  }

  return { ok: checks.every((c) => c.ok), checkedAt: Date.now(), checks };
}
