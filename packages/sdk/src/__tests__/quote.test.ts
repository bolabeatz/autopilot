import { describe, expect, it } from "vitest";
import { getAquariusQuote } from "../quote.js";

function fakeFetch(body: unknown, status = 200): { fetchImpl: typeof fetch; calls: unknown[] } {
  const calls: unknown[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const TOKEN_IN = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const TOKEN_OUT = "CCN2YY3NHDWMYYEKSAL24XJBI5SRZ5E56YXEJUFRK5QOLIQK6SB3U7YZ";

describe("getAquariusQuote", () => {
  it("posts the find-path body and parses the measured fields", async () => {
    const { fetchImpl, calls } = fakeFetch({
      success: true,
      swap_chain_xdr: "AAAA",
      pools: ["CAOY4YLS"],
      tokens: ["native", "TUSDC:GBAK"],
      tokens_addresses: [TOKEN_IN, TOKEN_OUT],
      amount: 4984503,
      amount_with_fee: 4984503,
    });

    const quote = await getAquariusQuote(TOKEN_IN, TOKEN_OUT, 50_000_000n, {
      apiUrl: "https://aqua.test/api/v2/",
      fetchImpl,
    });

    expect(calls).toHaveLength(1);
    const call = calls[0] as { url: string; init: RequestInit };
    expect(call.url).toBe("https://aqua.test/api/v2/find-path/");
    expect(call.init.method).toBe("POST");
    expect(JSON.parse(String(call.init.body))).toEqual({
      token_in_address: TOKEN_IN,
      token_out_address: TOKEN_OUT,
      amount: "50000000",
    });

    expect(quote.success).toBe(true);
    expect(quote.swapChainXdr).toBe("AAAA");
    expect(quote.amount).toBe(4_984_503n);
    expect(quote.amountWithFee).toBe(4_984_503n);
    expect(quote.pools).toEqual(["CAOY4YLS"]);
    expect(quote.tokensAddresses).toEqual([TOKEN_IN, TOKEN_OUT]);
  });

  it("returns success false for no route", async () => {
    const { fetchImpl } = fakeFetch({ success: false });
    const quote = await getAquariusQuote(TOKEN_IN, TOKEN_OUT, 1n, { fetchImpl });
    expect(quote.success).toBe(false);
    expect(quote.swapChainXdr).toBeNull();
    expect(quote.amountWithFee).toBe(0n);
  });

  it("throws when success is true but swap_chain_xdr is missing", async () => {
    const { fetchImpl } = fakeFetch({ success: true, amount: 1, amount_with_fee: 1 });
    await expect(getAquariusQuote(TOKEN_IN, TOKEN_OUT, 1n, { fetchImpl })).rejects.toThrow(
      /swap_chain_xdr/,
    );
  });

  it("throws when amount fields are missing", async () => {
    const { fetchImpl } = fakeFetch({ success: true, swap_chain_xdr: "AAAA" });
    await expect(getAquariusQuote(TOKEN_IN, TOKEN_OUT, 1n, { fetchImpl })).rejects.toThrow(
      /amount/,
    );
  });

  it("throws on a non-OK HTTP response", async () => {
    const { fetchImpl } = fakeFetch({}, 503);
    await expect(getAquariusQuote(TOKEN_IN, TOKEN_OUT, 1n, { fetchImpl })).rejects.toThrow(/503/);
  });

  it("parses string amounts", async () => {
    const { fetchImpl } = fakeFetch({
      success: true,
      swap_chain_xdr: "AAAA",
      amount: "1000",
      amount_with_fee: "999",
    });
    const quote = await getAquariusQuote(TOKEN_IN, TOKEN_OUT, 1n, { fetchImpl });
    expect(quote.amount).toBe(1000n);
    expect(quote.amountWithFee).toBe(999n);
  });
});
