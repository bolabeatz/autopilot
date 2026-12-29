import { Address, BASE_FEE, Contract, TransactionBuilder, scValToNative, xdr, rpc } from "@stellar/stellar-sdk";
import { TESTNET_PASSPHRASE } from "./addresses.js";
import { normalizePrice } from "./math.js";
import type { OraclePrice } from "./types.js";

/** Max age for a trigger price and for the slippage floor, in seconds. */
export const MAX_ORACLE_AGE_SECS = 300;
/** Reject oracle timestamps more than this many seconds in the future. */
export const TIME_FUTURE_TOLERANCE_SECS = 30;

/** ScVal for Reflector `Asset::Other("XLM")`. */
export function xlmOracleAsset(): xdr.ScVal {
  return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Other"), xdr.ScVal.scvSymbol("XLM")]);
}

interface RawPriceData {
  price: bigint | number | string;
  timestamp: bigint | number | string;
}

/**
 * Read the XLM price from a Reflector SEP-40 feed via simulation.
 * The external feed prices XLM in USD; the quote asset (testnet USDC) is treated as pegged to 1 USD.
 * No signing: `source` only pays the simulated fee.
 */
export async function readOraclePrice(
  server: rpc.Server,
  feed: string,
  source: string,
  options: { networkPassphrase?: string } = {},
): Promise<OraclePrice> {
  const networkPassphrase = options.networkPassphrase ?? TESTNET_PASSPHRASE;
  const contract = new Contract(feed);

  const run = async (method: string, args: xdr.ScVal[]): Promise<unknown> => {
    const account = await server.getAccount(source);
    const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase })
      .addOperation(contract.call(method, ...args))
      .setTimeout(30)
      .build();
    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      throw new Error(`oracle simulation failed: ${sim.error}`);
    }
    const retval = sim.result?.retval;
    if (!retval) {
      throw new Error("oracle simulation returned no value");
    }
    return scValToNative(retval);
  };

  const decimals = Number(await run("decimals", []));
  if (!Number.isInteger(decimals) || decimals < 0) {
    throw new Error("oracle decimals is invalid");
  }

  const raw = await run("lastprice", [xlmOracleAsset()]);
  if (raw === null || raw === undefined || typeof raw !== "object") {
    throw new Error("oracle has no XLM price");
  }
  const data = raw as unknown as RawPriceData;
  const rawPrice = BigInt(data.price);
  const updatedAt = Number(BigInt(data.timestamp));
  const price7 = normalizePrice(rawPrice, decimals);
  if (price7 <= 0n) {
    throw new Error("oracle price is not positive");
  }
  return { price7, updatedAt, rawPrice, decimals };
}

/** True when the oracle timestamp is fresh relative to `now`. */
export function isOracleFresh(
  updatedAt: number,
  now: number,
  maxAgeSecs: number = MAX_ORACLE_AGE_SECS,
): boolean {
  if (updatedAt > now + TIME_FUTURE_TOLERANCE_SECS) return false;
  if (now > updatedAt && now - updatedAt > maxAgeSecs) return false;
  return true;
}

/** Address helper so callers do not import the SDK base twice. */
export function addressToString(address: Address): string {
  return address.toString();
}
