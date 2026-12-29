import "dotenv/config";
import { z } from "zod";
import { DEFAULT_AQUARIUS_API_URL, DEFAULT_RPC_URL, TESTNET_PASSPHRASE } from "@autopilot/sdk";

const schema = z.object({
  RPC_URL: z.string().url().default(DEFAULT_RPC_URL),
  AQUARIUS_API_URL: z.string().url().default(DEFAULT_AQUARIUS_API_URL),
  KEEPER_SECRET: z.string().regex(/^S[A-Z2-7]{55}$/, "KEEPER_SECRET must be a testnet secret key (S...)"),
  KEEPER_INTERVAL_MS: z.coerce.number().int().min(1000).default(15000),
  KEEPER_DRY_RUN: z.coerce.number().int().min(0).max(1).default(0),
  DEMO_MAX_ORDER_XLM: z.coerce.number().int().min(0).default(1000),
  DATA_DIR: z.string().default("./data"),
  NETWORK_PASSPHRASE: z.string().default(TESTNET_PASSPHRASE),
});

export type KeeperEnv = z.infer<typeof schema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): KeeperEnv {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const names = parsed.error.issues.map((i) => i.path.join(".") || "env").join(", ");
    throw new Error(`Invalid keeper env: ${names}`);
  }
  return parsed.data;
}
