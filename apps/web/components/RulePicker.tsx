"use client";

import { useEffect, useState } from "react";
import { BTN_GHOST_SM } from "@/lib/ui";

const TYPES = [
  {
    wheel: "DCA",
    title: "Recurring buy or sell",
    body: "Fixed amount on a fixed interval. Total budget limits the order. The first run is one interval after you sign.",
  },
  {
    wheel: "Limit sell",
    title: "Limit sell",
    body: "Sell XLM when the Reflector oracle price is at or above your target.",
  },
  {
    wheel: "Stop-loss",
    title: "Stop-loss",
    body: "Sell XLM when the Reflector oracle price is at or below your target.",
  },
  {
    wheel: "Buy-the-dip",
    title: "Buy-the-dip",
    body: "Spend TUSDC to buy XLM when the oracle price falls to your target.",
  },
];

const EASE = "0.65s cubic-bezier(0.22, 0.8, 0.22, 1)";

function polar(r: number, deg: number): [number, number] {
  const rad = ((deg - 90) * Math.PI) / 180;
  return [200 + r * Math.cos(rad), 200 + r * Math.sin(rad)];
}

function wedge(rIn: number, rOut: number, a0: number, a1: number): string {
  const [x0, y0] = polar(rOut, a0);
  const [x1, y1] = polar(rOut, a1);
  const [x2, y2] = polar(rIn, a1);
  const [x3, y3] = polar(rIn, a0);
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${rOut} ${rOut} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)} L ${x2.toFixed(2)} ${y2.toFixed(2)} A ${rIn} ${rIn} 0 0 0 ${x3.toFixed(2)} ${y3.toFixed(2)} Z`;
}

const WEDGE_PATH = wedge(80, 152, -41, 41);

const round = (n: number) => Number(n.toFixed(2));

// Rounded so server and client render the same numbers (no hydration diff).
const TICKS = Array.from({ length: 72 }, (_, i) => {
  const deg = i * 5;
  const major = i % 6 === 0;
  const [x0, y0] = polar(major ? 161 : 165, deg);
  const [x1, y1] = polar(171, deg);
  return { x0: round(x0), y0: round(y0), x1: round(x1), y1: round(y1), major };
});

function Star({ x, y, fill }: { x: number; y: number; fill: string }) {
  return (
    <path
      d="M0 -8 L2.2 -2.2 L8 0 L2.2 2.2 L0 8 L-2.2 2.2 L-8 0 L-2.2 -2.2 Z"
      transform={`translate(${x} ${y})`}
      fill={fill}
    />
  );
}

export default function RulePicker() {
  const [active, setActive] = useState(0);
  const [paused, setPaused] = useState(false);
  const [locked, setLocked] = useState(false);
  const [userPaused, setUserPaused] = useState(false);

  useEffect(() => {
    if (paused || locked || userPaused) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = setInterval(() => setActive((a) => (a + 1) % TYPES.length), 2600);
    return () => clearInterval(timer);
  }, [paused, locked, userPaused]);

  function select(index: number) {
    setActive(index);
    setLocked(true);
  }

  const current = TYPES[active];
  const centerSize = current.wheel.length <= 3 ? 28 : current.wheel.length <= 9 ? 20 : 17;

  return (
    <div
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setPaused(false);
      }}
    >
      <svg
        viewBox="0 0 400 400"
        className="mx-auto h-auto w-full max-w-[420px]"
        role="group"
        aria-label="Order type wheel. Choose a rule to highlight it."
      >
        {TICKS.map((t, i) => (
          <line
            key={i}
            x1={t.x0}
            y1={t.y0}
            x2={t.x1}
            y2={t.y1}
            stroke={t.major ? "var(--tick-major)" : "var(--tick-minor)"}
            strokeWidth={t.major ? 1.6 : 1.1}
            strokeLinecap="round"
          />
        ))}

        <g
          className="rule-wheel"
          style={{
            transform: `rotate(${-90 * active}deg)`,
            transformOrigin: "200px 200px",
            transition: `transform ${EASE}`,
          }}
        >
          {TYPES.map((t, i) => {
            const total = 90 * i - 90 * active;
            const isActive = i === active;
            return (
              <g
                key={t.wheel}
                role="button"
                tabIndex={0}
                aria-label={`Show ${t.title}`}
                aria-pressed={isActive}
                className="rule-wedge"
                onClick={() => select(i)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    select(i);
                  }
                }}
                style={{
                  transform: `rotate(${90 * i}deg)`,
                  transformOrigin: "200px 200px",
                }}
              >
                <path
                  d={WEDGE_PATH}
                  className="rule-wedge-fill"
                  fill={isActive ? "var(--wedge-on)" : "var(--wedge-off)"}
                  stroke="var(--card)"
                  strokeWidth="2"
                />
                <Star x={200} y={70} fill={isActive ? "#f26a1b" : "var(--tick-major)"} />
                <g
                  className="rule-wedge-label"
                  style={{
                    transform: `rotate(${-total}deg)`,
                    transformOrigin: "200px 93px",
                    transition: `transform ${EASE}`,
                  }}
                >
                  <text
                    x="200"
                    y="93"
                    textAnchor="middle"
                    fontSize="13.5"
                    fontWeight="600"
                    letterSpacing="-0.3"
                    className="rule-wedge-text"
                    fill={isActive ? "var(--wedge-on-text)" : "var(--wedge-text)"}
                  >
                    {t.wheel}
                  </text>
                </g>
              </g>
            );
          })}
        </g>

        <circle cx="200" cy="200" r="66" fill="var(--wheel-bg)" stroke="var(--wheel-line)" strokeWidth="1.5" />
        <g key={active} className="rule-center-text">
          <text
            x="200"
            y="197"
            textAnchor="middle"
            fontSize={centerSize}
            fontWeight="600"
            letterSpacing="-0.8"
            fill="var(--wedge-text)"
          >
            {current.wheel}
          </text>
          <text x="200" y="218" textAnchor="middle" fontSize="11" fill="var(--quiet)">
            checked on-chain
          </text>
        </g>

        <path className="wheel-pointer" d="M200 8 L194 19 L206 19 Z" fill="var(--wedge-text)" />
      </svg>

      <div className="motion-pause mt-5 flex justify-center">
        <button type="button" className={BTN_GHOST_SM} onClick={() => setUserPaused((p) => !p)}>
          {userPaused ? "Play auto-advance" : "Pause auto-advance"}
        </button>
      </div>

      <div className="mx-auto mt-8 grid max-w-[760px] gap-3 text-left sm:grid-cols-2">
        {TYPES.map((t, i) => (
          <button
            key={t.wheel}
            type="button"
            aria-pressed={i === active}
            onClick={() => select(i)}
            className={`rule-card cursor-pointer rounded-[20px] border p-4 text-left ${
              i === active
                ? "border-ink bg-card shadow-[0_16px_30px_-24px_rgb(20_40_60/.55)]"
                : "border-line bg-card/70 hover:bg-card"
            }`}
          >
            <span className="block font-semibold tracking-[-0.02em]">{t.title}</span>
            <span className="mt-1.5 block text-sm leading-relaxed text-body">{t.body}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
