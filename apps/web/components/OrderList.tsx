"use client";

import type { OrderJson } from "@/lib/serialize";
import { formatPrice, formatUnits, QUOTE_CODE, timeText, XLM_CODE } from "@/lib/format";
import { BTN_GHOST_SM, CARD } from "@/lib/ui";

const STATUS_STYLE: Record<string, string> = {
  active: "pill pill-good",
  completed: "pill pill-info",
  cancelled: "pill pill-neutral",
};

function orderTitle(order: OrderJson, xlm: string): string {
  const sellXlm = order.tokenIn === xlm;
  if (order.kind === "dca") return sellXlm ? `Recurring sell (XLM → ${QUOTE_CODE})` : `Recurring buy (${QUOTE_CODE} → XLM)`;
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
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="display text-3xl">Orders</h2>
        <span className="pill pill-neutral">{orders.length} total</span>
      </div>
      {orders.length === 0 ? (
        <p className="mt-4 text-sm text-quiet">
          {canCancel ? "No orders yet. Create one below." : "No orders yet."}
        </p>
      ) : (
        <ul className="mt-5 space-y-2.5">
          {orders.map((order, index) => (
            <li
              key={order.id}
              className="inset row-in flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
              style={{ animationDelay: `${Math.min(index, 6) * 45}ms` }}
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="mono text-xs font-medium text-quiet">#{order.id}</span>
                  <span className="font-semibold tracking-[-0.02em]">{orderTitle(order, xlm)}</span>
                  <span className={`${STATUS_STYLE[order.status] ?? "pill pill-neutral"} capitalize`}>
                    {order.status}
                  </span>
                </div>
                <p className="mono mt-2 text-xs leading-relaxed text-quiet">{orderDetail(order, xlm)}</p>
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
