import { Address } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import type { SmartAccountTickRow, Store } from "@autopilot/keeper/db";
import { TESTNET_PASSPHRASE } from "@autopilot/sdk";
import {
  formatSmartAccountAmount,
  loadSmartAccountTicks,
  parseSmartAccountTicksQuery,
} from "../smart-account-ticks";

const POLICY = Address.contract(Buffer.alloc(32, 9)).toString();
const SMART_ACCOUNT = "CBJS6WRKGVWAZIQFGF7VOIWLQMBMSNYSXZQKFQ7YGHDHQUR5SP2GFGPE";

function row(overrides: Partial<SmartAccountTickRow> = {}): SmartAccountTickRow {
  return {
    policy: POLICY,
    smart_account: SMART_ACCOUNT,
    at: 1000,
    action: "done",
    reason: null,
    swap_hash: "SWAP1",
    fee_hash: "FEE1",
    min_out: "99000000",
    fee_amount: "247500",
    ...overrides,
  };
}

describe("smart-account operator view helpers", () => {
  it("parses policy and limit from the query or SMART_ACCOUNT_POLICY on testnet", () => {
    expect(parseSmartAccountTicksQuery({ policy: POLICY }, {})).toEqual({
      policy: POLICY,
      limit: 20,
    });
    expect(
      parseSmartAccountTicksQuery({ policy: "", limit: "5" }, { SMART_ACCOUNT_POLICY: POLICY }),
    ).toEqual({
      policy: POLICY,
      limit: 5,
    });
    expect(
      parseSmartAccountTicksQuery(
        { policy: POLICY, limit: "10" },
        {
          STELLAR_NETWORK: "testnet",
          NETWORK_PASSPHRASE: TESTNET_PASSPHRASE,
          SMART_ACCOUNT_POLICY: "",
        },
      ),
    ).toEqual({ policy: POLICY, limit: 10 });
    expect(parseSmartAccountTicksQuery({ policy: POLICY }, { STELLAR_NETWORK: "", NETWORK_PASSPHRASE: "" })).toEqual({
      policy: POLICY,
      limit: 20,
    });
  });

  it("returns no policy when none is set and rejects bad input or non-testnet env", () => {
    expect(parseSmartAccountTicksQuery({}, {})).toEqual({ policy: null, limit: 20 });
    expect(() => parseSmartAccountTicksQuery({ policy: "not-a-contract" }, {})).toThrow(
      /contract address/,
    );
    expect(() => parseSmartAccountTicksQuery({ policy: POLICY, limit: "0" }, {})).toThrow(
      /limit must be an integer/,
    );
    expect(() =>
      parseSmartAccountTicksQuery({ policy: POLICY }, { STELLAR_NETWORK: "public" }),
    ).toThrow(/testnet-only/);
    expect(() =>
      parseSmartAccountTicksQuery(
        { policy: POLICY },
        { NETWORK_PASSPHRASE: "Public Global Stellar Network ; September 2015" },
      ),
    ).toThrow(/testnet-only/);
  });

  it("loads recent rows and formats stored amounts without changing them", async () => {
    const calls: { policy?: string; limit?: number } = {};
    const rows = [
      row(),
      row({ at: 990, action: "waiting", reason: "stale_oracle", swap_hash: null, fee_hash: null, min_out: null, fee_amount: null }),
    ];
    const db = {
      getSmartAccountTicks: async (policy: string, limit?: number) => {
        calls.policy = policy;
        calls.limit = limit;
        return rows;
      },
    } as unknown as Pick<Store, "getSmartAccountTicks">;

    expect(await loadSmartAccountTicks(db, POLICY, 5)).toEqual(rows);
    expect(calls).toEqual({ policy: POLICY, limit: 5 });
    expect(formatSmartAccountAmount("99000000")).toBe("9.9");
    expect(formatSmartAccountAmount("247500")).toBe("0.02475");
    expect(formatSmartAccountAmount("0")).toBe("0");
    expect(formatSmartAccountAmount(null)).toBe("—");
  });
});
