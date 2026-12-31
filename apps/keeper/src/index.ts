import { loadDeployment } from "@autopilot/sdk";
import { loadEnv } from "./env.js";
import { loadSmartAccountTickConfig } from "./smart-account-env.js";
import { openStore } from "./db.js";
import { createChainCtx } from "./chain.js";
import { tick } from "./loop.js";
import { discoverVaults } from "./sync.js";

async function main(): Promise<void> {
  const env = loadEnv();
  const smartAccount = loadSmartAccountTickConfig();
  const deployment = loadDeployment();
  const db = await openStore({ dataDir: env.DATA_DIR, databaseUrl: env.DATABASE_URL });
  console.log(
    `[keeper] store: ${db.backend === "postgres" ? "shared Postgres (DATABASE_URL)" : "local SQLite (DATA_DIR)"}`,
  );
  const chain = createChainCtx({
    rpcUrl: env.RPC_URL,
    aquariusUrl: env.AQUARIUS_API_URL,
    networkPassphrase: env.NETWORK_PASSPHRASE,
    keeperSecret: env.KEEPER_SECRET,
  });
  console.log(
    `[keeper] started for ${chain.keeper.publicKey()} every ${env.KEEPER_INTERVAL_MS} ms` +
      (env.KEEPER_DRY_RUN === 1 ? " (dry run)" : ""),
  );
  if (smartAccount) {
    console.log(
      `[keeper] smart-account tick enabled (testnet only): account ${smartAccount.config.smartAccount}, policy ${smartAccount.policy}`,
    );
  }

  let running = false;
  const runTick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      // A fresh cache has no vaults yet: find the factory's vaults before the tick.
      try {
        const added = await discoverVaults(db, chain, deployment.factory);
        if (added > 0) console.log(`[keeper] discovered ${added} vault(s) from the factory`);
      } catch (err) {
        const message = err instanceof Error ? err.message : "vault discovery failed";
        console.error(`[keeper] vault discovery failed: ${message.slice(0, 160)}`);
      }
      const summary = await tick(db, chain, {
        maxOrderXlm: env.DEMO_MAX_ORDER_XLM,
        dryRun: env.KEEPER_DRY_RUN === 1,
        log: (line) => console.log(`[keeper] ${line}`),
        smartAccount: smartAccount ?? undefined,
      });
      console.log(`[keeper] tick ${JSON.stringify(summary)}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : "tick failed";
      console.error(`[keeper] tick error: ${message.slice(0, 160)}`);
    } finally {
      running = false;
    }
  };

  await runTick();
  const timer = setInterval(() => void runTick(), env.KEEPER_INTERVAL_MS);

  const stop = async () => {
    clearInterval(timer);
    await db.close().catch(() => {});
    process.exit(0);
  };
  process.on("SIGINT", () => void stop());
  process.on("SIGTERM", () => void stop());
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : "fatal error";
  console.error(`[keeper] fatal: ${message}`);
  process.exit(1);
});
