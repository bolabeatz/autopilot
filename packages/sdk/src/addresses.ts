import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import type { Deployment } from "./types.js";

export const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";
export const DEFAULT_RPC_URL = "https://soroban-testnet.stellar.org";
export const DEFAULT_HORIZON_URL = "https://horizon-testnet.stellar.org";
export const DEFAULT_AQUARIUS_API_URL = "https://amm-api-testnet.aqua.network/api/external/v2";

/** Native XLM Stellar Asset Contract (SAC) address on testnet. */
export const TESTNET_XLM_SAC = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

/** Aquarius router on testnet (spike S1). */
export const TESTNET_ROUTER = "CBCFTQSPDBAIZ6R6PJQKSQWKNKWH2QIV3I4J72SHWBIK3ADRRAM5A6GD";

/**
 * Official Circle USDC on Stellar testnet (testnet asset, no real value).
 * The external Reflector feed prices XLM in USD, so USDC is treated as pegged to 1 USD.
 */
export const TESTNET_USDC_CODE = "USDC";
export const TESTNET_USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
export const TESTNET_USDC_SAC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";

/** Reflector external feed on testnet, USD base, Asset::Other("XLM"), 14 decimals (spike S3). */
export const REFLECTOR_EXTERNAL_FEED = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63";

/** Chainlink Data Feeds proxy on Stellar testnet (serves every feed by 32-byte data_id). */
export const CHAINLINK_TESTNET_PROXY = "CBUF6IADAWPWIDWRTHJNINKXHG2UTIQ6TU2F2HRAXWAI7OT3KJPKK6O4";

/** Chainlink XLM/USD data_id (32 bytes, hex). */
export const CHAINLINK_XLM_USD_DATA_ID = "017be2f55a000332000000000000000000000000000000000000000000000000";

/** Friendbot for testnet funding only. */
export const FRIENDBOT_URL = "https://friendbot.stellar.org";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/** Load `deployments/testnet.json`. Public addresses only, no secrets. */
export function loadDeployment(path: string = resolve(repoRoot, "deployments/testnet.json")): Deployment {
  const raw = readFileSync(path, "utf8");
  return JSON.parse(raw) as Deployment;
}

export function repoPath(...parts: string[]): string {
  return resolve(repoRoot, ...parts);
}
