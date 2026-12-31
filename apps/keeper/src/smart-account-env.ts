import "dotenv/config";
import { Address } from "@stellar/stellar-sdk";
import { z } from "zod";
import {
  TESTNET_PASSPHRASE,
  TESTNET_ROUTER,
  TESTNET_USDC_SAC,
  TESTNET_XLM_SAC,
} from "@autopilot/sdk";

/**
 * Testnet-only env/config for the OpenZeppelin smart-account policy prototype.
 *
 * These values are separate from the vault keeper env. They do not change the
 * keeper tick loop. The policy pins the testnet XLM/USDC token contracts, so the
 * router and token env values, when set, must equal the pinned testnet values.
 */

const U32_MAX = 0xffff_ffff;

const trimOptional = z.preprocess((value) => {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}, z.string().optional());

const requiredString = z.preprocess((value) => {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}, z.string().min(1, "is required"));

const ruleId = z.preprocess(
  (value) => {
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    if (trimmed === "") return undefined;
    return /^\d+$/.test(trimmed) ? Number(trimmed) : trimmed;
  },
  z
    .number({ invalid_type_error: "must be a u32 integer" })
    .int("must be a u32 integer")
    .min(0, "must be a u32 integer")
    .max(U32_MAX, "must be a u32 integer"),
);

function isContractAddress(value: string): boolean {
  try {
    return Address.fromString(value).type === "contract";
  } catch {
    return false;
  }
}

function isStellarAddress(value: string): boolean {
  try {
    Address.fromString(value);
    return true;
  } catch {
    return false;
  }
}

function pinnedAddress(expected: string, name: string) {
  return trimOptional
    .transform((value) => value ?? expected)
    .refine(
      (value) => value === expected,
      `${name} must be the pinned testnet address ${expected}`,
    );
}

const networkPassphrase = trimOptional
  .transform((value) => value ?? TESTNET_PASSPHRASE)
  .refine(
    (value) => value === TESTNET_PASSPHRASE,
    `NETWORK_PASSPHRASE must be the testnet passphrase (${TESTNET_PASSPHRASE})`,
  );

const stellarNetwork = trimOptional
  .transform((value) => value ?? "testnet")
  .refine((value) => value === "testnet", "STELLAR_NETWORK must be testnet");

const tickEnabled = trimOptional
  .transform((value) => value ?? "0")
  .refine(
    (value) => value === "0" || value === "1",
    "SMART_ACCOUNT_TICK_ENABLED must be 0 or 1",
  )
  .transform((value) => value === "1");

const policyAddress = trimOptional.refine(
  (value) => value === undefined || isContractAddress(value),
  "must be a contract address (C...)",
);

const schema = z
  .object({
    STELLAR_NETWORK: stellarNetwork,
    NETWORK_PASSPHRASE: networkPassphrase,
    SMART_ACCOUNT_TICK_ENABLED: tickEnabled,
    SMART_ACCOUNT_POLICY: policyAddress,
    SMART_ACCOUNT_ADDRESS: requiredString.refine(
      isContractAddress,
      "must be a contract address (C...)",
    ),
    SMART_ACCOUNT_SWAP_RULE_ID: ruleId,
    SMART_ACCOUNT_XLM_FEE_RULE_ID: ruleId,
    SMART_ACCOUNT_USDC_FEE_RULE_ID: ruleId,
    SMART_ACCOUNT_ROUTER: pinnedAddress(TESTNET_ROUTER, "SMART_ACCOUNT_ROUTER"),
    SMART_ACCOUNT_XLM_TOKEN: pinnedAddress(TESTNET_XLM_SAC, "SMART_ACCOUNT_XLM_TOKEN"),
    SMART_ACCOUNT_USDC_TOKEN: pinnedAddress(TESTNET_USDC_SAC, "SMART_ACCOUNT_USDC_TOKEN"),
    SMART_ACCOUNT_FEE_RECIPIENT: requiredString.refine(
      isStellarAddress,
      "must be a valid Stellar address",
    ),
  })
  .superRefine((value, ctx) => {
    if (value.SMART_ACCOUNT_TICK_ENABLED && !value.SMART_ACCOUNT_POLICY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["SMART_ACCOUNT_POLICY"],
        message: "is required when SMART_ACCOUNT_TICK_ENABLED=1",
      });
    }
    if (value.SMART_ACCOUNT_FEE_RECIPIENT === value.SMART_ACCOUNT_ADDRESS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["SMART_ACCOUNT_FEE_RECIPIENT"],
        message: "must not be the smart account",
      });
    }
    const ruleIds = [
      value.SMART_ACCOUNT_SWAP_RULE_ID,
      value.SMART_ACCOUNT_XLM_FEE_RULE_ID,
      value.SMART_ACCOUNT_USDC_FEE_RULE_ID,
    ];
    if (new Set(ruleIds).size !== ruleIds.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["SMART_ACCOUNT_SWAP_RULE_ID"],
        message: "swap and fee rule IDs must be distinct",
      });
    }
  });

export interface SmartAccountEnv {
  networkPassphrase: string;
  /** Explicit testnet-only switch for the keeper tick-loop pass. Default: false. */
  tickEnabled: boolean;
  /** DCA policy contract address. Required when tickEnabled is true. */
  policy: string | null;
  smartAccount: string;
  swapRuleId: number;
  feeRuleIds: {
    xlm: number;
    usdc: number;
  };
  router: string;
  tokens: {
    xlm: string;
    usdc: string;
  };
  feeRecipient: string;
}

export function loadSmartAccountEnv(
  source: NodeJS.ProcessEnv = process.env,
): SmartAccountEnv {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid smart-account env: ${detail}`);
  }
  const value = parsed.data;
  return {
    networkPassphrase: value.NETWORK_PASSPHRASE,
    tickEnabled: value.SMART_ACCOUNT_TICK_ENABLED,
    policy: value.SMART_ACCOUNT_POLICY ?? null,
    smartAccount: value.SMART_ACCOUNT_ADDRESS,
    swapRuleId: value.SMART_ACCOUNT_SWAP_RULE_ID,
    feeRuleIds: {
      xlm: value.SMART_ACCOUNT_XLM_FEE_RULE_ID,
      usdc: value.SMART_ACCOUNT_USDC_FEE_RULE_ID,
    },
    router: value.SMART_ACCOUNT_ROUTER,
    tokens: {
      xlm: value.SMART_ACCOUNT_XLM_TOKEN,
      usdc: value.SMART_ACCOUNT_USDC_TOKEN,
    },
    feeRecipient: value.SMART_ACCOUNT_FEE_RECIPIENT,
  };
}

export interface SmartAccountTickConfig {
  config: SmartAccountEnv;
  policy: string;
}

/**
 * Return the tick-loop smart-account config only when the explicit
 * `SMART_ACCOUNT_TICK_ENABLED=1` flag is set. Otherwise return null.
 */
export function loadSmartAccountTickConfig(
  source: NodeJS.ProcessEnv = process.env,
): SmartAccountTickConfig | null {
  const flag = trimOptional
    .transform((value) => value ?? "0")
    .refine(
      (value) => value === "0" || value === "1",
      "SMART_ACCOUNT_TICK_ENABLED must be 0 or 1",
    )
    .safeParse(source.SMART_ACCOUNT_TICK_ENABLED);
  if (!flag.success) {
    throw new Error("Invalid smart-account env: SMART_ACCOUNT_TICK_ENABLED must be 0 or 1");
  }
  if (flag.data === "0") return null;
  const config = loadSmartAccountEnv(source);
  if (!config.tickEnabled || !config.policy) {
    throw new Error(
      "Invalid smart-account env: SMART_ACCOUNT_POLICY is required when SMART_ACCOUNT_TICK_ENABLED=1",
    );
  }
  return { config, policy: config.policy };
}
