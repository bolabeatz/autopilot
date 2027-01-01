import type { AquariusQuote, OraclePrice, VaultConfig } from "@autopilot/sdk";
import type { Db, VaultRow } from "./db.js";
import {
  checkTx,
  fetchOracle,
  fetchQuote,
  submitExecute,
  readVaultSnapshot,
  type ChainCtx,
} from "./chain.js";
import { refreshVault } from "./sync.js";
import { earliestOrderAt, syncVaultHistory } from "./history.js";
import { decideOrder, isPendingBlocking, shouldRecordWaiting } from "./decide.js";
import {
  runSmartAccountTick,
  type SmartAccountTickOptions,
  type SmartAccountTickSummary,
} from "./smart-account-tick.js";

export interface TickOptions {
  maxOrders?: number;
  maxOrderXlm?: number;
  dryRun?: boolean;
  now?: () => number;
  log?: (line: string) => void;
  /** Testnet-only smart-account pass. Off unless provided by the explicit env flag. */
  smartAccount?: SmartAccountTickOptions;
}

export interface TickSummary {
  checked: number;
  executed: number;
  waiting: number;
  failed: number;
  pending: number;
  notDue: number;
  triggerWaiting: number;
  smartAccount?: SmartAccountTickSummary;
}

function shortError(err: unknown, max = 160): string {
  const text = err instanceof Error ? err.message : String(err);
  return text.replace(/\s+/g, " ").slice(0, max);
}

export async function tick(db: Db, chain: ChainCtx, opts: TickOptions = {}): Promise<TickSummary> {
  const nowFn = opts.now ?? (() => Math.floor(Date.now() / 1000));
  const log = opts.log ?? (() => {});
  const summary: TickSummary = {
    checked: 0,
    executed: 0,
    waiting: 0,
    failed: 0,
    pending: 0,
    notDue: 0,
    triggerWaiting: 0,
  };

  // 1. Refresh tracked vaults from chain (best effort).
  for (const vault of await db.getVaults()) {
    try {
      await refreshVault(db, chain, vault);
    } catch (err) {
      log(`sync failed for vault ${vault.contract_id}: ${shortError(err)}`);
    }
    try {
      const firstOrderAt = earliestOrderAt(await db.getOrdersByVault(vault.id));
      const added = await syncVaultHistory(db, chain, vault, { firstOrderAt });
      if (added > 0) log(`history: added ${added} filled attempt(s) from chain events`);
    } catch (err) {
      log(`history sync failed for vault ${vault.contract_id}: ${shortError(err)}`);
    }
  }

  // 2. Pick candidates: active orders, oldest due first, cap 10 per tick.
  const candidates = (await db.getActiveOrders()).slice(0, opts.maxOrders ?? 10);
  const configs = new Map<string, VaultConfig>();
  const prices = new Map<string, OraclePrice | null>();

  for (const candidate of candidates) {
    summary.checked += 1;
    const now = nowFn();
    const { order, vaultDbId, vaultContractId } = candidate;

    try {
      let config = configs.get(vaultContractId);
      if (!config) {
        const vaultRow = (await db.getVaults()).find((v) => v.contract_id === vaultContractId);
        if (!vaultRow) continue;
        config = (await readVaultSnapshot(chain, vaultContractId)).config;
        configs.set(vaultContractId, config);
      }
      const xlmToken = config.xlm;

      // 3. One tx in flight per order: never resend while a pending hash is young.
      const pending = await db.getLastPendingAttempt(vaultDbId, order.id);
      if (pending && pending.tx_hash) {
        if (isPendingBlocking(pending.at, now)) {
          log(`order ${order.id}: pending ${pending.tx_hash} is recent; waiting`);
          continue;
        }
        const state = await checkTx(chain, pending.tx_hash);
        if (state === "SUCCESS") {
          await db.insertAttempt({
            vaultId: vaultDbId,
            onchainId: order.id,
            at: now,
            result: "ok",
            txHash: pending.tx_hash,
          });
          summary.executed += 1;
          await refreshVault(db, chain, {
            id: vaultDbId,
            contract_id: vaultContractId,
          } as VaultRow);
          continue;
        }
        if (state === "FAILED") {
          await db.insertAttempt({
            vaultId: vaultDbId,
            onchainId: order.id,
            at: now,
            result: "failed",
            reason: "tx_failed",
            txHash: pending.tx_hash,
          });
          summary.failed += 1;
          continue;
        }
        // Still not found after 60 s: record pending_timeout and do not resend this tick.
        const last = await db.getLastAttempt(vaultDbId, order.id);
        if (shouldRecordWaiting(last, "pending_timeout", now)) {
          await db.insertAttempt({
            vaultId: vaultDbId,
            onchainId: order.id,
            at: now,
            result: "waiting",
            reason: "pending_timeout",
            txHash: pending.tx_hash,
          });
        }
        summary.waiting += 1;
        continue;
      }

      // 4. Oracle price for this vault's feed.
      let price: OraclePrice | null;
      if (prices.has(config.oracle)) {
        price = prices.get(config.oracle) ?? null;
      } else {
        try {
          price = await fetchOracle(chain, config.oracle);
        } catch (err) {
          price = null;
          log(`oracle read failed: ${shortError(err)}`);
        }
        prices.set(config.oracle, price);
      }

      // 5. Balances for the vault (from the chain, cached in kv during refresh).
      let tokenInBalance: bigint | undefined;
      try {
        const snapshot = await readVaultSnapshot(chain, vaultContractId);
        tokenInBalance = order.tokenIn === xlmToken ? snapshot.balances.xlm : snapshot.balances.quote;
      } catch (err) {
        log(`balance read failed: ${shortError(err)}`);
      }

      const recordWaiting = async (
        reason: string,
        detail?: string,
        extra: { minOut?: bigint; txHash?: string } = {},
      ) => {
        const last = await db.getLastAttempt(vaultDbId, order.id);
        if (shouldRecordWaiting(last, reason, now)) {
          await db.insertAttempt({
            vaultId: vaultDbId,
            onchainId: order.id,
            at: now,
            result: "waiting",
            reason,
            amountIn: order.amountIn,
            minOut: extra.minOut ?? null,
            oraclePrice: price?.price7 ?? null,
            txHash: extra.txHash ?? null,
          });
          log(`order ${order.id}: waiting: ${reason}${detail ? ` (${detail})` : ""}`);
        }
      };

      // 6. Pre-checks without a quote (timing, trigger, oracle, balance, size).
      const pre = decideOrder({
        order,
        now,
        price,
        maxOracleAgeSecs: config.maxOracleAgeSecs,
        quote: null,
        tokenInBalance,
        maxOrderXlm: opts.maxOrderXlm,
        keeperFeeBps: config.keeperFeeBps,
        xlmToken,
      });
      if (pre.action === "not_due") {
        summary.notDue += 1;
        continue;
      }
      if (pre.action === "wait_trigger") {
        summary.triggerWaiting += 1;
        continue;
      }
      if (pre.action === "skip" && pre.reason !== "no_route") {
        await recordWaiting(pre.reason, pre.detail);
        summary.waiting += 1;
        continue;
      }
      if (pre.action !== "skip") {
        // Should not happen with quote: null, but keep fail-closed.
        await recordWaiting("rpc_error", "unexpected pre-decision");
        summary.waiting += 1;
        continue;
      }

      // 7. Fresh Aquarius quote (never reused across ticks).
      let quote: AquariusQuote;
      try {
        quote = await fetchQuote(chain, order.tokenIn, order.tokenOut, order.amountIn);
      } catch (err) {
        await recordWaiting("rpc_error", shortError(err));
        summary.waiting += 1;
        continue;
      }

      const decision = decideOrder({
        order,
        now,
        price,
        maxOracleAgeSecs: config.maxOracleAgeSecs,
        quote,
        tokenInBalance,
        maxOrderXlm: opts.maxOrderXlm,
        keeperFeeBps: config.keeperFeeBps,
        xlmToken,
      });
      if (decision.action !== "execute") {
        if (decision.action === "skip") {
          await recordWaiting(decision.reason, decision.detail);
          summary.waiting += 1;
        }
        continue;
      }

      if (opts.dryRun) {
        await recordWaiting("dry_run", `would execute with min_out ${decision.minOut}`, {
          minOut: decision.minOut,
        });
        summary.waiting += 1;
        continue;
      }

      // 8. Simulate, sign, send, poll.
      let result;
      try {
        result = await submitExecute(
          chain,
          vaultContractId,
          chain.keeper.publicKey(),
          order.id,
          decision.minOut,
          decision.swapChainXdr,
        );
      } catch (err) {
        const detail = shortError(err);
        const reason = /simulation|HostError|prepare|restore/i.test(detail)
          ? "simulation_failed"
          : "send_failed";
        await recordWaiting(reason, detail, { minOut: decision.minOut });
        summary.waiting += 1;
        continue;
      }

      if (result.status === "SUCCESS") {
        await db.insertAttempt({
          vaultId: vaultDbId,
          onchainId: order.id,
          at: now,
          result: "ok",
          txHash: result.hash,
          amountIn: order.amountIn,
          amountOut: decision.minOut,
          minOut: decision.minOut,
          oraclePrice: price?.price7 ?? null,
        });
        summary.executed += 1;
        log(`order ${order.id}: executed in ${result.hash}`);
        await refreshVault(db, chain, {
          id: vaultDbId,
          contract_id: vaultContractId,
        } as VaultRow);
      } else if (result.status === "FAILED") {
        await db.insertAttempt({
          vaultId: vaultDbId,
          onchainId: order.id,
          at: now,
          result: "failed",
          reason: shortError(result.error ?? "tx_failed"),
          txHash: result.hash,
          amountIn: order.amountIn,
          minOut: decision.minOut,
          oraclePrice: price?.price7 ?? null,
        });
        summary.failed += 1;
        log(`order ${order.id}: failed in ${result.hash}`);
      } else {
        await db.insertAttempt({
          vaultId: vaultDbId,
          onchainId: order.id,
          at: now,
          result: "pending",
          txHash: result.hash,
          amountIn: order.amountIn,
          minOut: decision.minOut,
          oraclePrice: price?.price7 ?? null,
        });
        summary.pending += 1;
        log(`order ${order.id}: pending ${result.hash}`);
      }
    } catch (err) {
      log(`order ${order.id}: tick error: ${shortError(err)}`);
      const last = await db.getLastAttempt(vaultDbId, order.id);
      if (shouldRecordWaiting(last, "rpc_error", now)) {
        await db.insertAttempt({
          vaultId: vaultDbId,
          onchainId: order.id,
          at: now,
          result: "waiting",
          reason: "rpc_error",
        });
      }
      summary.waiting += 1;
    }
  }

  // 9. Optional testnet-only smart-account pass (OpenZeppelin policy prototype).
  if (opts.smartAccount) {
    const smartLog = opts.smartAccount.log ?? ((line: string) => log(`smart-account: ${line}`));
    summary.smartAccount = await runSmartAccountTick(chain, {
      ...opts.smartAccount,
      store: opts.smartAccount.store ?? db,
      now: opts.smartAccount.now ?? opts.now,
      log: smartLog,
    });
  }

  return summary;
}
