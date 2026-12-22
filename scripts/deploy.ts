import "dotenv/config";
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  Address,
  Asset,
  BASE_FEE,
  Keypair,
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
  REFLECTOR_EXTERNAL_FEED,
  TESTNET_PASSPHRASE,
  TESTNET_ROUTER,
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

function log(line: string): void {
  console.log(`[deploy] ${line}`);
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

async function main(): Promise<void> {
  const server = new rpc.Server(RPC_URL);
  const deployer = ensureSecret("DEPLOY_SECRET");
  await ensureFunded(server, deployer);
  log(`deployer: ${deployer.publicKey()}`);

  if (!existsSync(VAULT_WASM_PATH) || !existsSync(FACTORY_WASM_PATH)) {
    throw new Error("contract wasm not found. Run `npm run build:contracts` first.");
  }
  const wasm = readFileSync(VAULT_WASM_PATH);
  const wasmHash = createHash("sha256").update(wasm).digest();
  const factoryWasm = readFileSync(FACTORY_WASM_PATH);
  const factoryWasmHash = createHash("sha256").update(factoryWasm).digest();

  const uploadWasm = async (bytes: Buffer, label: string, hash: Buffer): Promise<void> => {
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
      } else {
        throw err;
      }
    }
    log(`${label} wasm hash: ${hash.toString("hex")}`);
  };

  // 1. Upload the vault wasm (factory deploys vaults from this hash) and the factory wasm.
  await uploadWasm(wasm, "vault", wasmHash);
  await uploadWasm(factoryWasm, "factory", factoryWasmHash);

  // 2. Deploy the factory with the vault wasm hash as its constructor argument.
  const salt = randomBytes(32);
  const account = await server.getAccount(deployer.publicKey());
  const createTx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(
      Operation.createCustomContract({
        address: Address.fromString(deployer.publicKey()),
        wasmHash: factoryWasmHash,
        salt,
        constructorArgs: [xdr.ScVal.scvBytes(wasmHash)],
      }),
    )
    .setTimeout(120)
    .build();
  const preparedCreate = await server.prepareTransaction(createTx);
  const created = await send(server, preparedCreate as Transaction, deployer);
  const factory = String(created.returnValue ?? "");
  if (!factory.startsWith("C")) throw new Error("factory address not returned by createCustomContract");
  log(`factory deployed: ${factory} (${created.hash})`);

  // 3. Quote asset: reuse an existing TUSDC SAC, or deploy a new one (test token).
  const existing: Deployment | null = existsSync(DEPLOYMENT_PATH)
    ? (JSON.parse(readFileSync(DEPLOYMENT_PATH, "utf8")) as Deployment)
    : null;

  let quoteAsset = existing?.quoteAsset;
  if (!quoteAsset || !quoteAsset.sac) {
    const issuer = ensureSecret("ADMIN_SECRET");
    await ensureFunded(server, issuer);
    const asset = new Asset("TUSDC", issuer.publicKey());
    const sac = asset.contractId(NETWORK_PASSPHRASE);
    const issuerAccount = await server.getAccount(issuer.publicKey());
    const sacTx = new TransactionBuilder(issuerAccount, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
      .addOperation(Operation.createStellarAssetContract({ asset }))
      .setTimeout(120)
      .build();
    const preparedSac = await server.prepareTransaction(sacTx);
    const sacRes = await send(server, preparedSac as Transaction, issuer);
    log(`TUSDC SAC created: ${sac} (${sacRes.hash})`);
    quoteAsset = { code: "TUSDC", issuer: issuer.publicKey(), sac };
  } else {
    log(`reusing TUSDC SAC: ${quoteAsset.sac}`);
  }

  const latest = await server.getLatestLedger();
  const deployment: Deployment = {
    network: "testnet",
    networkPassphrase: NETWORK_PASSPHRASE,
    rpcUrl: RPC_URL,
    horizonUrl: HORIZON_URL,
    factory,
    router: existing?.router ?? TESTNET_ROUTER,
    oracle: existing?.oracle ?? REFLECTOR_EXTERNAL_FEED,
    xlm: TESTNET_XLM_SAC,
    quoteAsset,
    demoPool: existing?.demoPool ?? "",
    seed: existing?.seed ?? { xlm: "50000", quote: "5000", price: "0.10" },
    deployedAtLedger: Number(latest.sequence),
    notes: "TUSDC is a test token with no value. Testnet only.",
  };
  writeFileSync(DEPLOYMENT_PATH, `${JSON.stringify(deployment, null, 2)}\n`);
  log(`wrote deployments/testnet.json (ledger ${deployment.deployedAtLedger})`);
}

main().catch((err) => {
  console.error(`[deploy] failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
