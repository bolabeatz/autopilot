import "dotenv/config";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync } from "node:fs";
import {
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Operation,
  TransactionBuilder,
  rpc,
} from "@stellar/stellar-sdk";
import {
  FRIENDBOT_URL,
  loadDeployment,
  repoPath,
  TESTNET_PASSPHRASE,
  type Deployment,
} from "@autopilot/sdk";

const NPM = process.platform === "win32" ? "npm.cmd" : "npm";
const URL = "http://localhost:3000";

function log(line: string): void {
  console.log(`[demo] ${line}`);
}

/** The keeper receives its fee in the quote asset (TUSDC), so it needs that trustline. */
async function ensureKeeperTrustline(keeper: Keypair, deployment: Deployment): Promise<void> {
  try {
    const horizon = new Horizon.Server(deployment.horizonUrl);
    const asset = new Asset(deployment.quoteAsset.code, deployment.quoteAsset.issuer);
    const account = await horizon.loadAccount(keeper.publicKey());
    const has = account.balances.some(
      (b) =>
        (b.asset_type === "credit_alphanum4" || b.asset_type === "credit_alphanum12") &&
        "asset_code" in b &&
        b.asset_code === deployment.quoteAsset.code &&
        b.asset_issuer === deployment.quoteAsset.issuer,
    );
    if (has) return;
    const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: TESTNET_PASSPHRASE })
      .addOperation(Operation.changeTrust({ asset }))
      .setTimeout(60)
      .build();
    tx.sign(keeper);
    await horizon.submitTransaction(tx);
    log(`keeper ${deployment.quoteAsset.code} trustline created (needed to receive keeper fees)`);
  } catch (err) {
    log(
      `could not add the keeper ${deployment.quoteAsset.code} trustline: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/** Testnet only: create a missing keeper key, fund it through Friendbot, and add its fee trustline. */
async function ensureKeeperSecret(server: rpc.Server, deployment: Deployment): Promise<void> {
  let current = process.env.KEEPER_SECRET;
  if (!current || !/^S[A-Z2-7]{55}$/.test(current)) {
    const keeper = Keypair.random();
    appendFileSync(repoPath(".env"), `\nKEEPER_SECRET=${keeper.secret()}\n`);
    process.env.KEEPER_SECRET = keeper.secret();
    current = keeper.secret();
    log(`KEEPER_SECRET was missing; generated a testnet key ${keeper.publicKey()} and saved it in .env`);
    log("funding the keeper with Friendbot (testnet only)");
    const res = await fetch(`${FRIENDBOT_URL}/?addr=${encodeURIComponent(keeper.publicKey())}`);
    if (!res.ok) throw new Error(`Friendbot failed with HTTP ${res.status}`);
    for (let i = 0; i < 20; i += 1) {
      try {
        await server.getAccount(keeper.publicKey());
        log("keeper funded");
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }
  await ensureKeeperTrustline(Keypair.fromSecret(current), deployment);
}

/** Testnet demo only: the faucet and "Run keeper now" buttons need this token. */
function ensureDemoToken(): void {
  const current = process.env.DEMO_TICK_TOKEN;
  if (current && current.length >= 24) return;
  const token = randomBytes(24).toString("hex");
  appendFileSync(repoPath(".env"), `\nDEMO_TICK_TOKEN=${token}\n`);
  process.env.DEMO_TICK_TOKEN = token;
  log("DEMO_TICK_TOKEN was missing; generated a demo token and saved it in .env");
}

async function main(): Promise<void> {
  const deployment = loadDeployment();
  if (!deployment.factory) {
    throw new Error("deployments/testnet.json has no factory. Run `npm run deploy` and `npm run seed` first.");
  }
  const server = new rpc.Server(deployment.rpcUrl);
  await ensureKeeperSecret(server, deployment);
  ensureDemoToken();

  log(`network: ${TESTNET_PASSPHRASE} (testnet only)`);
  log(`factory: ${deployment.factory}`);
  log(`demo pool: ${deployment.demoPool || "(none yet — run `npm run seed`)"}`);

  const children: ChildProcess[] = [];
  let stopping = false;

  const stop = (code = 0): void => {
    if (stopping) return;
    stopping = true;
    for (const child of children) {
      if (!child.killed) child.kill("SIGTERM");
    }
    setTimeout(() => process.exit(code), 500);
  };

  const start = (name: string, args: string[]): ChildProcess => {
    const child = spawn(NPM, args, {
      cwd: repoPath(),
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(child);
    const prefix = `[${name}]`;
    const pipe = (stream: NodeJS.ReadableStream | null, out: NodeJS.WriteStream) => {
      stream?.on("data", (chunk: Buffer) => {
        for (const line of chunk.toString().split(/\r?\n/)) {
          if (line.trim().length > 0) out.write(`${prefix} ${line}\n`);
        }
      });
    };
    pipe(child.stdout, process.stdout);
    pipe(child.stderr, process.stderr);
    child.on("exit", (code, signal) => {
      if (stopping) return;
      log(`${name} stopped (${signal ?? `exit ${code ?? 0}`}); stopping the other process`);
      stop(code ?? 0);
    });
    return child;
  };

  start("web", ["run", "dev", "-w", "web"]);
  start("keeper", ["run", "keeper"]);

  log(`web app: ${URL}`);
  log(`keeper runs every ${process.env.KEEPER_INTERVAL_MS ?? "15000"} ms${process.env.KEEPER_DRY_RUN === "1" ? " (dry run)" : ""}`);
  log("press Ctrl+C to stop both");

  process.on("SIGINT", () => stop(0));
  process.on("SIGTERM", () => stop(0));
}

main().catch((err) => {
  console.error(`[demo] failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
