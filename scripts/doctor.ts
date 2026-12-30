import "dotenv/config";
import { readFileSync } from "node:fs";
import { Horizon, Keypair, rpc } from "@stellar/stellar-sdk";
import {
  DEFAULT_HORIZON_URL,
  DEFAULT_RPC_URL,
  computeOracleFloor,
  getAquariusQuote,
  isOracleFresh,
  loadDeployment,
  readOraclePrice,
  repoPath,
  simulateView,
  TESTNET_PASSPHRASE,
  type Deployment,
} from "@autopilot/sdk";
import { openStore } from "../apps/keeper/src/db.js";

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

function log(line: string): void {
  console.log(line);
}

async function main(): Promise<void> {
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail: string) => {
    checks.push({ name, ok, detail });
  };

  // 1. Deployment file.
  let deployment: Deployment | null = null;
  try {
    deployment = loadDeployment();
    const missing: string[] = (["factory", "router", "oracle", "xlm"] as const).filter((k) => !deployment![k]);
    if (!deployment.factory) missing.push("factory");
    if (!deployment.quoteAsset?.sac) missing.push("quoteAsset.sac");
    add(
      "deployment file",
      missing.length === 0,
      missing.length === 0 ? "deployments/testnet.json has all addresses" : `missing: ${missing.join(", ")}`,
    );
  } catch (err) {
    add("deployment file", false, err instanceof Error ? err.message : "cannot read deployments/testnet.json");
  }

  if (!deployment) {
    printChecks(checks);
    process.exit(1);
  }

  // 1b. deployedAtLedger matches the factory deploy tx ledger in docs/evidence.md.
  try {
    const evidence = readFileSync(repoPath("docs/evidence.md"), "utf8");
    const rows = evidence
      .split("\n")
      .filter((line) => line.startsWith("|"))
      .map((line) => line.split("|").map((cell) => cell.trim()))
      .filter((cells) => cells.length >= 5);
    const row = rows.find((cells) => cells[4].includes(deployment!.factory) && /deployed/i.test(cells[4]));
    if (!row) {
      add("factory deploy ledger", false, `no factory deploy row for ${deployment.factory} in docs/evidence.md`);
    } else {
      const evidenceLedger = Number(row[2]);
      const ok = Number.isInteger(evidenceLedger) && evidenceLedger === deployment.deployedAtLedger;
      add(
        "factory deploy ledger",
        ok,
        ok
          ? `deployedAtLedger ${deployment.deployedAtLedger} matches docs/evidence.md`
          : `deployments/testnet.json has ${deployment.deployedAtLedger}, docs/evidence.md row has ${row[2]}`,
      );
    }
  } catch (err) {
    add("factory deploy ledger", false, err instanceof Error ? err.message.slice(0, 100) : "cannot read docs/evidence.md");
  }

  const server = new rpc.Server(process.env.RPC_URL ?? deployment.rpcUrl ?? DEFAULT_RPC_URL);

  // 2. RPC reachable and on testnet passphrase.
  try {
    const net = await server.getNetwork();
    const latest = await server.getLatestLedger();
    add(
      "RPC reachable",
      net.passphrase === TESTNET_PASSPHRASE,
      `ledger ${latest.sequence}, passphrase ${net.passphrase === TESTNET_PASSPHRASE ? "testnet" : "NOT testnet"}`,
    );
  } catch (err) {
    add("RPC reachable", false, err instanceof Error ? err.message : "RPC error");
  }

  // A funded G-account is needed to simulate read-only calls.
  const keeperSecret = process.env.KEEPER_SECRET;
  const keeper = keeperSecret && /^S[A-Z2-7]{55}$/.test(keeperSecret) ? Keypair.fromSecret(keeperSecret) : null;
  let source: string | null = null;
  if (keeper) {
    try {
      await server.getAccount(keeper.publicKey());
      source = keeper.publicKey();
    } catch {
      // keeper not funded yet; fall back to deployer
    }
  }
  if (!source && process.env.DEPLOY_SECRET && /^S[A-Z2-7]{55}$/.test(process.env.DEPLOY_SECRET)) {
    try {
      const deployerKey = Keypair.fromSecret(process.env.DEPLOY_SECRET).publicKey();
      await server.getAccount(deployerKey);
      source = deployerKey;
    } catch {
      // no funded account
    }
  }

  // 3. Factory exists and returns its vault wasm hash.
  try {
    if (!source) throw new Error("no funded account to simulate from (set KEEPER_SECRET or DEPLOY_SECRET)");
    const hash = await simulateView<string | Uint8Array>(
      server,
      TESTNET_PASSPHRASE,
      source,
      deployment.factory,
      "vault_wasm_hash",
    );
    const ok =
      typeof hash === "string" ? hash.length > 0 : hash instanceof Uint8Array && hash.length === 32;
    add("factory deployed", ok, "vault_wasm_hash readable");
  } catch (err) {
    add("factory deployed", false, err instanceof Error ? err.message.slice(0, 100) : "factory call failed");
  }

  // 3b. The factory pins quote asset, router and oracle; they must match the deployment file.
  try {
    if (!source) throw new Error("no funded account to simulate from");
    const quote = await simulateView<string>(server, TESTNET_PASSPHRASE, source, deployment.factory, "quote_asset");
    const router = await simulateView<string>(server, TESTNET_PASSPHRASE, source, deployment.factory, "router");
    const oracle = await simulateView<string>(server, TESTNET_PASSPHRASE, source, deployment.factory, "oracle");
    const ok =
      quote === deployment.quoteAsset.sac && router === deployment.router && oracle === deployment.oracle;
    add(
      "factory config",
      ok,
      ok ? "pinned quote asset, router and oracle match the deployment" : "pinned config does not match deployments/testnet.json",
    );
  } catch (err) {
    add("factory config", false, err instanceof Error ? err.message.slice(0, 100) : "factory config read failed");
  }

  // 3c. The oracle aggregator pins the Reflector primary and Chainlink fallback it reads.
  try {
    const expected = deployment.oracleSources;
    if (!expected) throw new Error("deployments/testnet.json has no oracleSources");
    if (!source) throw new Error("no funded account to simulate from");
    const raw = await simulateView<Record<string, unknown>>(
      server,
      TESTNET_PASSPHRASE,
      source,
      deployment.oracle,
      "sources",
    );
    const hexOf = (v: unknown): string => {
      if (typeof v === "string") return v.toLowerCase().replace(/^0x/, "");
      if (v instanceof Uint8Array) return Buffer.from(v).toString("hex");
      if (Array.isArray(v)) return Buffer.from(v as number[]).toString("hex");
      return "";
    };
    const ok =
      raw.primary === expected.primary &&
      raw.fallback === expected.fallback &&
      hexOf(raw.fallback_data_id) === expected.fallbackDataId.toLowerCase();
    add(
      "oracle sources",
      ok,
      ok ? "primary Reflector and fallback Chainlink match the deployment" : "oracle sources do not match deployments/testnet.json",
    );
  } catch (err) {
    add("oracle sources", false, err instanceof Error ? err.message.slice(0, 100) : "oracle sources read failed");
  }

  // 4. Reflector feed fresh and decimals sane.
  let oraclePrice7: bigint | null = null;
  try {
    if (!source) throw new Error("no funded account to simulate from");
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
    add("oracle feed", false, err instanceof Error ? err.message.slice(0, 100) : "oracle read failed");
  }

  // 5. Demo pool: both swap directions route through Aquarius and clear the 100 bps
  // oracle floor for a demo size (10 XLM sell and 10 USDC buy). Testnet USDC pools are
  // shared and mispriced, so the router can use different venues for each direction.
  try {
    if (oraclePrice7 === null || oraclePrice7 <= 0n) throw new Error("oracle price unavailable");
    const price7 = oraclePrice7;
    const quote = deployment.quoteAsset.code;
    const oneUnit = 10_000_000n;
    const tenXlm = 10n * oneUnit;
    const tenQuote = 10n * oneUnit;
    const quoteWithRetry = async (tokenIn: string, tokenOut: string, amount: bigint) => {
      let q = await getAquariusQuote(tokenIn, tokenOut, amount);
      // The Aquarius API can lag a little after a new pool is created; retry briefly.
      for (let attempt = 0; !q.success && attempt < 6; attempt += 1) {
        await new Promise((r) => setTimeout(r, 5000));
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
    add("demo pool quote", false, err instanceof Error ? err.message.slice(0, 100) : "quote failed");
  }

  // 6. Keeper account funded with at least 5 XLM (via Horizon).
  try {
    if (!keeperSecret) throw new Error("KEEPER_SECRET not set");
    if (!keeper) throw new Error("KEEPER_SECRET is not a valid secret key");
    const horizon = new Horizon.Server(process.env.HORIZON_URL ?? deployment.horizonUrl ?? DEFAULT_HORIZON_URL);
    const account = await horizon.loadAccount(keeper.publicKey());
    const native = account.balances.find((b) => b.asset_type === "native");
    const xlm = native ? Number(native.balance) : 0;
    add("keeper funded", xlm >= 5, `${keeper.publicKey()} has ${xlm.toFixed(2)} XLM`);
    if (process.env.DEPLOY_SECRET) {
      const deployer = Keypair.fromSecret(process.env.DEPLOY_SECRET).publicKey();
      add("keeper is not deployer", keeper.publicKey() !== deployer, keeper.publicKey() !== deployer ? "different accounts" : "same account");
    }
  } catch (err) {
    add("keeper funded", false, err instanceof Error ? err.message.slice(0, 100) : "Horizon error");
  }

  // 7. DB writable.
  try {
    const db = await openStore({
      dataDir: process.env.DATA_DIR ?? "./data",
      databaseUrl: process.env.DATABASE_URL?.trim() || undefined,
    });
    try {
      await db.setKv("doctor", String(Date.now()));
      const v = await db.getKv("doctor");
      const target = db.backend === "postgres" ? "shared Postgres database" : "data/autopilot.db";
      add("db writable", v !== null, `${target} is writable`);
    } finally {
      await db.close();
    }
  } catch (err) {
    add("db writable", false, err instanceof Error ? err.message.slice(0, 100) : "DB error");
  }

  printChecks(checks);
  const failed = checks.filter((c) => !c.ok);
  if (failed.length > 0) {
    log(`\n${failed.length} check(s) failed`);
    process.exit(1);
  }
  log(`\nall ${checks.length} checks passed`);
}

function printChecks(checks: Check[]): void {
  for (const c of checks) {
    log(`${c.ok ? "PASS" : "FAIL"}  ${c.name.padEnd(20)} ${c.detail}`);
  }
}

main().catch((err) => {
  console.error(`[doctor] failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
