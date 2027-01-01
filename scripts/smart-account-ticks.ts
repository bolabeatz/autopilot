import "dotenv/config";
import { openStore } from "../apps/keeper/src/db.js";
import {
  formatSmartAccountTicks,
  parseSmartAccountTicksArgs,
} from "../apps/keeper/src/smart-account-ticks.js";

async function main(): Promise<void> {
  const { policy, limit } = parseSmartAccountTicksArgs(process.argv.slice(2));
  const db = await openStore({
    dataDir: process.env.DATA_DIR ?? "./data",
    databaseUrl: process.env.DATABASE_URL?.trim() || undefined,
  });
  try {
    const rows = await db.getSmartAccountTicks(policy, limit);
    for (const line of formatSmartAccountTicks(policy, rows, db.backend)) {
      console.log(line);
    }
  } finally {
    await db.close();
  }
}

const invokedAsScript = (process.argv[1] ?? "").replace(/\\/g, "/").endsWith("/scripts/smart-account-ticks.ts");
if (invokedAsScript) {
  main().catch((err) => {
    console.error(`[smart-account ticks] failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
