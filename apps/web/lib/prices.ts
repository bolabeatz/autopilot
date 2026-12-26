import { isOracleFresh, MAX_ORACLE_AGE_SECS, readOraclePrice } from "@autopilot/sdk";
import { readDemoPoolPrice } from "./pool";
import { errorMessage, getDeployment, getServer, readSource } from "./server";

export interface PricesResponse {
  oracle: { price7: string; updatedAt: number; ageSecs: number; fresh: boolean } | null;
  oracleError: string | null;
  pool: { pool: string; xlm: string; quote: string; price7: string } | null;
  poolError: string | null;
  quoteCode: string;
}

/** Oracle and demo pool prices. Used by the dashboard page (server) and `/api/prices`. */
export async function loadPrices(): Promise<PricesResponse> {
  const deployment = getDeployment();
  const server = getServer(deployment);
  const source = readSource(deployment);
  const now = Math.floor(Date.now() / 1000);

  let oracle: PricesResponse["oracle"] = null;
  let oracleError: string | null = null;
  try {
    const price = await readOraclePrice(server, deployment.oracle, source, {
      networkPassphrase: deployment.networkPassphrase,
    });
    oracle = {
      price7: price.price7.toString(),
      updatedAt: price.updatedAt,
      ageSecs: now - price.updatedAt,
      fresh: isOracleFresh(price.updatedAt, now, MAX_ORACLE_AGE_SECS),
    };
  } catch (err) {
    oracleError = errorMessage(err);
  }

  let pool: PricesResponse["pool"] = null;
  let poolError: string | null = null;
  try {
    pool = await readDemoPoolPrice(server, source, deployment);
  } catch (err) {
    poolError = errorMessage(err);
  }

  return { oracle, oracleError, pool, poolError, quoteCode: deployment.quoteAsset.code };
}
