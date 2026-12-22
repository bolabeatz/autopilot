import { Address, StrKey, xdr, type rpc } from "@stellar/stellar-sdk";
import { simulateView, TESTNET_PASSPHRASE, type Deployment } from "@autopilot/sdk";

export function sortTokens(addrs: string[]): string[] {
  return [...addrs].sort((a, b) =>
    Buffer.compare(Buffer.from(StrKey.decodeContract(a)), Buffer.from(StrKey.decodeContract(b))),
  );
}

interface PoolEntry {
  indexHex: string;
  pool: string;
}

async function listPools(
  server: rpc.Server,
  source: string,
  router: string,
  tokenVals: xdr.ScVal[],
): Promise<PoolEntry[]> {
  const raw = await simulateView<unknown>(server, TESTNET_PASSPHRASE, source, router, "get_pools", [
    xdr.ScVal.scvVec(tokenVals),
  ]);
  const pairs: Array<[unknown, unknown]> =
    raw instanceof Map ? [...raw.entries()] : Object.entries(raw as Record<string, unknown>);
  return pairs.map(([k, v]) => {
    let indexHex: string;
    if (k instanceof Uint8Array) indexHex = Buffer.from(k).toString("hex");
    else if (typeof k === "string" && k.includes(",")) {
      indexHex = Buffer.from(k.split(",").map(Number)).toString("hex");
    } else indexHex = String(k);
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

export interface PoolPrice {
  pool: string;
  xlm: string;
  quote: string;
  price7: string;
}

/** Read the demo pool reserves from the Aquarius router and compute the mid price. */
export async function readDemoPoolPrice(
  server: rpc.Server,
  source: string,
  deployment: Deployment,
): Promise<PoolPrice | null> {
  if (!deployment.demoPool) return null;
  const tokens = sortTokens([deployment.quoteAsset.sac, deployment.xlm]);
  const tokenVals = tokens.map((t) => Address.fromString(t).toScVal());
  const pools = await listPools(server, source, deployment.router, tokenVals);
  const entry = pools.find((p) => p.pool === deployment.demoPool);
  if (!entry) return null;
  const reserves = await readReserves(server, source, deployment.router, tokenVals, entry.indexHex);
  const quote = reserves[tokens.indexOf(deployment.quoteAsset.sac)] ?? 0n;
  const xlm = reserves[tokens.indexOf(deployment.xlm)] ?? 0n;
  if (xlm <= 0n) return null;
  return {
    pool: entry.pool,
    xlm: xlm.toString(),
    quote: quote.toString(),
    price7: ((quote * 10_000_000n) / xlm).toString(),
  };
}
