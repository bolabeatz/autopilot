import ProgressLink from "@/components/ProgressLink";
import NetworkBadge from "@/components/NetworkBadge";
import SiteHeader from "@/components/SiteHeader";
import { BTN, BTN_GHOST } from "@/lib/ui";

const STATS = [
  { value: "10 TUSDC", label: "each run in the demo" },
  { value: "5 min", label: "demo interval" },
  { value: "2%", label: "max slippage cap" },
];

const ORDER_TYPES = [
  {
    tag: "DCA",
    title: "Recurring buy or sell",
    body: "Fixed amount on a fixed interval. Total budget limits the order. The first run is one interval after you sign.",
  },
  {
    tag: "Above",
    title: "Limit sell",
    body: "Sell XLM when the Reflector oracle price is at or above your target.",
  },
  {
    tag: "Below",
    title: "Stop-loss",
    body: "Sell XLM when the Reflector oracle price is at or below your target.",
  },
  {
    tag: "Dip",
    title: "Buy-the-dip",
    body: "Spend TUSDC to buy XLM when the oracle price falls to your target.",
  },
];

const CHECKS = [
  ["Due time or target", "The vault reads the order on-chain. Not the keeper."],
  ["Oracle freshness", "The Reflector price must be under 300 seconds old."],
  ["Slippage floor", "Output must stay within your max slippage. Default 1%, cap 2%."],
  ["Real received amount", "Measured from the vault's own balance increase."],
  ["Your funds stay yours", "Only you can withdraw, cancel orders or pause the vault."],
  ["Fail closed", "Any failed check reverts the whole transaction. No partial fill."],
];

const STEPS = [
  {
    n: "1",
    title: "Create your vault",
    body: "Connect a testnet wallet. The factory deploys a vault contract that belongs to you. Deposit XLM and TUSDC.",
  },
  {
    n: "2",
    title: "Sign your rule",
    body: "Pick an order type, amount, schedule or target price. The rule is stored on-chain. Nothing to watch.",
  },
  {
    n: "3",
    title: "The keeper fills it",
    body: "Any address can call execute. The vault rechecks the rule, oracle price, slippage floor and real output.",
  },
];

const FAQ = [
  {
    q: "Is this mainnet?",
    a: "No. Autopilot runs on Stellar testnet only. There are no real funds, and TUSDC is a test token with no value.",
  },
  {
    q: "What is TUSDC?",
    a: "A test token we mint on testnet. The oracle calculation treats it as pegged to 1 USD. On mainnet this would be real USDC.",
  },
  {
    q: "Who holds my funds?",
    a: "Your own vault contract. Only you can withdraw, cancel orders, pause the vault or change slippage. The keeper holds no funds and pays only network fees.",
  },
  {
    q: "Can the keeper take my funds or change my order?",
    a: "No. The execute call takes no recipient, token or amount. The vault fixes those, then checks the rule, the oracle price and the real output before it swaps.",
  },
  {
    q: "What if the keeper is offline or the pool price is bad?",
    a: "Nothing moves. A bad quote or a stale oracle makes the order wait. The keeper logs a waiting row and retries every 60 seconds. Any address can call execute, and the app has a Run keeper now button.",
  },
  {
    q: "Is it audited?",
    a: "No. Autopilot is a hackathon MVP. It is not audited and not mainnet-ready.",
  },
];

/* ---------- Wheel geometry ---------- */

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

const WHEEL_ITEMS = [
  { name: "DCA", active: true, label: [200, 94] as const, star: [200, 72] as const },
  { name: "Limit sell", active: false, label: [313, 204] as const, star: [313, 184] as const },
  { name: "Stop-loss", active: false, label: [200, 316] as const, star: [200, 296] as const },
  { name: "Buy-the-dip", active: false, label: [87, 204] as const, star: [87, 184] as const },
];

const TICKS = Array.from({ length: 72 }, (_, i) => {
  const deg = i * 5;
  const major = i % 6 === 0;
  const [x0, y0] = polar(major ? 161 : 165, deg);
  const [x1, y1] = polar(171, deg);
  return { x0, y0, x1, y1, major };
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

function RuleWheel() {
  return (
    <svg
      viewBox="0 0 400 400"
      className="mx-auto h-auto w-full max-w-[420px]"
      role="img"
      aria-label="Wheel of four Autopilot order types: DCA, limit sell, stop-loss and buy-the-dip"
    >
      {TICKS.map((t, i) => (
        <line
          key={i}
          x1={t.x0}
          y1={t.y0}
          x2={t.x1}
          y2={t.y1}
          stroke={t.major ? "#9aa0a6" : "#c3c8cc"}
          strokeWidth={t.major ? 1.6 : 1.1}
          strokeLinecap="round"
        />
      ))}
      <path d="M200 8 L194 19 L206 19 Z" fill="#161616" />

      {WHEEL_ITEMS.map((item, i) => {
        const a0 = i * 90 - 41;
        const a1 = i * 90 + 41;
        return (
          <path
            key={item.name}
            d={wedge(80, 152, a0, a1)}
            fill={item.active ? "#161616" : "#e6e9ea"}
            stroke="#f3f4f3"
            strokeWidth="2"
          />
        );
      })}

      <circle cx="200" cy="200" r="66" fill="#fff" stroke="#e3e5e6" strokeWidth="1.5" />
      <text
        x="200"
        y="182"
        textAnchor="middle"
        fontFamily="var(--font-geist-mono), monospace"
        fontSize="9.5"
        letterSpacing="1.6"
        fill="#64696f"
      >
        ONE VAULT
      </text>
      <text x="200" y="209" textAnchor="middle" fontSize="26" fontWeight="600" letterSpacing="-1" fill="#161616">
        4 rules
      </text>
      <text x="200" y="228" textAnchor="middle" fontSize="11" fill="#64696f">
        checked on-chain
      </text>

      {WHEEL_ITEMS.map((item) => (
        <g key={item.name}>
          <Star x={item.star[0]} y={item.star[1]} fill={item.active ? "#f26a1b" : "#9aa0a6"} />
          <text
            x={item.label[0]}
            y={item.label[1]}
            textAnchor="middle"
            fontSize="13.5"
            fontWeight="600"
            letterSpacing="-0.3"
            fill={item.active ? "#fff" : "#161616"}
          >
            {item.name}
          </text>
          {item.active ? (
            <text
              x="200"
              y="111"
              textAnchor="middle"
              fontFamily="var(--font-geist-mono), monospace"
              fontSize="8"
              letterSpacing="1.4"
              fill="#a8adb2"
            >
              ENFORCED
            </text>
          ) : null}
        </g>
      ))}
    </svg>
  );
}

/* ---------- Device illustration ---------- */

function Device() {
  return (
    <div className="relative z-10 w-[min(80vw,340px)] lg:w-[310px]" aria-hidden="true">
      <span className="pill pill-good absolute -right-4 top-8 z-20 bg-white shadow-[0_10px_24px_-12px_rgb(20_40_60/.45)]">
        Chain enforced
      </span>
      <div className="float relative">
        <div className="relative rounded-[38px] border border-white/80 bg-gradient-to-b from-[#fcfcfb] to-[#d7d9d8] p-3 shadow-[0_36px_50px_-24px_rgb(20_40_60/.55),inset_0_1px_0_#fff]">
          <span className="absolute -left-2 top-16 h-9 w-2.5 rounded-full bg-[#f26a1b] shadow-[inset_0_1px_0_rgb(255_255_255/.5)]" />
          <span className="absolute -right-2 top-16 h-9 w-2.5 rounded-full bg-[#f26a1b] shadow-[inset_0_1px_0_rgb(255_255_255/.5)]" />

          <div className="overflow-hidden rounded-[26px] border-[5px] border-[#1b1c1e] bg-[#070707] px-5 pb-5 pt-6 text-white">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[10px] font-medium uppercase tracking-[0.18em] text-[#8d9297]">
                Autopilot
              </span>
              <span className="flex items-center gap-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.18em] text-[#8d9297]">
                <span className="h-1.5 w-1.5 rounded-full bg-[#f26a1b]" />
                Testnet
              </span>
            </div>
            <p className="mt-5 font-mono text-[10px] uppercase tracking-[0.16em] text-[#9aa0a6]">
              Recurring buy · TUSDC → XLM
            </p>
            <p className="mt-1.5 flex items-baseline gap-1.5">
              <span className="num text-[46px] font-semibold leading-none tracking-[-0.045em]">10.00</span>
              <span className="text-[15px] text-[#b9bdc2]">TUSDC</span>
            </p>
            <p className="mt-2 text-[13px] text-[#9aa0a6]">per run · every 5 min</p>
            <div className="mt-5 grid grid-cols-4 gap-1.5">
              <span className="h-1.5 rounded-full bg-[#f26a1b]" />
              <span className="h-1.5 rounded-full bg-[#f26a1b]" />
              <span className="h-1.5 rounded-full bg-white/15" />
              <span className="h-1.5 rounded-full bg-white/15" />
            </div>
            <p className="mt-2.5 font-mono text-[9.5px] uppercase tracking-[0.13em] text-[#8d9297]">
              Runs 2 / 4 · TUSDC is a test token
            </p>
          </div>

          <div className="mt-3 flex items-center gap-3 px-1 pb-1">
            <div className="flex items-center gap-1.5 rounded-full bg-[#1b1c1e] px-2.5 py-2">
              <span className="h-2 w-2 rounded-full bg-[#f26a1b]" />
              <span className="h-2 w-2 rounded-full bg-white/30" />
              <span className="h-2 w-2 rounded-full bg-white/30" />
            </div>
            <div className="h-9 flex-1 rounded-full border border-white/80 bg-gradient-to-b from-white to-[#e7e8e7] shadow-[inset_0_1px_0_#fff,0_2px_4px_rgb(20_40_60/.15)]" />
            <div className="grid h-10 w-10 place-items-center rounded-full bg-gradient-to-b from-[#ff8a3d] to-[#e2560c] shadow-[inset_0_1px_0_rgb(255_255_255/.5),0_6px_10px_-4px_rgb(226_86_12/.7)]">
              <span className="h-3 w-3 rounded-full bg-[#ffb27a]/70" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function HomePage() {
  return (
    <div className="min-h-screen bg-white">
      <NetworkBadge />
      <SiteHeader>
        <nav className="flex items-center gap-7 pr-1 text-[0.9375rem] font-medium">
          <a href="#how-it-works" className="hidden text-body transition-colors hover:text-ink md:inline">
            How it works
          </a>
          <a href="#orders" className="hidden text-body transition-colors hover:text-ink md:inline">
            Rules
          </a>
          <a href="#faq" className="hidden text-body transition-colors hover:text-ink md:inline">
            Questions
          </a>
          <ProgressLink href="/app" className={BTN}>
            Open the app
          </ProgressLink>
        </nav>
      </SiteHeader>

      <main>
        {/* Hero */}
        <section className="sky relative -mt-[72px] overflow-hidden pt-24 lg:pt-28">
          <div className="cloud left-[4%] top-[13%] h-16 w-[24vw]" aria-hidden="true" />
          <div
            className="cloud left-[44%] top-[9%] h-20 w-[32vw] [animation-duration:34s]"
            aria-hidden="true"
          />
          <div
            className="cloud right-[-6%] top-[27%] h-24 w-[26vw] [animation-duration:22s]"
            aria-hidden="true"
          />

          <div className="relative z-10 mx-auto max-w-[900px] px-5 text-center">
            <p className="inline-flex items-center gap-2 rounded-full border border-white/60 bg-white/60 px-3.5 py-1.5 font-mono text-[0.7rem] font-medium uppercase tracking-[0.1em] text-ink backdrop-blur">
              Set-and-forget orders on Stellar
            </p>
            <h1 className="display mt-5 text-[clamp(2.8rem,8.4vw,5.6rem)]">
              Set the rule.
              <br />
              The chain does the rest.
            </h1>
            <p className="mx-auto mt-6 max-w-[34rem] text-[1.08rem] leading-relaxed text-[#1f3443] sm:text-[1.16rem]">
              Autopilot runs recurring buys, limit sells, stop-loss and buy-the-dip for XLM. Sign your rule once.
              An open keeper executes it. Your vault contract checks every condition before funds move.
            </p>
            <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
              <ProgressLink href="/app" className={BTN}>
                Open the app
              </ProgressLink>
              <a href="#how-it-works" className={BTN_GHOST}>
                How it works
              </a>
            </div>
            <p className="mt-4 font-mono text-[0.7rem] font-medium uppercase tracking-[0.09em] text-[#24506d]">
              No wallet? View a vault read-only at /app?vault=&lt;C...&gt;
            </p>
          </div>

          <div className="relative mt-10 flex justify-center px-5 pb-12 lg:mt-12 lg:pb-16">
            <div className="hill top-[42%]" aria-hidden="true" />
            <Device />
          </div>
        </section>

        {/* Order ticket */}
        <section className="mx-auto max-w-[860px] px-5 py-16 sm:py-20">
          <div className="text-center">
            <p className="label text-quiet">The order ticket</p>
            <h2 className="display mt-3 text-4xl sm:text-[3.25rem]">One rule, checked on every run.</h2>
            <p className="mx-auto mt-4 max-w-xl text-lg leading-relaxed text-body">
              A rule is small. A DCA order is an amount, a schedule and a budget. It lives in your vault
              contract, not in a bot.
            </p>
          </div>

          <div className="relative mx-auto mt-10 max-w-[720px]">
            <div className="rounded-[26px] border border-white/10 bg-[#0d0d0f] p-6 text-left text-[13px] leading-relaxed text-[#d9dbde] shadow-[0_28px_44px_-30px_rgb(20_40_60/.6)] sm:p-7">
              <div className="flex items-center justify-between gap-3 font-mono text-[10px] uppercase tracking-[0.16em] text-[#8d9297]">
                <span>Order #1 · on-chain</span>
                <span className="flex items-center gap-1.5 text-[#f26a1b]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#f26a1b]" />
                  Active
                </span>
              </div>
              <pre className="mono mt-4 overflow-x-auto whitespace-pre-wrap text-[12.5px] leading-6 text-[#e7e9eb] sm:text-[13.5px]">
{`type       recurring buy (DCA)
pair       TUSDC → XLM
each run   10 TUSDC
schedule   every 5 minutes
budget     40 TUSDC total
checked    due time · oracle age · slippage floor · real output`}
              </pre>
            </div>
            <div className="mt-8 grid grid-cols-3 gap-4 text-center">
              {STATS.map((s) => (
                <div key={s.label}>
                  <p className="num whitespace-nowrap text-[1.3rem] font-semibold tracking-[-0.04em] sm:text-[2.5rem]">{s.value}</p>
                  <p className="mt-1 text-sm text-quiet">{s.label}</p>
                </div>
              ))}
            </div>
            <p className="mt-6 text-center text-sm text-quiet">
              The vault checks every run before any swap. TUSDC is a test token.
            </p>
          </div>
        </section>

        {/* Wheel panel */}
        <section id="orders" className="scroll-mt-24 px-3 sm:px-5">
          <div className="card-soft mx-auto max-w-[1080px] px-5 py-14 text-center sm:px-10 sm:py-16">
            <p className="label text-quiet">Order types</p>
            <h2 className="display mt-3 text-4xl sm:text-[3.25rem]">One vault. Four rules.</h2>
            <p className="mx-auto mt-4 max-w-lg text-lg leading-relaxed text-body">
              Pick the rule that fits. The vault holds the funds and enforces every condition on-chain.
            </p>

            <div className="mt-8">
              <RuleWheel />
            </div>

            <div className="mx-auto mt-8 grid max-w-[760px] gap-3 text-left sm:grid-cols-2">
              {ORDER_TYPES.map((o) => (
                <div key={o.tag} className="rounded-[20px] border border-white bg-white/80 p-4">
                  <div className="flex items-center gap-2">
                    <span className="pill pill-accent">{o.tag}</span>
                    <h3 className="font-semibold tracking-[-0.02em]">{o.title}</h3>
                  </div>
                  <p className="mt-1.5 text-sm leading-relaxed text-body">{o.body}</p>
                </div>
              ))}
            </div>

            <div className="mx-auto mt-10 flex max-w-[560px] flex-col items-center justify-between gap-3 rounded-[24px] border border-line bg-white p-2 pl-5 shadow-[0_10px_30px_-18px_rgb(20_40_60/.3)] sm:flex-row">
              <p className="text-sm text-body sm:text-left">
                No wallet? View any vault read-only with its address.
              </p>
              <ProgressLink href="/app" className={`${BTN} shrink-0`}>
                Open the app
              </ProgressLink>
            </div>
          </div>
        </section>

        {/* Enforcement */}
        <section className="mx-auto max-w-[1080px] px-5 py-16 sm:py-20">
          <div className="grid gap-10 lg:grid-cols-[1fr_1fr] lg:items-center">
            <div>
              <p className="label text-quiet">Under the hood</p>
              <h2 className="display mt-3 text-4xl sm:text-[3.25rem]">
                The vault checks.
                <br />
                Not the keeper.
              </h2>
              <p className="mt-4 max-w-lg text-lg leading-relaxed text-body">
                The keeper passes only an order ID, a minimum output and the swap route. It cannot pick the
                recipient, token or amount. The vault owns all of that.
              </p>

              <div className="mt-8 flex flex-col items-center gap-2 rounded-[28px] border border-line bg-canvas p-5 text-center sm:p-6">
                <span className="rounded-full border border-line bg-white px-4 py-2 font-mono text-xs font-medium text-body">
                  keeper calls execute(order_id, min_out, route)
                </span>
                <svg width="16" height="22" viewBox="0 0 16 22" fill="none" aria-hidden="true">
                  <path d="M8 1v17m0 0-5-5m5 5 5-5" stroke="#64696f" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <span className="rounded-full bg-ink px-5 py-2.5 font-mono text-xs font-medium text-white">
                  vault contract rechecks everything
                </span>
                <svg width="16" height="22" viewBox="0 0 16 22" fill="none" aria-hidden="true">
                  <path d="M8 1v17m0 0-5-5m5 5 5-5" stroke="#64696f" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <span className="rounded-full border border-line bg-white px-4 py-2 font-mono text-xs font-medium text-body">
                  Aquarius router swaps XLM ⇄ TUSDC
                </span>
              </div>
            </div>

            <ul className="grid gap-5 sm:grid-cols-2">
              {CHECKS.map(([title, body]) => (
                <li key={title} className="flex gap-3">
                  <span
                    className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-good-wash text-[10px] font-semibold text-good"
                    aria-hidden="true"
                  >
                    ✓
                  </span>
                  <div>
                    <p className="font-semibold tracking-[-0.015em]">{title}</p>
                    <p className="mt-1 text-sm leading-relaxed text-body">{body}</p>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* How it works */}
        <section id="how-it-works" className="scroll-mt-24 px-3 sm:px-5">
          <div className="mx-auto max-w-[1080px] rounded-[32px] bg-canvas px-5 py-14 sm:px-10 sm:py-16">
            <p className="label text-quiet">How it works</p>
            <h2 className="display mt-3 max-w-2xl text-4xl sm:text-[3.25rem]">
              Three steps. No bot holds your keys.
            </h2>
            <div className="mt-10 grid gap-8 md:grid-cols-3 md:gap-6">
              {STEPS.map((step) => (
                <div key={step.n} className="rounded-[24px] border border-line bg-white p-6">
                  <span className="flex h-9 w-9 items-center justify-center rounded-full bg-ink text-sm font-semibold text-white">
                    {step.n}
                  </span>
                  <h3 className="mt-5 text-xl font-semibold tracking-[-0.03em]">{step.title}</h3>
                  <p className="mt-2 leading-relaxed text-body">{step.body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* FAQ */}
        <section id="faq" className="mx-auto max-w-[860px] scroll-mt-24 px-5 py-16 sm:py-20">
          <p className="label text-quiet">FAQ</p>
          <h2 className="display mt-3 text-4xl sm:text-[3.25rem]">Questions</h2>
          <p className="mt-4 max-w-md text-lg leading-relaxed text-body">
            Testnet limits and rules, without fine print.
          </p>

          <div className="mt-8 space-y-2.5">
            {FAQ.map((item, i) => (
              <details
                key={item.q}
                open={i === 0}
                className="faq-item rounded-[20px] bg-canvas px-5 py-4 transition-colors open:border open:border-line open:bg-white open:shadow-[0_16px_36px_-28px_rgb(20_40_60/.4)]"
              >
                <summary className="flex items-center justify-between gap-4">
                  <span className="text-[1.05rem] font-semibold tracking-[-0.02em] sm:text-lg">{item.q}</span>
                  <span className="faq-icon flex h-7 w-7 shrink-0 items-center justify-center text-lg font-normal text-quiet" aria-hidden="true">
                    +
                  </span>
                </summary>
                <p className="mt-2 max-w-2xl pb-1 leading-relaxed text-body">{item.a}</p>
              </details>
            ))}
          </div>
        </section>

        {/* Final call */}
        <section className="px-3 pb-16 sm:px-5 sm:pb-20">
          <div className="sky relative mx-auto max-w-[1080px] overflow-hidden rounded-[36px] px-5 py-16 text-center sm:py-20">
            <div className="cloud left-[10%] top-[18%] h-16 w-[26vw]" aria-hidden="true" />
            <div
              className="cloud right-[6%] top-[30%] h-20 w-[30vw] [animation-duration:30s]"
              aria-hidden="true"
            />
            <div className="relative z-10">
              <h2 className="display text-4xl sm:text-[3.4rem]">Start with one small rule.</h2>
              <p className="mt-4 text-[1.05rem] text-[#1f3443]">
                Testnet only. Test funds only. TUSDC is a test token.
              </p>
              <ProgressLink href="/app" className={`${BTN} mt-7`}>
                Open the app
              </ProgressLink>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-[1320px] flex-wrap items-center justify-between gap-3 px-5 py-7 sm:px-8">
          <div>
            <p className="font-semibold tracking-[-0.03em]">Autopilot</p>
            <p className="mt-0.5 text-sm text-quiet">Set-and-forget orders on Stellar testnet. Test funds only.</p>
          </div>
          <p className="font-mono text-[0.68rem] uppercase tracking-[0.1em] text-quiet">
            Stellar Hacks: Full Orbit · MIT License
          </p>
        </div>
      </footer>
    </div>
  );
}
