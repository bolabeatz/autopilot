"use client";

import { useEffect, useState } from "react";
import {
  errorText,
  expectedOut,
  formatPrice,
  formatUnits,
  oracleFloorOut,
  parseUnits,
  poolQuoteOut,
  QUOTE_CODE,
  XLM_CODE,
} from "@/lib/format";
import { CARD, INPUT, BTN, BTN_GHOST_SM, BTN_SM } from "@/lib/ui";

type OrderType = "dca-buy" | "dca-sell" | "limit-sell" | "stop-loss" | "buy-dip";

const TYPES: Array<{ id: OrderType; label: string; short: string; help: string }> = [
  {
    id: "dca-buy",
    label: "Recurring buy (DCA)",
    short: "Recurring buy",
    help: "Recurring buy: spend USDC to buy XLM on a timer. The first run is one interval after you create it.",
  },
  {
    id: "dca-sell",
    label: "Recurring sell (DCA)",
    short: "Recurring sell",
    help: "Recurring sell: sell a fixed amount of XLM for USDC on a timer.",
  },
  {
    id: "limit-sell",
    label: "Limit sell",
    short: "Limit sell",
    help: "Sell XLM when the oracle price is at or above your target. One-shot.",
  },
  {
    id: "stop-loss",
    label: "Stop-loss",
    short: "Stop-loss",
    help: "Sell XLM when the oracle price is at or below your target. One-shot.",
  },
  {
    id: "buy-dip",
    label: "Buy-the-dip",
    short: "Buy-the-dip",
    help: "Spend USDC to buy XLM when the oracle price is at or below your target. One-shot.",
  },
];

const INTERVALS = [
  { value: "60", label: "1 minute (demo)" },
  { value: "300", label: "5 minutes" },
  { value: "86400", label: "Daily" },
  { value: "604800", label: "Weekly" },
];

const EXPIRIES = [
  { value: "3600", label: "1 hour" },
  { value: "86400", label: "1 day" },
  { value: "2592000", label: "30 days" },
  { value: "0", label: "No expiry" },
];

const SLIPPAGES = [
  { value: "50", label: "0.50%" },
  { value: "100", label: "1.00% (default)" },
  { value: "200", label: "2.00% (hard cap)" },
];

export default function OrderForm({
  vault,
  xlm,
  quoteSac,
  keeperFeeBps = 0,
  oraclePrice7,
  poolPrice7,
  disabled,
  busy,
  onSubmit,
}: {
  vault: string;
  xlm: string;
  quoteSac: string;
  keeperFeeBps?: number;
  oraclePrice7: string | null;
  poolPrice7: string | null;
  disabled: boolean;
  busy: boolean;
  onSubmit: (body: Record<string, unknown>, label: string) => Promise<void>;
}) {
  const [type, setType] = useState<OrderType>("dca-buy");
  const [amount, setAmount] = useState("10");
  const [runs, setRuns] = useState("4");
  const [intervalSecs, setIntervalSecs] = useState("60");
  const [targetPrice, setTargetPrice] = useState("");
  const [expirySecs, setExpirySecs] = useState("2592000");
  const [slippageBps, setSlippageBps] = useState("100");
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!targetPrice && oraclePrice7) {
      setTargetPrice(formatUnits(oraclePrice7, 7, 4));
    }
  }, [oraclePrice7, targetPrice]);

  const info = TYPES.find((t) => t.id === type)!;
  const isDca = type === "dca-buy" || type === "dca-sell";
  const sellXlm = type === "dca-sell" || type === "limit-sell" || type === "stop-loss";
  const inToken = sellXlm ? xlm : quoteSac;
  const outToken = sellXlm ? quoteSac : xlm;
  const inUnit = sellXlm ? XLM_CODE : QUOTE_CODE;
  const outUnit = sellXlm ? QUOTE_CODE : XLM_CODE;

  let estimate: string | null = null;
  if (oraclePrice7 && /^\d+(\.\d+)?$/.test(amount.trim())) {
    try {
      const raw = parseUnits(amount);
      if (raw > 0n) {
        const out = expectedOut(raw, BigInt(oraclePrice7), sellXlm);
        estimate = `${formatUnits(out)} ${outUnit} at the current oracle price (before slippage)`;
      }
    } catch {
      estimate = null;
    }
  }

  let targetText: string | null = null;
  if (!isDca && /^\d+(\.\d+)?$/.test(targetPrice.trim())) {
    try {
      const raw = parseUnits(targetPrice);
      if (raw > 0n) targetText = formatPrice(raw);
    } catch {
      targetText = null;
    }
  }

  // Plain preview of the vault check: target condition, pool quote and oracle floor.
  let fillPreview: { tone: "good" | "warn" | "quiet"; text: string } | null = null;
  if (oraclePrice7 && /^\d+(\.\d+)?$/.test(amount.trim())) {
    try {
      const raw = parseUnits(amount);
      if (raw > 0n) {
        const oracle = BigInt(oraclePrice7);
        const outUnit = sellXlm ? QUOTE_CODE : XLM_CODE;
        let conditionOk = true;
        let waitText = "";
        if (!isDca && /^\d+(\.\d+)?$/.test(targetPrice.trim())) {
          const target = parseUnits(targetPrice);
          if (target > 0n) {
            conditionOk = type === "limit-sell" ? oracle >= target : oracle <= target;
            if (!conditionOk) {
              waitText =
                type === "limit-sell"
                  ? `Waits: the oracle price is below your target of ${formatPrice(target)}.`
                  : `Waits: the oracle price is above your target of ${formatPrice(target)}.`;
            }
          }
        }
        if (!conditionOk) {
          fillPreview = { tone: "warn", text: waitText };
        } else if (poolPrice7) {
          const poolOut = poolQuoteOut(raw, BigInt(poolPrice7), sellXlm);
          const floor = oracleFloorOut(raw, oracle, sellXlm, Number(slippageBps));
          if (poolOut < floor) {
            fillPreview = {
              tone: "warn",
              text: `Waits: the pool quote gives about ${formatUnits(poolOut)} ${outUnit}, below your slippage floor of ${formatUnits(floor)} ${outUnit}.`,
            };
          } else {
            fillPreview = {
              tone: "good",
              text: isDca
                ? `Would fill on the next due run if the pool price stays here: about ${formatUnits(poolOut)} ${outUnit} per run.`
                : `Would fill on the next keeper tick: about ${formatUnits(poolOut)} ${outUnit} at the pool price.`,
            };
          }
        } else {
          fillPreview = { tone: "quiet", text: "Pool price is not available now, so the fill is not checked." };
        }
      }
    } catch {
      fillPreview = null;
    }
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setFormError(null);
    try {
      const bps = Number(slippageBps);
      const rawAmount = parseUnits(amount);
      if (rawAmount <= 0n) throw new Error("amount must be positive");
      if (isDca) {
        const runCount = Number(runs);
        if (!Number.isInteger(runCount) || runCount < 1 || runCount > 10_000) {
          throw new Error("number of runs must be a whole number from 1 to 10000");
        }
        const totalBudget = rawAmount * BigInt(runCount);
        await onSubmit(
          {
            action: "create_dca",
            vault,
            tokenIn: inToken,
            tokenOut: outToken,
            amountPerRun: rawAmount.toString(),
            totalBudget: totalBudget.toString(),
            intervalSecs: Number(intervalSecs),
            maxSlippageBps: bps,
          },
          `Create ${info.short.toLowerCase()} order`,
        );
      } else {
        const rawTarget = parseUnits(targetPrice);
        if (rawTarget <= 0n) throw new Error("target price must be positive");
        const expiresAt = expirySecs === "0" ? 0 : Math.floor(Date.now() / 1000) + Number(expirySecs);
        await onSubmit(
          {
            action: "create_trigger",
            vault,
            tokenIn: inToken,
            tokenOut: outToken,
            amountIn: rawAmount.toString(),
            triggerPrice: rawTarget.toString(),
            direction: type === "limit-sell" ? "above" : "below",
            expiresAt,
            maxSlippageBps: bps,
          },
          `Create ${info.short.toLowerCase()} order`,
        );
      }
    } catch (err) {
      setFormError(errorText(err, "could not create the order"));
    }
  }

  return (
    <section className={CARD}>
      <h2 className="display text-3xl">Create an order</h2>
      <p className="mt-3 text-sm leading-relaxed text-body">
        Sell-XLM orders up to 1000 XLM (soft keeper guard). Slippage is capped at 2% by the vault. USDC on testnet has no real value.
      </p>

      <div className="mt-5 flex flex-wrap gap-2">
        {TYPES.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => {
              setType(t.id);
              setFormError(null);
            }}
            className={t.id === type ? BTN_SM : BTN_GHOST_SM}
            aria-pressed={t.id === type}
          >
            {t.label}
          </button>
        ))}
      </div>
      <p className="mt-4 text-sm leading-relaxed text-body">{info.help}</p>
      {keeperFeeBps > 0 ? (
        <p className="mt-2 text-xs leading-relaxed text-quiet">
          Keeper fee: {(keeperFeeBps / 100).toFixed(2)}% of the output goes to whoever runs the order. The vault
          takes it from the swap output and still checks the floor on what you receive.
        </p>
      ) : null}

      <form className="mt-5 space-y-5" onSubmit={(e) => void handleSubmit(e)}>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="label mb-1.5 block text-quiet">
              {isDca ? `Amount per run (${inUnit})` : `Amount (${inUnit})`}
            </span>
            <input
              className={INPUT}
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="10"
            />
          </label>

          {isDca ? (
            <>
              <label className="block text-sm">
                <span className="label mb-1.5 block text-quiet">Number of runs</span>
                <input
                  className={INPUT}
                  inputMode="numeric"
                  value={runs}
                  onChange={(e) => setRuns(e.target.value)}
                />
              </label>
              <label className="block text-sm">
                <span className="label mb-1.5 block text-quiet">Interval</span>
                <select className={INPUT} value={intervalSecs} onChange={(e) => setIntervalSecs(e.target.value)}>
                  {INTERVALS.map((i) => (
                    <option key={i.value} value={i.value}>
                      {i.label}
                    </option>
                  ))}
                </select>
              </label>
            </>
          ) : (
            <>
              <label className="block text-sm">
                <span className="label mb-1.5 block text-quiet">Target price ({QUOTE_CODE} per XLM)</span>
                <input
                  className={INPUT}
                  inputMode="decimal"
                  value={targetPrice}
                  onChange={(e) => setTargetPrice(e.target.value)}
                  placeholder="0.1000"
                />
              </label>
              <label className="block text-sm">
                <span className="label mb-1.5 block text-quiet">Expires</span>
                <select className={INPUT} value={expirySecs} onChange={(e) => setExpirySecs(e.target.value)}>
                  {EXPIRIES.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}

          <label className="block text-sm">
            <span className="label mb-1.5 block text-quiet">Max slippage</span>
            <select className={INPUT} value={slippageBps} onChange={(e) => setSlippageBps(e.target.value)}>
              {SLIPPAGES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="inset p-4 text-sm">
          {estimate ? (
            <p className="text-ink">Estimated output: {estimate}.</p>
          ) : (
            <p className="text-quiet">Enter an amount to see an estimate.</p>
          )}
          {fillPreview ? (
            <p
              className={`mt-2 text-sm font-medium ${
                fillPreview.tone === "good"
                  ? "text-good"
                  : fillPreview.tone === "warn"
                    ? "text-warn"
                    : "text-quiet"
              }`}
            >
              {fillPreview.text} This is an estimate; the vault checks the real output on-chain.
            </p>
          ) : null}
          {oraclePrice7 ? (
            <p className="mono mt-1.5 text-xs text-quiet">
              Current oracle price: {formatPrice(oraclePrice7)}
              {targetText ? ` · Target: ${targetText}` : ""}
            </p>
          ) : (
            <p className="mt-1.5 text-xs font-medium text-bad">Oracle price is not available right now.</p>
          )}
        </div>

        {formError ? (
          <p className="rounded-[13px] bg-bad-wash px-3.5 py-2.5 text-sm font-medium text-bad">{formError}</p>
        ) : null}

        <button type="submit" className={BTN} disabled={disabled || busy}>
          {busy ? (
            <>
              <span className="spinner" aria-hidden="true" />
              Waiting for wallet…
            </>
          ) : (
            `Create ${info.short.toLowerCase()} order`
          )}
        </button>
      </form>
    </section>
  );
}
