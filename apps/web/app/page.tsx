import ProgressLink from "@/components/ProgressLink";
import NetworkBadge from "@/components/NetworkBadge";
import SiteHeader from "@/components/SiteHeader";
import { BTN, BTN_GHOST } from "@/lib/ui";

const TICKER = [
  "Chain enforces the rule",
  "Keeper holds no funds",
  "Stellar testnet only",
  "TUSDC is a test token",
];

const TICKET_ROWS = [
  ["Type", "Recurring buy (DCA)"],
  ["Pair", "TUSDC → XLM"],
  ["Each run", "10 TUSDC"],
  ["Schedule", "Every 5 minutes"],
  ["Checked", "Due time · Oracle age · Min out"],
];

const STEPS = [
  {
    n: "01",
    title: "Create your vault",
    body: "Connect a testnet wallet. The factory deploys a vault contract that belongs to you. Deposit XLM and TUSDC.",
  },
  {
    n: "02",
    title: "Sign your rule",
    body: "Pick an order type, amount, schedule or target price. The rule is stored on-chain. Nothing to watch.",
  },
  {
    n: "03",
    title: "The keeper fills it",
    body: "Any address can call execute. The vault rechecks the rule, oracle price, slippage floor and real output. One failed check reverts the whole transaction.",
  },
];

const ORDER_TYPES = [
  {
    n: "01",
    tag: "DCA",
    title: "Recurring buy or sell",
    body: "Fixed amount on a fixed interval. Total budget limits the order. The first run is one interval after you sign.",
  },
  {
    n: "02",
    tag: "Above",
    title: "Limit sell",
    body: "Sell XLM when the Reflector oracle price is at or above your target. One-shot, with optional expiry.",
  },
  {
    n: "03",
    tag: "Below",
    title: "Stop-loss",
    body: "Sell XLM when the Reflector oracle price is at or below your target. One-shot, with optional expiry.",
  },
  {
    n: "04",
    tag: "Dip",
    title: "Buy-the-dip",
    body: "Spend TUSDC to buy XLM when the oracle price falls to your target. One-shot, with optional expiry.",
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

export default function HomePage() {
  return (
    <div className="min-h-screen">
      <NetworkBadge />
      <SiteHeader>
        <nav className="flex items-center gap-4 sm:gap-6">
          <a href="#how-it-works" className="nb-label hidden hover:underline sm:inline">
            How it works
          </a>
          <a href="#orders" className="nb-label hidden hover:underline sm:inline">
            Orders
          </a>
          <a href="#faq" className="nb-label hidden hover:underline sm:inline">
            FAQ
          </a>
          <ProgressLink href="/app" className={BTN}>
            Open app →
          </ProgressLink>
        </nav>
      </SiteHeader>

      <main>
        {/* Hero */}
        <section className="mx-auto grid max-w-6xl gap-12 px-4 pb-14 pt-12 sm:px-6 lg:grid-cols-[1.15fr_0.85fr] lg:items-center lg:pb-20 lg:pt-16">
          <div>
            <p className="nb-label inline-flex border-2 border-ink bg-cream px-2.5 py-1">
              Set-and-forget orders on Stellar
            </p>
            <h1 className="display mt-5 text-5xl sm:text-6xl lg:text-7xl">
              Set the rule.
              <br />
              The chain does the rest.
            </h1>
            <p className="mt-6 max-w-xl text-lg leading-relaxed text-ink/80">
              Autopilot runs recurring buys, limit sells, stop-loss and buy-the-dip for XLM. Sign your rule
              once. An open keeper executes it. Your vault contract checks every condition before funds move.
            </p>
            <div className="mt-7 flex flex-wrap gap-3">
              <ProgressLink href="/app" className={BTN}>
                Open the app →
              </ProgressLink>
              <a href="#how-it-works" className={BTN_GHOST}>
                How it works
              </a>
            </div>
            <p className="nb-label mt-5 text-muted">
              No wallet? View a vault read-only at /app?vault=&lt;C...&gt;
            </p>
          </div>

          {/* Order ticket */}
          <div className="relative mx-auto w-full max-w-md">
            <div className="absolute -right-3 -top-3 hidden h-full w-full border-2 border-ink bg-ticket sm:block" aria-hidden="true" />
            <div className="relative border-2 border-ink bg-cream shadow-[5px_5px_0_var(--ink)]">
              <div className="flex items-center justify-between border-b-2 border-ink bg-ticket px-4 py-2.5">
                <span className="nb-label">Order ticket</span>
                <span className="nb-label">No. 001</span>
              </div>
              <dl className="px-4 py-2">
                {TICKET_ROWS.map(([label, value]) => (
                  <div
                    key={label}
                    className="flex items-start justify-between gap-4 border-b-2 border-dashed border-ink py-3 last:border-b-0"
                  >
                    <dt className="nb-label text-muted">{label}</dt>
                    <dd className="mono text-right text-sm font-medium">{value}</dd>
                  </div>
                ))}
              </dl>
              <div className="flex items-center justify-between gap-3 border-t-2 border-ink px-4 py-3">
                <span className="mono truncate text-xs text-muted">Vault CBVE…J35D</span>
                <span className="nb-tag nb-tag-dark -rotate-2">Chain enforced</span>
              </div>
            </div>
          </div>
        </section>

        {/* Ticker */}
        <div className="border-y-2 border-ink bg-ink py-3">
          <div className="mx-auto grid max-w-6xl grid-cols-2 gap-x-4 gap-y-2 px-4 text-center sm:flex sm:flex-wrap sm:items-center sm:justify-center sm:gap-x-8 sm:px-6">
            {TICKER.map((item) => (
              <span key={item} className="nb-label text-ticket">
                {item}
              </span>
            ))}
          </div>
        </div>

        <div className="mx-auto max-w-6xl space-y-16 px-4 py-14 sm:px-6 sm:py-16">
          {/* How it works */}
          <section id="how-it-works" className="scroll-mt-24">
            <div className="border-b-2 border-ink pb-4">
              <p className="nb-label text-muted">01 / How it works</p>
              <h2 className="display mt-2 text-4xl sm:text-5xl">Three steps. No bot holds your keys.</h2>
            </div>
            <div className="mt-8 grid gap-5 md:grid-cols-3">
              {STEPS.map((step) => (
                <article key={step.n} className="nb-card p-6">
                  <span className="display inline-flex h-11 w-11 items-center justify-center border-2 border-ink bg-ticket text-lg">
                    {step.n}
                  </span>
                  <h3 className="mt-5 text-2xl font-extrabold tracking-tight">{step.title}</h3>
                  <p className="mt-2 leading-relaxed text-ink/80">{step.body}</p>
                </article>
              ))}
            </div>
          </section>

          {/* Order types */}
          <section id="orders" className="scroll-mt-24">
            <div className="border-b-2 border-ink pb-4">
              <p className="nb-label text-muted">02 / Order types</p>
              <h2 className="display mt-2 text-4xl sm:text-5xl">One vault. Four rules.</h2>
            </div>
            <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
              {ORDER_TYPES.map((order) => (
                <article key={order.n} className="nb-card-flat flex flex-col p-5">
                  <div className="flex items-center justify-between">
                    <span className="nb-label text-muted">{order.n}</span>
                    <span className="nb-tag nb-tag-ticket">{order.tag}</span>
                  </div>
                  <h3 className="mt-4 text-xl font-extrabold tracking-tight">{order.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-ink/80">{order.body}</p>
                </article>
              ))}
            </div>
          </section>

          {/* Enforcement */}
          <section className="nb-card-dark scroll-mt-24 p-7 sm:p-10">
            <div className="grid gap-8 lg:grid-cols-[0.9fr_1.1fr]">
              <div>
                <p className="nb-label text-ticket">03 / Enforcement</p>
                <h2 className="display mt-2 text-4xl text-cream sm:text-5xl">
                  The vault checks.
                  <br />
                  Not the keeper.
                </h2>
                <p className="mt-4 max-w-md leading-relaxed text-cream/75">
                  The keeper passes only an order ID, a minimum output and the swap route. It cannot pick the
                  recipient, token or amount. The vault owns all of that.
                </p>
              </div>
              <ul className="grid gap-x-6 gap-y-5 sm:grid-cols-2">
                {CHECKS.map(([title, body]) => (
                  <li key={title} className="flex gap-3">
                    <span
                      className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center border-2 border-ticket text-xs font-bold text-ticket"
                      aria-hidden="true"
                    >
                      ✓
                    </span>
                    <div>
                      <p className="font-semibold text-cream">{title}</p>
                      <p className="mt-0.5 text-sm leading-relaxed text-cream/70">{body}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          </section>

          {/* FAQ */}
          <section id="faq" className="scroll-mt-24">
            <div className="grid gap-8 lg:grid-cols-[0.6fr_1.4fr]">
              <div>
                <p className="nb-label text-muted">04 / FAQ</p>
                <h2 className="display mt-2 text-4xl sm:text-5xl">Plain answers.</h2>
                <p className="mt-4 max-w-xs leading-relaxed text-ink/80">
                  Testnet limits and rules, without fine print.
                </p>
              </div>
              <div className="nb-card-flat divide-y-2 divide-ink">
                {FAQ.map((item) => (
                  <details key={item.q} className="faq-item">
                    <summary className="flex items-center justify-between gap-4 px-5 py-4">
                      <span className="text-lg font-bold tracking-tight">{item.q}</span>
                      <span className="faq-icon mono flex h-6 w-6 shrink-0 items-center justify-center border-2 border-ink bg-ticket text-base font-semibold" aria-hidden="true">
                        +
                      </span>
                    </summary>
                    <p className="max-w-2xl px-5 pb-5 leading-relaxed text-ink/80">{item.a}</p>
                  </details>
                ))}
              </div>
            </div>
          </section>

          {/* Final call */}
          <section className="nb-card flex flex-col items-start justify-between gap-6 bg-ticket p-7 sm:flex-row sm:items-center sm:p-10">
            <div>
              <h2 className="display text-3xl sm:text-4xl">Start with one small rule.</h2>
              <p className="mt-2 font-medium">
                Testnet only. Test funds only. TUSDC is a test token.
              </p>
            </div>
            <ProgressLink href="/app" className={`${BTN_GHOST} shrink-0`}>
              Open the app →
            </ProgressLink>
          </section>
        </div>
      </main>

      <footer className="border-t-2 border-ink">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-6 sm:px-6">
          <span className="nb-label text-muted">Autopilot · Set-and-forget orders on Stellar</span>
          <span className="nb-label text-muted">Stellar Hacks: Full Orbit · MIT License</span>
        </div>
      </footer>
    </div>
  );
}
