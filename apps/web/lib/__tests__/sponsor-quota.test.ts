import { describe, expect, it } from "vitest";
import {
  checkSponsorQuota,
  recordSponsorUse,
  SPONSOR_MAX_PER_ADDRESS_PER_HOUR,
  SPONSOR_MAX_PER_DAY,
  type SponsorQuotaState,
} from "../fee-bump";

function freshState(): SponsorQuotaState {
  return { perAddress: new Map(), day: [] };
}

describe("checkSponsorQuota", () => {
  it("allows a first fee bump", () => {
    const state = freshState();
    expect(checkSponsorQuota(state, "GAAA", 1_000_000).ok).toBe(true);
  });

  it("blocks an address after the hourly limit and recovers after an hour", () => {
    const state = freshState();
    const t0 = 10_000_000;
    for (let i = 0; i < SPONSOR_MAX_PER_ADDRESS_PER_HOUR; i += 1) {
      expect(checkSponsorQuota(state, "GAAA", t0 + i).ok).toBe(true);
      recordSponsorUse(state, "GAAA", t0 + i);
    }
    const blocked = checkSponsorQuota(state, "GAAA", t0 + 5000);
    expect(blocked.ok).toBe(false);
    // Another address is not blocked by this address's usage.
    expect(checkSponsorQuota(state, "GBBB", t0 + 5000).ok).toBe(true);
    // One hour later the old bumps expire.
    expect(checkSponsorQuota(state, "GAAA", t0 + 3_600_001).ok).toBe(true);
  });

  it("blocks everyone after the daily limit", () => {
    const state = freshState();
    const t0 = 50_000_000;
    for (let i = 0; i < SPONSOR_MAX_PER_DAY; i += 1) {
      recordSponsorUse(state, `G${i}`, t0 + i);
    }
    const blocked = checkSponsorQuota(state, "GNEW", t0 + 5000);
    expect(blocked.ok).toBe(false);
  });
});
