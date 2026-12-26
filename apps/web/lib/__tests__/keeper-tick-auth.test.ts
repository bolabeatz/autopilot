import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { backgroundKeeperEnabled, isKeeperTickRequest } from "../server";

const KEYS = ["DEMO_ENDPOINTS", "VERCEL", "NETLIFY", "NETLIFY_DEV", "SITE_ID", "KEEPER_TICK_TOKEN"] as const;
type Key = (typeof KEYS)[number];

const TOKEN = "0123456789abcdef0123456789abcdef0123456789abcdef";
let saved: Partial<Record<Key, string>>;

function setEnv(values: Partial<Record<Key, string>>): void {
  for (const key of KEYS) delete process.env[key];
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) process.env[key] = value;
  }
}

function tickRequest(headers: Record<string, string>): Request {
  return new Request("https://autopilot-stellar.netlify.app/api/keeper/tick", {
    method: "POST",
    headers: { host: "autopilot-stellar.netlify.app", ...headers },
  });
}

beforeEach(() => {
  saved = {};
  for (const key of KEYS) saved[key] = process.env[key];
});

afterEach(() => {
  for (const key of KEYS) {
    const value = saved[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("isKeeperTickRequest", () => {
  it("fails closed when KEEPER_TICK_TOKEN is unset or too short", () => {
    setEnv({});
    expect(isKeeperTickRequest(tickRequest({ "x-keeper-tick-token": TOKEN }))).toBe(false);
    setEnv({ KEEPER_TICK_TOKEN: "short" });
    expect(isKeeperTickRequest(tickRequest({ "x-keeper-tick-token": "short" }))).toBe(false);
  });

  it("accepts the matching token and rejects a wrong or missing one", () => {
    setEnv({ KEEPER_TICK_TOKEN: TOKEN });
    expect(isKeeperTickRequest(tickRequest({ "x-keeper-tick-token": TOKEN }))).toBe(true);
    expect(isKeeperTickRequest(tickRequest({ "x-keeper-tick-token": `${TOKEN}x` }))).toBe(false);
    expect(isKeeperTickRequest(tickRequest({}))).toBe(false);
  });

  it("rejects a browser call from another origin", () => {
    setEnv({ KEEPER_TICK_TOKEN: TOKEN });
    const req = tickRequest({ "x-keeper-tick-token": TOKEN, origin: "https://evil.example" });
    expect(isKeeperTickRequest(req)).toBe(false);
  });
});

describe("backgroundKeeperEnabled", () => {
  it("is on when the public host has a keeper token and the demo endpoints are off", () => {
    setEnv({ SITE_ID: "site", KEEPER_TICK_TOKEN: TOKEN });
    expect(backgroundKeeperEnabled()).toBe(true);
  });

  it("is off without a keeper token, on a local run, or with demo endpoints on", () => {
    setEnv({ SITE_ID: "site" });
    expect(backgroundKeeperEnabled()).toBe(false);
    setEnv({});
    expect(backgroundKeeperEnabled()).toBe(false);
    setEnv({ KEEPER_TICK_TOKEN: TOKEN });
    expect(backgroundKeeperEnabled()).toBe(false);
    setEnv({ SITE_ID: "site", KEEPER_TICK_TOKEN: TOKEN, DEMO_ENDPOINTS: "1" });
    expect(backgroundKeeperEnabled()).toBe(false);
  });
});
