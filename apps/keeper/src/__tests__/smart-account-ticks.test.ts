import { Address } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import type { SmartAccountTickRow } from "../db.js";
import {
  formatSmartAccountTicks,
  parseSmartAccountTicksArgs,
} from "../smart-account-ticks.js";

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

describe("smart-account ticks view", () => {
  it("parses policy and limit from env or arguments and rejects bad input", () => {
    expect(parseSmartAccountTicksArgs([], { SMART_ACCOUNT_POLICY: POLICY })).toEqual({
      policy: POLICY,
      limit: 20,
    });
    expect(parseSmartAccountTicksArgs(["--policy", POLICY, "--limit=5"], {})).toEqual({
      policy: POLICY,
      limit: 5,
    });
    expect(parseSmartAccountTicksArgs([`--policy=${POLICY}`, "--limit", "7"], {})).toEqual({
      policy: POLICY,
      limit: 7,
    });
    expect(() => parseSmartAccountTicksArgs([], {})).toThrow(/--policy or SMART_ACCOUNT_POLICY/);
    expect(() => parseSmartAccountTicksArgs(["--policy", "not-an-address"], {})).toThrow(
      /contract address/,
    );
    expect(() => parseSmartAccountTicksArgs(["--policy", POLICY, "--limit", "0"], {})).toThrow(
      /--limit/,
    );
    expect(() => parseSmartAccountTicksArgs(["--bogus"], {})).toThrow(/unknown argument/);
  });

  it("formats swap and fee hashes, waiting reasons, and failures", () => {
    const lines = formatSmartAccountTicks(
      POLICY,
      [
        row(),
        row({
          at: 990,
          action: "waiting",
          reason: "stale_oracle",
          swap_hash: null,
          fee_hash: null,
          min_out: null,
          fee_amount: null,
        }),
        row({
          at: 980,
          action: "swap_failed",
          reason: "SlippageTooHigh",
          swap_hash: "SWAP2",
          fee_hash: null,
        }),
      ],
      "sqlite",
    );

    expect(lines[0]).toContain("testnet only, read-only");
    expect(lines[0]).toContain("sqlite");
    expect(lines[1]).toContain(`policy ${POLICY}, 3 row(s) (newest first)`);
    expect(lines[2]).toContain(
      "done reason=- swap=SWAP1 fee=FEE1 min_out=99000000 fee_amount=247500",
    );
    expect(lines[3]).toContain("waiting reason=stale_oracle swap=- fee=-");
    expect(lines[4]).toContain("swap_failed reason=SlippageTooHigh swap=SWAP2 fee=-");
  });
});
