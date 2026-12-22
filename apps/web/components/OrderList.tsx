"use client";

import type { OrderJson } from "@/lib/serialize";
import { formatPrice, formatUnits, QUOTE_CODE, timeText, XLM_CODE } from "@/lib/format";
import { BTN_GHOST_SM, CARD } from "@/lib/ui";

const STATUS_STYLE: Record<string, string> = {
  active: "nb-tag nb-tag-green",
  completed: "nb-tag nb-tag-blue",
  cancelled: "nb-tag nb-tag-cream",
};

function orderTitle(order: OrderJson, xlm: string): string {
  const sellXlm = order.tokenIn === xlm;
  if (order.kind === "dca") return sellXlm ? "Recurring sell (XLM → TUSDC)" : "Recurring buy (TUSDC → XLM)";
  if (sellXlm) return order.triggerDir === "above" ? "Limit sell" : "Stop-loss";
  return "Buy-the-dip";
}

function unitOf(token: string, xlm: string): string {
  return token === xlm ? XLM_CODE : QUOTE_CODE;
}

function orderDetail(order: OrderJson, xlm: string): string {
  const inUnit = unitOf(order.tokenIn, xlm);
  const outUnit = unitOf(order.tokenOut, xlm);
  if (order.kind === "dca") {
    return `${formatUnits(order.amountIn)} ${inUnit} → ${outUnit} per run · ${formatUnits(order.remainingIn)} ${inUnit} left · next run ${timeText(order.nextRunAt)} · max slippage ${(order.maxSlippageBps / 100).toFixed(2)}%`;
  }
  const side = order.triggerDir === "above" ? "at or above" : "at or below";
  const expiry = order.expiresAt === 0 ? "no expiry" : `expires ${timeText(order.expiresAt)}`;
  return `${formatUnits(order.amountIn)} ${inUnit} → ${outUnit} when price is ${side} ${formatPrice(order.triggerPrice)} · ${expiry} · max slippage ${(order.maxSlippageBps / 100).toFixed(2)}%`;
}

export default function OrderList({
  orders,
  xlm,
  canCancel,
  busy,
  onCancel,
}: {
  orders: OrderJson[];
  xlm: string;
  canCancel: boolean;
  busy: boolean;
  onCancel: (orderId: string) => void;
}) {
  return (
    <section className={CARD}>
      <p className="nb-label text-muted">On-chain orders</p>
      <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-2xl font-extrabold tracking-tight">Orders</h2>
        <span className="nb-tag nb-tag-ticket">{orders.length} total</span>
      </div>
      {orders.length === 0 ? (
        <p className="mt-3 text-sm text-muted">No orders yet.</p>
      ) : (
        <ul className="mt-4 space-y-3">
          {orders.map((order) => (
            <li
              key={order.id}
              className="nb-inset flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="mono text-sm font-semibold">#{order.id}</span>
                  <span className="font-bold tracking-tight">{orderTitle(order, xlm)}</span>
                  <span className={STATUS_STYLE[order.status] ?? "nb-tag nb-tag-cream"}>{order.status}</span>
                </div>
                <p className="mono mt-1.5 text-xs leading-relaxed text-muted">{orderDetail(order, xlm)}</p>
              </div>
              {canCancel && order.status === "active" ? (
                <button
                  type="button"
                  className={`${BTN_GHOST_SM} shrink-0`}
                  disabled={busy}
                  onClick={() => onCancel(order.id)}
                >
                  Cancel order
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
