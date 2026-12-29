import "dotenv/config";
import { readFileSync } from "node:fs";
import { rpc, xdr } from "@stellar/stellar-sdk";
import { loadDeployment, repoPath } from "@autopilot/sdk";

/**
 * One-command proof check for judges.
 * Reads every testnet tx hash in README.md and docs/evidence.md, plus the contract
 * addresses in deployments/testnet.json, and checks each one against testnet.
 * Exits 1 on any missing or failed proof. Never prints secrets.
 */

const HORIZON = (process.env.HORIZON_URL ?? "https://horizon-testnet.stellar.org").replace(/\/$/, "");

function log(line: string): void {
  console.log(`[verify] ${line}`);
}

function readText(rel: string): string {
  return readFileSync(repoPath(rel), "utf8");
}

function collectTxHashes(): string[] {
  // Tx hashes only: backticked 64-hex values in evidence table rows, and explorer /tx/ links.
  // Wasm hashes in prose notes have the same shape but are not transactions.
  const hashes = new Set<string>();
  for (const file of ["README.md", "docs/evidence.md"]) {
    for (const line of readText(file).split("\n")) {
      if (line.startsWith("|")) {
        // Evidence table columns: date | ledger | tx hash | what it proves. Only the tx column counts.
        const cell = line.split("|")[3] ?? "";
        const match = cell.match(/`([0-9a-f]{64})`/);
        if (match) hashes.add(match[1]);
      }
      for (const m of line.matchAll(/\/tx\/([0-9a-f]{64})/g)) hashes.add(m[1]);
    }
  }
  return [...hashes].sort();
}

interface TxResult {
  hash: string;
  ok: boolean;
  detail: string;
}

async function checkTx(hash: string): Promise<TxResult> {
  try {
    const res = await fetch(`${HORIZON}/transactions/${hash}`, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return { hash, ok: false, detail: `Horizon HTTP ${res.status}` };
    const data = (await res.json()) as { successful?: boolean; ledger?: number };
    if (data.successful !== true) return { hash, ok: false, detail: "transaction failed on-chain" };
    return { hash, ok: true, detail: `ledger ${data.ledger ?? "?"}` };
  } catch (err) {
    return { hash, ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
}

async function checkContract(server: rpc.Server, id: string): Promise<{ id: string; ok: boolean; detail: string }> {
  try {
    const data = await server.getContractData(id, xdr.ScVal.scvLedgerKeyContractInstance());
    return { id, ok: true, detail: `ledger ${Number(data.lastModifiedLedgerSeq ?? 0)}` };
  } catch (err) {
    return { id, ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
}

async function checkAccount(id: string): Promise<{ id: string; ok: boolean; detail: string }> {
  try {
    const res = await fetch(`${HORIZON}/accounts/${id}`, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return { id, ok: false, detail: `Horizon HTTP ${res.status}` };
    return { id, ok: true, detail: "account exists" };
  } catch (err) {
    return { id, ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const i = next;
      next += 1;
      if (i >= items.length) return;
      out[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return out;
}

async function main(): Promise<void> {
  const deployment = loadDeployment();
  if (!deployment.factory) throw new Error("deployments/testnet.json has no factory");

  const contracts = [
    deployment.factory,
    deployment.router,
    deployment.oracle,
    deployment.xlm,
    deployment.quoteAsset.sac,
    deployment.demoPool,
    deployment.oracleSources?.primary ?? "",
    deployment.oracleSources?.fallback ?? "",
  ].filter((v): v is string => Boolean(v));
  const accounts = [deployment.quoteAsset.issuer].filter((v): v is string => Boolean(v));
  const hashes = collectTxHashes();

  log(`tx hashes in README.md and docs/evidence.md: ${hashes.length}`);
  log(`contracts in deployments/testnet.json: ${contracts.length}`);

  const server = new rpc.Server(deployment.rpcUrl);
  const [txResults, contractResults, accountResults] = await Promise.all([
    mapLimit(hashes, 6, checkTx),
    mapLimit(contracts, 4, (id) => checkContract(server, id)),
    mapLimit(accounts, 2, checkAccount),
  ]);

  const badTx = txResults.filter((r) => !r.ok);
  const badContracts = contractResults.filter((r) => !r.ok);
  const badAccounts = accountResults.filter((r) => !r.ok);

  for (const r of badTx) log(`FAIL tx ${r.hash}: ${r.detail}`);
  for (const r of badContracts) log(`FAIL contract ${r.id}: ${r.detail}`);
  for (const r of badAccounts) log(`FAIL account ${r.id}: ${r.detail}`);

  log(`tx ok: ${txResults.length - badTx.length}/${txResults.length}`);
  log(`contracts ok: ${contractResults.length - badContracts.length}/${contractResults.length}`);
  log(`accounts ok: ${accountResults.length - badAccounts.length}/${accountResults.length}`);

  if (badTx.length + badContracts.length + badAccounts.length > 0) {
    log("proof check FAILED");
    process.exit(1);
  }
  log("all proof checks passed (Stellar testnet only; USDC on testnet has no real value)");
}

main().catch((err) => {
  console.error(`[verify] failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
