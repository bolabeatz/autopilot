import { describe, expect, it } from "vitest";
import {
  TESTNET_PASSPHRASE,
  TESTNET_ROUTER,
  TESTNET_USDC_SAC,
  TESTNET_XLM_SAC,
} from "@autopilot/sdk";
import { loadSmartAccountEnv, loadSmartAccountTickConfig } from "../smart-account-env.js";

const SMART_ACCOUNT = "CBJS6WRKGVWAZIQFGF7VOIWLQMBMSNYSXZQKFQ7YGHDHQUR5SP2GFGPE";
const FEE_RECIPIENT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

const VALID_ENV = {
  SMART_ACCOUNT_ADDRESS: SMART_ACCOUNT,
  SMART_ACCOUNT_SWAP_RULE_ID: "0",
  SMART_ACCOUNT_XLM_FEE_RULE_ID: "1",
  SMART_ACCOUNT_USDC_FEE_RULE_ID: "2",
  SMART_ACCOUNT_FEE_RECIPIENT: FEE_RECIPIENT,
};

describe("smart-account env", () => {
  it("loads the testnet policy config and uses the pinned router and token defaults", () => {
    const env = loadSmartAccountEnv(VALID_ENV);
    expect(env).toEqual({
      networkPassphrase: TESTNET_PASSPHRASE,
      tickEnabled: false,
      policy: null,
      smartAccount: SMART_ACCOUNT,
      swapRuleId: 0,
      feeRuleIds: { xlm: 1, usdc: 2 },
      router: TESTNET_ROUTER,
      tokens: { xlm: TESTNET_XLM_SAC, usdc: TESTNET_USDC_SAC },
      feeRecipient: FEE_RECIPIENT,
    });
  });

  it("accepts explicit pinned router and token values", () => {
    const env = loadSmartAccountEnv({
      ...VALID_ENV,
      STELLAR_NETWORK: "testnet",
      NETWORK_PASSPHRASE: TESTNET_PASSPHRASE,
      SMART_ACCOUNT_SWAP_RULE_ID: " 10 ",
      SMART_ACCOUNT_XLM_FEE_RULE_ID: "11",
      SMART_ACCOUNT_USDC_FEE_RULE_ID: "12",
      SMART_ACCOUNT_ROUTER: TESTNET_ROUTER,
      SMART_ACCOUNT_XLM_TOKEN: TESTNET_XLM_SAC,
      SMART_ACCOUNT_USDC_TOKEN: TESTNET_USDC_SAC,
    });
    expect(env.swapRuleId).toBe(10);
    expect(env.feeRuleIds).toEqual({ xlm: 11, usdc: 12 });
  });

  it("rejects missing, malformed, duplicate and conflicting fields", () => {
    expect(() => loadSmartAccountEnv({ ...VALID_ENV, SMART_ACCOUNT_ADDRESS: "" })).toThrow(
      /SMART_ACCOUNT_ADDRESS/,
    );
    expect(() =>
      loadSmartAccountEnv({ ...VALID_ENV, SMART_ACCOUNT_SWAP_RULE_ID: "-1" }),
    ).toThrow(/SMART_ACCOUNT_SWAP_RULE_ID/);
    expect(() =>
      loadSmartAccountEnv({ ...VALID_ENV, SMART_ACCOUNT_USDC_FEE_RULE_ID: "0" }),
    ).toThrow(/rule IDs must be distinct/);
    expect(() =>
      loadSmartAccountEnv({
        ...VALID_ENV,
        SMART_ACCOUNT_FEE_RECIPIENT: SMART_ACCOUNT,
      }),
    ).toThrow(/must not be the smart account/);
    expect(() =>
      loadSmartAccountEnv({ ...VALID_ENV, SMART_ACCOUNT_FEE_RECIPIENT: "not-an-address" }),
    ).toThrow(/SMART_ACCOUNT_FEE_RECIPIENT/);
  });

  it("keeps the tick pass off by default and requires a policy address when enabled", () => {
    expect(loadSmartAccountTickConfig(VALID_ENV)).toBeNull();
    expect(loadSmartAccountTickConfig({ ...VALID_ENV, SMART_ACCOUNT_TICK_ENABLED: "0" })).toBeNull();

    const enabledEnv = {
      ...VALID_ENV,
      SMART_ACCOUNT_TICK_ENABLED: "1",
      SMART_ACCOUNT_POLICY: TESTNET_ROUTER,
    };
    const enabled = loadSmartAccountEnv(enabledEnv);
    expect(enabled.tickEnabled).toBe(true);
    expect(enabled.policy).toBe(TESTNET_ROUTER);
    const tickConfig = loadSmartAccountTickConfig(enabledEnv);
    expect(tickConfig?.policy).toBe(TESTNET_ROUTER);
    expect(tickConfig?.config.tickEnabled).toBe(true);

    expect(() =>
      loadSmartAccountEnv({ ...VALID_ENV, SMART_ACCOUNT_TICK_ENABLED: "1" }),
    ).toThrow(/SMART_ACCOUNT_POLICY/);
    expect(() =>
      loadSmartAccountTickConfig({ ...VALID_ENV, SMART_ACCOUNT_TICK_ENABLED: "1" }),
    ).toThrow(/SMART_ACCOUNT_POLICY/);
    expect(() =>
      loadSmartAccountTickConfig({ ...VALID_ENV, SMART_ACCOUNT_TICK_ENABLED: "yes" }),
    ).toThrow(/SMART_ACCOUNT_TICK_ENABLED/);
    expect(() =>
      loadSmartAccountEnv({
        ...VALID_ENV,
        SMART_ACCOUNT_TICK_ENABLED: "1",
        SMART_ACCOUNT_POLICY: "not-an-address",
      }),
    ).toThrow(/SMART_ACCOUNT_POLICY/);
  });

  it("rejects a non-testnet network and unpinned router or token addresses", () => {
    expect(() =>
      loadSmartAccountEnv({
        ...VALID_ENV,
        NETWORK_PASSPHRASE: "Public Global Stellar Network ; September 2015",
      }),
    ).toThrow(/NETWORK_PASSPHRASE/);
    expect(() => loadSmartAccountEnv({ ...VALID_ENV, STELLAR_NETWORK: "public" })).toThrow(
      /STELLAR_NETWORK/,
    );
    expect(() =>
      loadSmartAccountEnv({ ...VALID_ENV, SMART_ACCOUNT_ROUTER: TESTNET_USDC_SAC }),
    ).toThrow(/SMART_ACCOUNT_ROUTER/);
    expect(() =>
      loadSmartAccountEnv({ ...VALID_ENV, SMART_ACCOUNT_XLM_TOKEN: TESTNET_USDC_SAC }),
    ).toThrow(/SMART_ACCOUNT_XLM_TOKEN/);
  });
});
