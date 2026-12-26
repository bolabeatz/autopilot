import { describe, expect, it } from "vitest";
import { factoryVaultId, TESTNET_PASSPHRASE } from "../index.js";

// Current factory on testnet (see deployments/testnet.json). Salts 0..2 are the three vaults it deployed.
const FACTORY = "CBGZQSAP5OVSBDLPUOHVD3SDBPXTCDCYMEYNC6YTZI5KHPSXYVR335UQ";

describe("factoryVaultId", () => {
  it("matches the vaults the current factory deployed on testnet", () => {
    expect(factoryVaultId(FACTORY, 0, TESTNET_PASSPHRASE)).toBe(
      "CA4KY4OFU6WRJXM37NJJAIRDJVATVFKK5NNDBTFW32FGCNSYMNUCEINK",
    );
    expect(factoryVaultId(FACTORY, 1, TESTNET_PASSPHRASE)).toBe(
      "CA3OY6Y22XJBXLND35437O2LT5EZVLUDGP6XFZHGIMRH2J4Z4YFW5MHT",
    );
    expect(factoryVaultId(FACTORY, 2, TESTNET_PASSPHRASE)).toBe(
      "CBEPERGQ4PUIPGLZWGKE7EMWCE4PF5YBMH6J4SQSDTGQYKOT2FV6UYME",
    );
  });

  it("changes with the salt and accepts bigint input", () => {
    const a = factoryVaultId(FACTORY, 3);
    const b = factoryVaultId(FACTORY, 4);
    expect(a).not.toBe(b);
    expect(factoryVaultId(FACTORY, 3n)).toBe(a);
    expect(a).toMatch(/^C[A-Z2-7]{55}$/);
  });

  it("rejects a bad factory address or out-of-range salt", () => {
    expect(() => factoryVaultId("GCNG6FRBXZCP6MXAYCJ6BOWHCXPSYCHVRDXEY43LHSANGBV4ZBPXUFBL", 0)).toThrow();
    expect(() => factoryVaultId(FACTORY, -1)).toThrow();
    expect(() => factoryVaultId(FACTORY, 1n << 64n)).toThrow();
  });
});
