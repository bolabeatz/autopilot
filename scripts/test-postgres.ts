import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import EmbeddedPostgres from "embedded-postgres";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TEST_FILE = "apps/keeper/src/__tests__/postgres.test.ts";
const DB_NAME = "autopilot_test";

function log(line: string): void {
  console.log(`[test:postgres] ${line}`);
}

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("could not choose a local port"));
        return;
      }
      const port = address.port;
      server.close((err) => (err ? reject(err) : resolvePort(port)));
    });
  });
}

function runVitest(databaseUrl: string): Promise<number> {
  const vitest = resolve(ROOT, "node_modules/vitest/vitest.mjs");
  const child = spawn(process.execPath, [vitest, "run", TEST_FILE], {
    cwd: ROOT,
    env: { ...process.env, TEST_DATABASE_URL: databaseUrl },
    stdio: "inherit",
  });
  const forward = (signal: NodeJS.Signals) => child.kill(signal);
  process.once("SIGINT", forward);
  process.once("SIGTERM", forward);
  return new Promise((resolveCode, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolveCode(code ?? (signal ? 1 : 0)));
  }).finally(() => {
    process.off("SIGINT", forward);
    process.off("SIGTERM", forward);
  });
}

async function main(): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), "autopilot-postgres-test-"));
  const port = await freePort();
  const password = randomBytes(18).toString("base64url");
  const pg = new EmbeddedPostgres({
    databaseDir: dataDir,
    port,
    user: "postgres",
    password,
    persistent: false,
    autoRehydrateSymlinks: true,
    onLog: () => {},
    onError: () => {},
  });
  let started = false;
  try {
    log("starting temporary Postgres 17.12");
    await pg.initialise();
    await pg.start();
    started = true;
    await pg.createDatabase(DB_NAME);
    const databaseUrl = `postgres://postgres:${encodeURIComponent(password)}@127.0.0.1:${port}/${DB_NAME}`;
    log("running shared store integration test");
    const code = await runVitest(databaseUrl);
    if (code !== 0) process.exitCode = code;
  } finally {
    if (started) {
      await pg.stop().catch((err) => {
        process.exitCode = 1;
        log(`failed to stop temporary Postgres: ${err instanceof Error ? err.message : String(err)}`);
      });
    }
    rmSync(dataDir, { recursive: true, force: true });
    log("temporary Postgres stopped and removed");
  }
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[test:postgres] failed: ${message || "unknown error"}`);
  process.exit(1);
});
