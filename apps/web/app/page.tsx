import ProgressLink from "@/components/ProgressLink";
import NetworkBadge from "@/components/NetworkBadge";
import SiteHeader from "@/components/SiteHeader";
import RulePicker from "@/components/RulePicker";
import MarqueeTicker from "@/components/MarqueeTicker";
import ProofStrip from "@/components/ProofStrip";
import { DEMO_VAULT } from "@/lib/format";
import { BTN } from "@/lib/ui";

const TICKER = [
  "Chain enforces the rule",
  "Keeper holds no funds",
  "Oracle price under 300 s",
  "Slippage capped at 2%",
  "One vault per owner",
  "USDC on testnet has no real value",
];

const CHECKS = [
  ["Due time or target", "The vault reads the order on-chain. Not the keeper."],
  ["Oracle freshness", "The oracle price must be under 300 seconds old. An oracle contract reads Reflector first and falls back to Chainlink."],
  ["Slippage floor", "Output must stay within your max slippage. Default 1%, cap 2%."],
  ["Real received amount", "Measured from the vault's own balance increase."],
  ["Your funds stay yours", "Only you can withdraw, cancel orders or pause the vault."],
  ["Fail closed", "Any failed check reverts the whole transaction. No partial fill."],
];

const STEPS = [
  {
    n: "1",
    title: "Create your vault",
    body: "Connect a testnet wallet. The factory deploys a vault contract that belongs to you. Deposit XLM and USDC.",
  },
  {
    n: "2",
    title: "Sign your rule",
    body: "Pick an order type, amount, schedule or target price. The rule is stored on-chain.",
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
    a: "No. Autopilot runs on Stellar testnet only. There are no real funds, and USDC on testnet has no real value.",
  },
  {
    q: "Which USDC do you use?",
    a: "The official Circle USDC asset on Stellar testnet (issuer GBBD47…FLA5). It is a testnet asset with no real value. The oracle calculation treats it as pegged to 1 USD.",
  },
  {
    q: "The pool price differs from the oracle price. Why?",
    a: "Testnet USDC pools are shared and can trade far from the oracle price. The oracle floor is a minimum only: a fill must pay at least the floor, so a sell can pay more and a buy waits if its route pays less.",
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

const ORBIT_PATH = "M 300 40 A 262 182 0 1 1 299.9 40";

function Device() {
  return (
    <div className="relative z-10 w-[min(80vw,340px)] lg:w-[310px]" aria-hidden="true">
      <div className="float relative">
        <div className="device-tilt relative rounded-[38px] border border-white/80 bg-gradient-to-b from-[#fcfcfb] to-[#d7d9d8] p-3 shadow-[0_36px_50px_-24px_rgb(20_40_60/.55),inset_0_1px_0_#fff]">
          <span className="absolute -left-2 top-16 h-9 w-2.5 rounded-full bg-[#f26a1b] shadow-[inset_0_1px_0_rgb(255_255_255/.5)]" />
          <span className="absolute -right-2 top-16 h-9 w-2.5 rounded-full bg-[#f26a1b] shadow-[inset_0_1px_0_rgb(255_255_255/.5)]" />

          <div className="relative overflow-hidden rounded-[26px] border-[5px] border-[#1b1c1e] bg-[#070707] px-5 pb-5 pt-6 text-white">
            <p className="text-xs text-[#9aa0a6]">Recurring buy · USDC → XLM</p>
            <p className="mt-2 flex items-baseline gap-1.5">
              <span className="num text-[46px] font-semibold leading-none tracking-[-0.045em]">10.00</span>
              <span className="text-[15px] text-[#b9bdc2]">USDC</span>
            </p>
            <p className="mt-2 text-[13px] text-[#9aa0a6]">per run · every 5 min</p>
            <div className="mt-5 grid grid-cols-4 gap-1.5">
              <span className="bar-fill h-1.5 rounded-full bg-[#f26a1b]" style={{ animationDelay: "0.6s" }} />
              <span className="bar-fill h-1.5 rounded-full bg-[#f26a1b]" style={{ animationDelay: "0.75s" }} />
              <span className="bar-fill h-1.5 rounded-full bg-white/15" style={{ animationDelay: "1.9s" }} />
              <span className="bar-fill h-1.5 rounded-full bg-white/15" style={{ animationDelay: "2.1s" }} />
            </div>
            <p className="mt-2.5 text-[11px] text-[#8d9297]">Runs 2 / 4 · USDC on testnet has no real value</p>
          </div>

          <div className="mt-3 flex items-center gap-3 px-1 pb-1">
            <div className="flex items-center gap-1.5 rounded-full bg-[#1b1c1e] px-2.5 py-2">
              <span className="led-pulse h-2 w-2 rounded-full bg-[#f26a1b]" />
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
    <div className="min-h-screen bg-page">
      <NetworkBadge />
      <SiteHeader>
        <nav className="flex items-center gap-7 pr-1 text-[0.9375rem] font-medium">
          <a href="#how-it-works" className="hidden text-body transition-colors hover:text-ink md:inline">
            How it works
          </a>
          <a href="#orders" className="hidden text-body transition-colors hover:text-ink md:inline">
            Rules
          </a>
          <a href="#demo" className="hidden text-body transition-colors hover:text-ink md:inline">
            Demo
          </a>
          <a href="#faq" className="hidden text-body transition-colors hover:text-ink md:inline">
            Questions
          </a>
          <ProgressLink href="/keepers" className="hidden text-body transition-colors hover:text-ink md:inline">
            Keepers
          </ProgressLink>
          <ProgressLink href="/app" className={BTN}>
            Open the app
          </ProgressLink>
        </nav>
      </SiteHeader>

      <main id="main-content">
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
            <h1 className="display text-[clamp(2.8rem,8.4vw,5.6rem)]">
              <span className="line-mask">
                <span className="line-rise">Set the rule.</span>
              </span>
              <span className="line-mask">
                <span className="line-rise line-rise-2">The chain does the rest.</span>
              </span>
            </h1>
            <p className="hero-in hero-in-2 mx-auto mt-6 max-w-[34rem] text-[1.08rem] leading-relaxed text-[#1f3443] sm:text-[1.16rem]">
              Autopilot runs recurring buys, limit sells, stop-loss and buy-the-dip for XLM. An open keeper
              executes your rule. Your vault contract checks every condition before funds move.
            </p>
            <div className="hero-in hero-in-3 mt-7 flex flex-wrap items-center justify-center gap-3">
              <ProgressLink href="/app" className={BTN}>
                Open the app
              </ProgressLink>
            </div>
            <p className="hero-in hero-in-3 mt-5 text-sm text-[#1f3443]">
              No wallet?{" "}
              <ProgressLink
                href={`/app?vault=${DEMO_VAULT}`}
                className="font-medium underline underline-offset-2 hover:text-ink"
              >
                Open the demo vault read-only
              </ProgressLink>
            </p>
          </div>

          <div className="hero-in hero-in-4 relative mt-10 flex justify-center px-5 pb-12 lg:mt-12 lg:pb-16">
            <div className="hill top-[42%]" aria-hidden="true" />
            {/* Plane circling the device on a dashed route */}
            <svg
              className="flight pointer-events-none absolute left-1/2 top-1/2 h-[390px] w-[min(94vw,640px)] -translate-x-1/2 -translate-y-1/2 sm:h-[444px]"
              viewBox="0 0 600 444"
              fill="none"
              aria-hidden="true"
            >
              <path
                d={ORBIT_PATH}
                stroke="rgba(255,255,255,0.75)"
                strokeWidth="2"
                strokeDasharray="2 11"
                strokeLinecap="round"
              />
              <g>
                <path
                  d="M0 0 L26 8.5 L0 17 L6.5 8.5 Z"
                  fill="#fff"
                  stroke="#f26a1b"
                  strokeWidth="1.8"
                  strokeLinejoin="round"
                />
                <animateMotion dur="19s" repeatCount="indefinite" rotate="auto" path={ORBIT_PATH} />
              </g>
            </svg>
            <Device />
          </div>
        </section>

        {/* Scrolling rule band */}
        <MarqueeTicker items={TICKER} />

        {/* Real testnet proofs */}
        <ProofStrip />

        {/* Demo video */}
        <section id="demo" className="mx-auto max-w-[1080px] scroll-mt-24 px-5 py-10 sm:py-12">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-xl font-semibold tracking-[-0.03em] sm:text-2xl">Watch the demo</h2>
              <p className="mt-1.5 text-sm leading-relaxed text-body">
                2:34 · narration and music. Live-site screenshots and real testnet fills. Test funds only. USDC on
                testnet has no real value.
              </p>
            </div>
            <a
              href="/demo.mp4"
              className="text-sm font-medium text-info underline decoration-info/30 underline-offset-2 hover:text-ink"
            >
              Open the .mp4 file
            </a>
          </div>
          <div className="mt-5 overflow-hidden rounded-[26px] border border-line bg-ink shadow-[0_28px_44px_-30px_rgb(20_40_60/.6)]">
            <video
              className="block h-auto w-full"
              controls
              preload="metadata"
              playsInline
              poster="/demo.jpg"
              aria-label="Autopilot demo video (Stellar testnet)"
            >
              <source src="/demo.mp4" type="video/mp4" />
              Your browser cannot play this video. Open the .mp4 file link above.
            </video>
          </div>
        </section>

        {/* Order ticket */}
        <section className="mx-auto max-w-[860px] px-5 py-16 sm:py-20">
          <div className="text-center">
            <h2 className="display text-4xl sm:text-[3.25rem]">One rule, checked on every run.</h2>
            <p className="mx-auto mt-4 max-w-xl text-lg leading-relaxed text-body">
              A DCA order is an amount, a schedule and a budget. It lives in your vault contract, not in a
              bot.
            </p>
          </div>

          <div className="relative mx-auto mt-10 max-w-[720px]">
            <div className="rounded-[26px] border border-white/10 bg-[#0d0d0f] p-6 text-left text-[13px] leading-relaxed text-[#d9dbde] shadow-[0_28px_44px_-30px_rgb(20_40_60/.6)] sm:p-7">
              <p className="text-xs text-[#9aa0a6]">Sample DCA order</p>
              <pre className="mono mt-3 overflow-x-auto whitespace-pre-wrap text-[12.5px] leading-6 text-[#e7e9eb] sm:text-[13.5px]">
{`type       recurring buy (DCA)
pair       USDC → XLM
each run   10 USDC
schedule   every 5 minutes
budget     40 USDC total
checked    due time · oracle age · slippage floor · real output`}
              </pre>
            </div>
            <p className="mt-6 text-center text-sm text-quiet">
              The vault checks every run before any swap. USDC on testnet has no real value.
            </p>
          </div>
        </section>

        {/* Wheel panel */}
        <section id="orders" className="scroll-mt-24 px-3 sm:px-5">
          <div className="card-soft mx-auto max-w-[1080px] px-5 py-14 text-center sm:px-10 sm:py-16">
            <h2 className="display text-4xl sm:text-[3.25rem]">Every rule lives in your vault.</h2>
            <p className="mx-auto mt-4 max-w-lg text-lg leading-relaxed text-body">
              Pick a rule. The vault enforces it on-chain.
            </p>

            <div className="mt-8">
              <RulePicker />
            </div>
          </div>
        </section>

        {/* Enforcement */}
        <section className="mx-auto max-w-[1080px] px-5 py-16 sm:py-20">
          <div className="grid gap-10 lg:grid-cols-[1fr_1fr] lg:items-center">
            <div>
              <h2 className="display text-4xl sm:text-[3.25rem]">The vault checks before funds move.</h2>
              <p className="mt-4 max-w-lg text-lg leading-relaxed text-body">
                The keeper passes only an order ID, a minimum output and the swap route. It cannot pick the
                recipient, token or amount. The vault owns all of that.
              </p>

              <div className="mt-8 flex flex-col items-center gap-2 rounded-[28px] border border-line bg-canvas p-5 text-center sm:p-6">
                <span className="rounded-full border border-line bg-card px-4 py-2 font-mono text-xs font-medium text-body">
                  keeper calls execute(order_id, min_out, route)
                </span>
                <svg width="16" height="22" viewBox="0 0 16 22" fill="none" aria-hidden="true">
                  <path d="M8 1v17m0 0-5-5m5 5 5-5" stroke="#64696f" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <span className="rounded-full bg-ink px-5 py-2.5 font-mono text-xs font-medium text-on-ink">
                  vault contract rechecks everything
                </span>
                <svg width="16" height="22" viewBox="0 0 16 22" fill="none" aria-hidden="true">
                  <path d="M8 1v17m0 0-5-5m5 5 5-5" stroke="#64696f" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <span className="rounded-full border border-line bg-card px-4 py-2 font-mono text-xs font-medium text-body">
                  Aquarius router swaps XLM ⇄ USDC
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
            <h2 className="display max-w-2xl text-4xl sm:text-[3.25rem]">How it works</h2>
            <div className="mt-10 grid gap-8 md:grid-cols-3 md:gap-6">
              {STEPS.map((step) => (
                <div key={step.n}>
                  <span className="flex h-9 w-9 items-center justify-center rounded-full bg-ink text-sm font-semibold text-on-ink">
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
          <h2 className="display text-4xl sm:text-[3.25rem]">Questions</h2>

          <div className="mt-8 space-y-2.5">
            {FAQ.map((item, i) => (
              <details
                key={item.q}
                open={i === 0}
                className="faq-item rounded-[20px] bg-canvas px-5 py-4 transition-colors open:border open:border-line open:bg-card open:shadow-[0_16px_36px_-28px_rgb(20_40_60/.4)]"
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
                Testnet only. Test funds only. USDC on testnet has no real value.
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
          <div className="flex flex-wrap items-center gap-4 text-sm text-quiet">
            <ProgressLink href="/keepers" className="text-info underline underline-offset-2">
              Keeper guide and fees
            </ProgressLink>
            <span>Stellar Hacks: Full Orbit · MIT License</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
