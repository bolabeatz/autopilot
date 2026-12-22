import { Horizon, Keypair } from "@stellar/stellar-sdk";
import {
  getAquariusQuote,
  isOracleFresh,
  readOraclePrice,
  simulateView,
  TESTNET_PASSPHRASE,
} from "@autopilot/sdk";
import { getKv, setKv } from "@autopilot/keeper/db";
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

  try {
    const price = await readOraclePrice(server, deployment.oracle, source, {
      networkPassphrase: TESTNET_PASSPHRASE,
    });
    const now = Math.floor(Date.now() / 1000);
    const fresh = isOracleFresh(price.updatedAt, now, 300);
    add(
      "oracle feed",
      fresh && price.price7 > 0n,
      `price7 ${price.price7}, decimals ${price.decimals}, age ${now - price.updatedAt} s`,
    );
  } catch (err) {
    add("oracle feed", false, errorMessage(err));
  }

  try {
    const tenXlm = 100_000_000n;
    let big = await getAquariusQuote(deployment.xlm, deployment.quoteAsset.sac, tenXlm);
    for (let attempt = 0; !big.success && attempt < 4; attempt += 1) {
      await new Promise((r) => setTimeout(r, 4000));
      big = await getAquariusQuote(deployment.xlm, deployment.quoteAsset.sac, tenXlm);
    }
    if (!big.success || !big.swapChainXdr) {
      add("demo pool quote", false, "no route for 10 XLM -> TUSDC");
    } else {
      const small = await getAquariusQuote(deployment.xlm, deployment.quoteAsset.sac, 10_000_000n);
      let impactBps = 0n;
      if (small.success && small.amountWithFee > 0n) {
        const unitSmall = small.amountWithFee;
        const unitBig = big.amountWithFee / 10n;
        const diff = unitSmall > unitBig ? unitSmall - unitBig : unitBig - unitSmall;
        impactBps = (diff * 10_000n) / unitSmall;
      }
      add(
        "demo pool quote",
        impactBps < 200n,
        `10 XLM -> ${big.amountWithFee} raw TUSDC, price impact ${impactBps} bps`,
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
    const db = getDb();
    setKv(db, "doctor:web", String(Date.now()));
    add("db writable", getKv(db, "doctor:web") !== null, "data/autopilot.db is writable");
  } catch (err) {
    add("db writable", false, errorMessage(err));
  }

  return { ok: checks.every((c) => c.ok), checkedAt: Date.now(), checks };
}
