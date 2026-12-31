import "dotenv/config";
import { Keypair, rpc } from "@stellar/stellar-sdk";
import { DEFAULT_AQUARIUS_API_URL, DEFAULT_RPC_URL } from "@autopilot/sdk";
import { buildSmartAccountDryRun } from "../apps/keeper/src/smart-account-dry-run.js";
import { loadSmartAccountEnv } from "../apps/keeper/src/smart-account-env.js";

const DECIMALS = 7;

interface DryRunArgs {
  tokenIn: "XLM" | "USDC";
  amount: string;
  fee: string;
}

function parseTokenIn(value: string): "XLM" | "USDC" {
  const upper = value.trim().toUpperCase();
  if (upper !== "XLM" && upper !== "USDC") {
    throw new Error("--token-in must be XLM or USDC");
  }
  return upper;
}

function parseUnits(value: string, field: string): bigint {
  if (!/^\d+(\.\d+)?$/.test(value)) throw new Error(`${field} must be a positive decimal (max ${DECIMALS} decimals)`);
  const [whole, frac = ""] = value.split(".");
  if (frac.length > DECIMALS) {
    throw new Error(`${field} must have at most ${DECIMALS} decimals`);
  }
  const raw = BigInt(`${whole}${frac.padEnd(DECIMALS, "0")}`);
  if (raw <= 0n) throw new Error(`${field} must be positive`);
  return raw;
}

function parseArgs(argv: string[]): DryRunArgs {
  let tokenIn: "XLM" | "USDC" = "XLM";
  let amount = "10";
  let fee = "0.01";
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--token-in") tokenIn = parseTokenIn(argv[i + 1] ?? "");
    else if (arg.startsWith("--token-in=")) tokenIn = parseTokenIn(arg.slice("--token-in=".length));
    else if (arg === "--amount") amount = argv[i + 1] ?? "";
    else if (arg.startsWith("--amount=")) amount = arg.slice("--amount=".length);
    else if (arg === "--fee") fee = argv[i + 1] ?? "";
    else if (arg.startsWith("--fee=")) fee = arg.slice("--fee=".length);
    else throw new Error(`unknown argument: ${arg}`);
  }
  return { tokenIn, amount, fee };
}

function sourcePublicKey(): string {
  const secret = process.env.KEEPER_SECRET?.trim();
  if (!secret || !/^S[A-Z2-7]{55}$/.test(secret)) {
    throw new Error("KEEPER_SECRET is not set in .env (testnet key; dry run uses only its public key)");
  }
  return Keypair.fromSecret(secret).publicKey();
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const amountIn = parseUnits(args.amount, "--amount");
  const feeAmount = parseUnits(args.fee, "--fee");
  const config = loadSmartAccountEnv();
  const server = new rpc.Server(process.env.RPC_URL ?? DEFAULT_RPC_URL);
  const result = await buildSmartAccountDryRun({
    config,
    server,
    source: sourcePublicKey(),
    tokenIn: args.tokenIn,
    amountIn,
    feeAmount,
    apiUrl: process.env.AQUARIUS_API_URL ?? DEFAULT_AQUARIUS_API_URL,
  });

  console.log("[smart-account dry-run] testnet only; nothing is signed or sent");
  console.log(`[smart-account dry-run] smart account: ${config.smartAccount}`);
  console.log(
    `[smart-account dry-run] swap: ${result.tokenIn} -> ${result.tokenOut}, amount in ${result.amountIn}, min out ${result.minOut}, swap rule ${result.swapRuleId}, nonce ${result.swapNonce}`,
  );
  console.log(
    `[smart-account dry-run] fee: amount ${result.feeAmount}, token ${result.tokenOut}, recipient ${config.feeRecipient}, fee rule ${result.feeRuleId}, nonce ${result.feeNonce}`,
  );
  console.log(`[smart-account dry-run] auth expiration ledger: ${result.signatureExpirationLedger}`);
  console.log(`[smart-account dry-run] swap tx (not sent): ${result.swapTx.toXDR()}`);
  console.log(`[smart-account dry-run] fee tx (not sent): ${result.feeTx.toXDR()}`);
  console.log("[smart-account dry-run] complete: both transactions built, nothing sent");
}

const invokedAsScript = (process.argv[1] ?? "").replace(/\\/g, "/").endsWith("/scripts/smart-account-dry-run.ts");
if (invokedAsScript) {
  main().catch((err) => {
    console.error(
      `[smart-account dry-run] failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  });
}
