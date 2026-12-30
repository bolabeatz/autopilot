import { describe, expect, it } from "vitest";
import { contractErrorFromDiagnostics, describeFailure, vaultErrorName } from "../contracts.js";

// Real diagnostic event and result XDR from failed testnet tx 49082d… (2026-12-30):
// the vault returned contract error code 4 (OrderNotActive) after another keeper
// filled the same order first.
const ORDER_NOT_ACTIVE_DIAG =
  "AAAAAAAAAAAAAAAByRQ8XS/z+TPqX9eVBn01i/HgwopzFUdhqlBHeRhVecEAAAACAAAAAAAAAAIAAAAPAAAABWVycm9yAAAAAAAAAgAAAAAAAAAEAAAADgAAADZlc2NhbGF0aW5nIE9rKFNjRXJyb3JUeXBlOjpDb250cmFjdCkgZnJhbWUtZXhpdCB0byBFcnIAAA==";
const TRAPPED_RESULT_XDR = "AAAAAAAAxgL/////AAAAAQAAAAAAAAAY/////gAAAAA=";

describe("transaction failure reasons", () => {
  it("maps vault error codes to contract error names", () => {
    expect(vaultErrorName(4)).toBe("OrderNotActive");
    expect(vaultErrorName(9)).toBe("SlippageTooHigh");
    expect(vaultErrorName(20)).toBe("InvalidKeeperFee");
    expect(vaultErrorName(99)).toBeNull();
  });

  it("reads the contract error from Soroban diagnostic events", () => {
    const info = contractErrorFromDiagnostics([ORDER_NOT_ACTIVE_DIAG]);
    expect(info).toEqual({
      code: 4,
      name: "OrderNotActive",
      message: "contract error OrderNotActive (vault error 4)",
    });
    expect(describeFailure(TRAPPED_RESULT_XDR, [ORDER_NOT_ACTIVE_DIAG])).toBe(
      "contract error OrderNotActive (vault error 4)",
    );
  });

  it("names a trapped host function when no contract error code exists", () => {
    expect(describeFailure(TRAPPED_RESULT_XDR, [])).toContain("host function trapped");
  });

  it("falls back to a generic failure only when no details exist", () => {
    expect(describeFailure(undefined, undefined)).toBe("transaction failed");
  });
});
