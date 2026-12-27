import { Keypair, rpc } from "@stellar/stellar-sdk";
import {
  executeOrder,
  getAquariusQuote,
  getConfig,
  listOrders,
  readOraclePrice,
  submitSigned,
  tokenBalance,
  type AquariusQuote,
  type OraclePrice,
  type Order,
  type SubmitResult,
  type VaultConfig,
} from "@autopilot/sdk";

export interface ChainCtx {
  server: rpc.Server;
  networkPassphrase: string;
  keeper: Keypair;
  rpcUrl: string;
  aquariusUrl: string;
}

export function createChainCtx(input: {
  rpcUrl: string;
  aquariusUrl: string;
  networkPassphrase: string;
  keeperSecret: string;
}): ChainCtx {
  return {
    server: new rpc.Server(input.rpcUrl),
    networkPassphrase: input.networkPassphrase,
    keeper: Keypair.fromSecret(input.keeperSecret),
    rpcUrl: input.rpcUrl,
    aquariusUrl: input.aquariusUrl,
  };
}

export async function fetchOracle(chain: ChainCtx, oracleId: string): Promise<OraclePrice> {
  return readOraclePrice(chain.server, oracleId, chain.keeper.publicKey(), {
    networkPassphrase: chain.networkPassphrase,
  });
}

export async function fetchQuote(
  chain: ChainCtx,
  tokenIn: string,
  tokenOut: string,
  amountIn: bigint,
): Promise<AquariusQuote> {
  return getAquariusQuote(tokenIn, tokenOut, amountIn, { apiUrl: chain.aquariusUrl });
}

export async function submitExecute(
  chain: ChainCtx,
  vault: string,
  feeTo: string,
  orderId: bigint,
  minOut: bigint,
  swapChainXdr: string,
): Promise<SubmitResult> {
  const tx = await executeOrder(
    chain.server,
    chain.networkPassphrase,
    chain.keeper.publicKey(),
    vault,
    feeTo,
    orderId,
    minOut,
    swapChainXdr,
  );
  tx.sign(chain.keeper);
  return submitSigned(chain.server, tx);
}

export async function checkTx(
  chain: ChainCtx,
  hash: string,
): Promise<"SUCCESS" | "FAILED" | "NOT_FOUND"> {
  const res = await chain.server.getTransaction(hash);
  if (res.status === "SUCCESS") return "SUCCESS";
  if (res.status === "FAILED") return "FAILED";
  return "NOT_FOUND";
}

export interface VaultSnapshot {
  config: VaultConfig;
  orders: Order[];
  balances: { xlm: bigint; quote: bigint };
}

export async function readVaultSnapshot(
  chain: ChainCtx,
  vault: string,
): Promise<VaultSnapshot> {
  const source = chain.keeper.publicKey();
  const config = await getConfig(chain.server, chain.networkPassphrase, source, vault);
  const orders = await listOrders(chain.server, chain.networkPassphrase, source, vault);
  const xlm = await tokenBalance(
    chain.server,
    chain.networkPassphrase,
    source,
    config.xlm,
    vault,
  );
  const quote = await tokenBalance(
    chain.server,
    chain.networkPassphrase,
    source,
    config.quoteAsset,
    vault,
  );
  return { config, orders, balances: { xlm, quote } };
}
