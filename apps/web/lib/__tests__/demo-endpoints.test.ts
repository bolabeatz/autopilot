import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { demoEndpointsEnabled } from "../server";

const KEYS = ["DEMO_ENDPOINTS", "VERCEL", "NETLIFY", "NETLIFY_DEV", "SITE_ID"] as const;
type Key = (typeof KEYS)[number];

let saved: Partial<Record<Key, string>>;

function setEnv(values: Partial<Record<Key, string>>): void {
  for (const key of KEYS) delete process.env[key];
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) process.env[key] = value;
  }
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

describe("demoEndpointsEnabled", () => {
  it("is on for a local run with no host flags", () => {
    setEnv({});
    expect(demoEndpointsEnabled()).toBe(true);
  });

  it("is off on Vercel", () => {
    setEnv({ VERCEL: "1" });
    expect(demoEndpointsEnabled()).toBe(false);
  });

  it("is off on Netlify during build (NETLIFY=true) and at runtime (SITE_ID)", () => {
    setEnv({ NETLIFY: "true" });
    expect(demoEndpointsEnabled()).toBe(false);
    setEnv({ SITE_ID: "1d01c0c0-4554-4747-93b8-34ce3448ab95" });
    expect(demoEndpointsEnabled()).toBe(false);
  });

  it("stays on for local Netlify Dev", () => {
    setEnv({ NETLIFY_DEV: "true", SITE_ID: "1d01c0c0-4554-4747-93b8-34ce3448ab95" });
    expect(demoEndpointsEnabled()).toBe(true);
  });

  it("lets DEMO_ENDPOINTS=1 turn them on and DEMO_ENDPOINTS=0 turn them off anywhere", () => {
    setEnv({ SITE_ID: "site", DEMO_ENDPOINTS: "1" });
    expect(demoEndpointsEnabled()).toBe(true);
    setEnv({ DEMO_ENDPOINTS: "0" });
    expect(demoEndpointsEnabled()).toBe(false);
    setEnv({ VERCEL: "1", DEMO_ENDPOINTS: "1" });
    expect(demoEndpointsEnabled()).toBe(true);
  });
});
