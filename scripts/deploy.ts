import "dotenv/config";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  Address,
  Asset,
  BASE_FEE,
  Keypair,
  nativeToScVal,
  Operation,
  Transaction,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import {
  DEFAULT_HORIZON_URL,
  DEFAULT_RPC_URL,
  FRIENDBOT_URL,
  CHAINLINK_TESTNET_PROXY,
  CHAINLINK_XLM_USD_DATA_ID,
  REFLECTOR_EXTERNAL_FEED,
  TESTNET_PASSPHRASE,
  TESTNET_ROUTER,
  TESTNET_USDC_CODE,
  TESTNET_USDC_ISSUER,
  TESTNET_USDC_SAC,
  TESTNET_XLM_SAC,
  repoPath,
  type Deployment,
} from "@autopilot/sdk";

const RPC_URL = process.env.RPC_URL ?? DEFAULT_RPC_URL;
const HORIZON_URL = process.env.HORIZON_URL ?? DEFAULT_HORIZON_URL;
const NETWORK_PASSPHRASE = TESTNET_PASSPHRASE;
const DEPLOYMENT_PATH = repoPath("deployments/testnet.json");
const VAULT_WASM_PATH = repoPath("contracts/target/wasm32v1-none/release/autopilot_vault.wasm");
const FACTORY_WASM_PATH = repoPath("contracts/target/wasm32v1-none/release/autopilot_factory.wasm");
const ORACLE_WASM_PATH = repoPath("contracts/target/wasm32v1-none/release/autopilot_oracle.wasm");
const STELLAR_CLI = process.env.STELLAR_CLI ?? "stellar";
/** Keeper bounty share of each swap output, in bps (25 = 0.25%). Pinned by the factory. */
const KEEPER_FEE_BPS = 25;

function log(line: string): void {
  console.log(`[deploy] ${line}`);
}

/** True when testnet storage rent pushes the fee above the protocol uint32 fee limit. */
function isFeeOverflow(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /maximum uint32/i.test(message);
}

function redact(text: string, secret: string): string {
  return secret ? text.split(secret).join("***") : text;
}

/** Run the Stellar CLI, which wraps the transaction fee in a fee bump. */
function runStellarCli(args: string[], secret: string): string {
  const res = spawnSync(STELLAR_CLI, args, { encoding: "utf8", timeout: 240_000, env: process.env });
  if (res.error) {
    const error = res.error as NodeJS.ErrnoException;
    if (error.code === "ENOENT") {
      throw new Error(
        `Stellar CLI (${STELLAR_CLI}) was not found. Install Stellar CLI 30.0.1 or set STELLAR_CLI, then run the deploy again.`,
      );
    }
    throw new Error(`Stellar CLI failed: ${redact(error.message, secret)}`);
  }
  const output = redact(`${res.stdout ?? ""}\n${res.stderr ?? ""}`, secret);
  if (res.status !== 0) {
    const tail = output.trim().split("\n").slice(-3).join(" | ");
    throw new Error(`Stellar CLI failed (exit ${res.status}): ${tail}`);
  }
  return output;
}

function ensureSecret(name: string): Keypair {
  const value = process.env[name];
  if (value && /^S[A-Z2-7]{55}$/.test(value)) return Keypair.fromSecret(value);
  log(`${name} is not set; generating a testnet key and saving it in .env`);
  const kp = Keypair.random();
  appendFileSync(repoPath(".env"), `\n${name}=${kp.secret()}\n`);
  return kp;
}

async function ensureFunded(server: rpc.Server, kp: Keypair): Promise<void> {
  try {
    await server.getAccount(kp.publicKey());
    return;
  } catch {
    // fall through to Friendbot (testnet only)
  }
  log(`funding ${kp.publicKey()} with Friendbot (testnet only)`);
  const res = await fetch(`${FRIENDBOT_URL}/?addr=${encodeURIComponent(kp.publicKey())}`);
  if (!res.ok) throw new Error(`Friendbot failed with HTTP ${res.status}`);
  for (let i = 0; i < 20; i += 1) {
    try {
      await server.getAccount(kp.publicKey());
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  throw new Error("account not visible after Friendbot funding");
}

async function send(
  server: rpc.Server,
  tx: Transaction,
  signer: Keypair,
): Promise<{ hash: string; returnValue: unknown; ledger: number }> {
  tx.sign(signer);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") {
    throw new Error(`send failed: ${JSON.stringify(sent.errorResult ?? sent.status)}`);
  }
  const final = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (final.status !== "SUCCESS") {
    throw new Error(`tx ${sent.hash} failed with status ${final.status}`);
  }
  return {
    hash: sent.hash,
    returnValue: final.returnValue ? scValToNative(final.returnValue) : undefined,
    ledger: "ledger" in final ? Number(final.ledger) : 0,
  };
}

/** Ledger of the factory deploy tx: read the contract instance entry it created. */
async function contractInstanceLedger(server: rpc.Server, contractId: string): Promise<number> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      const data = await server.getContractData(contractId, xdr.ScVal.scvLedgerKeyContractInstance());
      const ledger = Number(data.lastModifiedLedgerSeq ?? 0);
      if (ledger > 0) return ledger;
    } catch {
      // The new contract instance may not be visible yet.
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`cannot read the creation ledger of factory ${contractId}`);
}

async function main(): Promise<void> {
  const server = new rpc.Server(RPC_URL);
  const deployer = ensureSecret("DEPLOY_SECRET");
  await ensureFunded(server, deployer);
  log(`deployer: ${deployer.publicKey()}`);

  if (!existsSync(VAULT_WASM_PATH) || !existsSync(FACTORY_WASM_PATH) || !existsSync(ORACLE_WASM_PATH)) {
    throw new Error("contract wasm not found. Run `npm run build:contracts` first.");
  }
  const wasm = readFileSync(VAULT_WASM_PATH);
  const wasmHash = createHash("sha256").update(wasm).digest();
  const factoryWasm = readFileSync(FACTORY_WASM_PATH);
  const factoryWasmHash = createHash("sha256").update(factoryWasm).digest();
  const oracleWasm = readFileSync(ORACLE_WASM_PATH);
  const oracleWasmHash = createHash("sha256").update(oracleWasm).digest();

  const uploadWasm = async (bytes: Buffer, label: string, hash: Buffer): Promise<void> => {
    // Skip the upload when this exact wasm is already on-chain (re-running deploy).
    const codeKey = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash }));
    const onChain = await server.getLedgerEntries(codeKey);
    if (onChain.entries.length > 0) {
      log(`${label} wasm is already on-chain; reusing it`);
      return;
    }
    try {
      const account = await server.getAccount(deployer.publicKey());
      const uploadTx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
        .addOperation(Operation.uploadContractWasm({ wasm: bytes }))
        .setTimeout(120)
        .build();
      const prepared = await server.prepareTransaction(uploadTx);
      const res = await send(server, prepared as Transaction, deployer);
      log(`${label} wasm uploaded in ${res.hash}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/exist/i.test(message)) {
        log(`${label} wasm already uploaded; reusing it`);
      } else if (isFeeOverflow(err)) {
        log(`${label} wasm upload fee is above the uint32 limit; using Stellar CLI with a fee bump`);
        const wasmPath =
          label === "vault" ? VAULT_WASM_PATH : label === "factory" ? FACTORY_WASM_PATH : ORACLE_WASM_PATH;
        runStellarCli(
          ["contract", "upload", "--wasm", wasmPath, "--source-account", deployer.secret(), "--network", "testnet"],
          deployer.secret(),
        );
        const uploaded = await server.getLedgerEntries(codeKey);
        if (uploaded.entries.length === 0) {
          throw new Error(`${label} wasm is not on-chain after the Stellar CLI upload`);
        }
        log(`${label} wasm uploaded with Stellar CLI`);
      } else {
        throw err;
      }
    }
    log(`${label} wasm hash: ${hash.toString("hex")}`);
  };

  // 1. Quote asset: the official Circle USDC asset on Stellar testnet (testnet asset,
  // no real value). Its issuer key is not ours, so there is no SAC to deploy and no mint.
  const existing: Deployment | null = existsSync(DEPLOYMENT_PATH)
    ? (JSON.parse(readFileSync(DEPLOYMENT_PATH, "utf8")) as Deployment)
    : null;
  const usdcSac = new Asset(TESTNET_USDC_CODE, TESTNET_USDC_ISSUER).contractId(NETWORK_PASSPHRASE);
  if (usdcSac !== TESTNET_USDC_SAC) throw new Error("unexpected testnet USDC SAC address");
  const quoteAsset = { code: TESTNET_USDC_CODE, issuer: TESTNET_USDC_ISSUER, sac: usdcSac };
  log(`quote asset: official testnet ${quoteAsset.code} (${quoteAsset.sac})`);
  const router = existing?.router ?? TESTNET_ROUTER;
  // A new quote asset needs a new demo pool and seed; keep old ones only when the quote is unchanged.
  const sameQuote = existing?.quoteAsset?.sac === quoteAsset.sac;
  const defaultSeed = { xlm: "15000", quote: "1725", price: "0.115" };

  // 2. Upload the vault wasm (factory deploys vaults from this hash) and the factory wasm.
  await uploadWasm(wasm, "vault", wasmHash);
  await uploadWasm(factoryWasm, "factory", factoryWasmHash);
  await uploadWasm(oracleWasm, "oracle", oracleWasmHash);

  // 2b. Deploy the price oracle aggregator (Reflector primary, Chainlink fallback).
  // Every vault from the factory reads this one pinned oracle contract.
  let oracle = existing?.oracleSources ? existing.oracle : "";
  let oracleDeployTx: string | undefined = existing?.oracleDeployTx;
  if (!oracle) {
    const oracleSalt = randomBytes(32);
    const oracleAccount = await server.getAccount(deployer.publicKey());
    const oracleTx = new TransactionBuilder(oracleAccount, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
      .addOperation(
        Operation.createCustomContract({
          address: Address.fromString(deployer.publicKey()),
          wasmHash: oracleWasmHash,
          salt: oracleSalt,
          constructorArgs: [
            Address.fromString(REFLECTOR_EXTERNAL_FEED).toScVal(),
            Address.fromString(CHAINLINK_TESTNET_PROXY).toScVal(),
            xdr.ScVal.scvBytes(Buffer.from(CHAINLINK_XLM_USD_DATA_ID, "hex")),
          ],
        }),
      )
      .setTimeout(120)
      .build();
    try {
      const preparedOracle = await server.prepareTransaction(oracleTx);
      const created = await send(server, preparedOracle as Transaction, deployer);
      oracle = String(created.returnValue ?? "");
      oracleDeployTx = created.hash;
      if (!oracle.startsWith("C")) throw new Error("oracle address not returned by createCustomContract");
    } catch (err) {
      if (!isFeeOverflow(err)) throw err;
      log("oracle deployment fee is above the uint32 limit; using Stellar CLI with a fee bump");
      const output = runStellarCli(
        [
          "contract",
          "deploy",
          "--wasm",
          ORACLE_WASM_PATH,
          "--source-account",
          deployer.secret(),
          "--network",
          "testnet",
          "--",
          "--primary",
          REFLECTOR_EXTERNAL_FEED,
          "--fallback",
          CHAINLINK_TESTNET_PROXY,
          "--fallback_data_id",
          CHAINLINK_XLM_USD_DATA_ID,
        ],
        deployer.secret(),
      );
      const match = output.match(/\bC[A-Z2-7]{55}\b/);
      if (!match) throw new Error("Stellar CLI deploy did not return an oracle address");
      oracle = match[0];
      const hashMatch = output.match(/\b[0-9a-f]{64}\b/);
      if (hashMatch) {
        const final = await server.pollTransaction(hashMatch[0], { attempts: 30 });
        if (final.status !== "SUCCESS") {
          throw new Error(`oracle deploy tx ${hashMatch[0]} has status ${final.status}`);
        }
        oracleDeployTx = hashMatch[0];
      }
    }
    log(`oracle aggregator deployed: ${oracle}${oracleDeployTx ? ` (${oracleDeployTx})` : ""}`);
  } else {
    log(`oracle aggregator already on-chain; reusing ${oracle}`);
  }

  // 3. Deploy the factory. The constructor pins the vault wasm hash and the one
  // quote asset, router and oracle that every vault from this factory must use.
  const salt = randomBytes(32);
  const account = await server.getAccount(deployer.publicKey());
  const createTx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(
      Operation.createCustomContract({
        address: Address.fromString(deployer.publicKey()),
        wasmHash: factoryWasmHash,
        salt,
        constructorArgs: [
          xdr.ScVal.scvBytes(wasmHash),
          Address.fromString(quoteAsset.sac).toScVal(),
          Address.fromString(router).toScVal(),
          Address.fromString(oracle).toScVal(),
          nativeToScVal(KEEPER_FEE_BPS, { type: "u32" }),
        ],
      }),
    )
    .setTimeout(120)
    .build();
  let factory = "";
  let factoryTxHash: string | undefined;
  let factoryLedger = 0;
  try {
    const preparedCreate = await server.prepareTransaction(createTx);
    const created = await send(server, preparedCreate as Transaction, deployer);
    factory = String(created.returnValue ?? "");
    factoryTxHash = created.hash;
    factoryLedger = created.ledger;
    if (!factory.startsWith("C")) throw new Error("factory address not returned by createCustomContract");
  } catch (err) {
    if (!isFeeOverflow(err)) throw err;
    log("factory deployment fee is above the uint32 limit; using Stellar CLI with a fee bump");
    const output = runStellarCli(
      [
        "contract",
        "deploy",
        "--wasm",
        FACTORY_WASM_PATH,
        "--source-account",
        deployer.secret(),
        "--network",
        "testnet",
        "--",
        "--vault_wasm_hash",
        wasmHash.toString("hex"),
        "--quote_asset",
        quoteAsset.sac,
        "--router",
        router,
        "--oracle",
        oracle,
        "--keeper_fee_bps",
        String(KEEPER_FEE_BPS),
      ],
      deployer.secret(),
    );
    const match = output.match(/\bC[A-Z2-7]{55}\b/);
    if (!match) throw new Error("Stellar CLI deploy did not return a factory address");
    factory = match[0];
    const hashMatch = output.match(/\b[0-9a-f]{64}\b/);
    if (hashMatch) {
      const final = await server.pollTransaction(hashMatch[0], { attempts: 30 });
      if (final.status !== "SUCCESS") {
        throw new Error(`factory deploy tx ${hashMatch[0]} has status ${final.status}`);
      }
      factoryTxHash = hashMatch[0];
      factoryLedger = "ledger" in final ? Number(final.ledger) : 0;
    }
  }
  log(`factory deployed: ${factory}${factoryTxHash ? ` (${factoryTxHash})` : " (Stellar CLI fee bump)"}`,);

  // Record the factory deploy tx ledger, not the latest ledger at write time.
  if (factoryLedger <= 0) {
    factoryLedger = await contractInstanceLedger(server, factory);
  }
  const deployment: Deployment = {
    network: "testnet",
    networkPassphrase: NETWORK_PASSPHRASE,
    rpcUrl: RPC_URL,
    horizonUrl: HORIZON_URL,
    factory,
    router,
    oracle,
    xlm: TESTNET_XLM_SAC,
    quoteAsset,
    oracleSources: {
      primary: REFLECTOR_EXTERNAL_FEED,
      fallback: CHAINLINK_TESTNET_PROXY,
      fallbackDataId: CHAINLINK_XLM_USD_DATA_ID,
    },
    oracleDeployTx,
    demoPool: sameQuote ? existing?.demoPool ?? "" : "",
    seed: sameQuote ? existing?.seed ?? defaultSeed : defaultSeed,
    deployedAtLedger: factoryLedger,
    notes: "Testnet only. USDC is the official Circle USDC asset on Stellar testnet; testnet USDC has no real value.",
  };
  writeFileSync(DEPLOYMENT_PATH, `${JSON.stringify(deployment, null, 2)}\n`);
  log(`wrote deployments/testnet.json (ledger ${deployment.deployedAtLedger})`);
}

main().catch((err) => {
  console.error(`[deploy] failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
