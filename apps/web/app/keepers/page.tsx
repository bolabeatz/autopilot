import Link from "next/link";
import NetworkBadge from "@/components/NetworkBadge";
import ProgressLink from "@/components/ProgressLink";
import SiteHeader from "@/components/SiteHeader";
import { formatUnits, shortAddr, shortHash, timeText, TX_EXPLORER } from "@/lib/format";
import {
  keeperKind,
  keeperLabel,
  loadKeeperDashboard,
  type KeeperDashboard,
  type KeeperFill,
  type KeeperStats,
} from "@/lib/keepers";
import { BTN, BTN_GHOST, CARD } from "@/lib/ui";

export const dynamic = "force-dynamic";

const GUIDE_LINK = "https://github.com/bolabeatz/autopilot/blob/main/docs/keeper-operators.md";
const FEE_MODEL_LINK = "https://github.com/bolabeatz/autopilot/blob/main/docs/fee-model.md";

function tokenCode(token: string, xlm: string, usdc: string): string {
  if (token === xlm) return "XLM";
  if (token === usdc) return "USDC";
  return "token";
}

function pairText(fill: KeeperFill, xlm: string, usdc: string): string {
  const inCode = tokenCode(fill.tokenIn, xlm, usdc);
  const outCode = tokenCode(fill.tokenOut, xlm, usdc);
  return `${inCode} → ${outCode}`;
}

function feeText(fill: KeeperFill, xlm: string, usdc: string): string {
  return `${formatUnits(fill.fee, 7, 7)} ${tokenCode(fill.tokenOut, xlm, usdc)}`;
}

function amountText(raw: bigint, token: string, xlm: string, usdc: string): string {
  return `${formatUnits(raw, 7, 4)} ${tokenCode(token, xlm, usdc)}`;
}

function keeperPill(kind: "host" | "project" | "other"): string {
  if (kind === "project") return "pill pill-good";
  if (kind === "host") return "pill pill-info";
  return "pill pill-neutral";
}

function KeeperRow({
  row,
  fills,
  xlm,
  usdc,
}: {
  row: KeeperStats;
  fills: KeeperFill[];
  xlm: string;
  usdc: string;
}) {
  const latest = fills.find((f) => (f.keeper ?? "none") === (row.address ?? "none"));
  return (
    <tr className="align-top">
      <td className="px-3.5 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className={keeperPill(row.kind)}>{row.label}</span>
        </div>
        {row.address ? (
          <a
            className="mono mt-1.5 block text-xs text-info underline decoration-info/30 underline-offset-2 hover:decoration-info"
            href={`https://stellar.expert/explorer/testnet/account/${row.address}`}
            target="_blank"
            rel="noreferrer"
            title={row.address}
          >
            {shortAddr(row.address, 6, 6)}
          </a>
        ) : (
          <span className="mt-1.5 block text-xs text-quiet">Signer not read</span>
        )}
      </td>
      <td className="mono num px-3.5 py-3 text-xs">{row.fills}</td>
      <td className="mono num px-3.5 py-3 text-xs">{formatUnits(row.feesXlm, 7, 7)} XLM</td>
      <td className="mono num px-3.5 py-3 text-xs">{formatUnits(row.feesUsdc, 7, 7)} USDC</td>
      <td className="mono num px-3.5 py-3 text-xs">{formatUnits(row.networkXlm, 7, 7)} XLM</td>
      <td className="mono px-3.5 py-3 text-xs">
        {latest ? (
          <a
            className="text-info underline decoration-info/30 underline-offset-2 hover:decoration-info"
            href={`${TX_EXPLORER}${latest.txHash}`}
            target="_blank"
            rel="noreferrer"
            title={latest.txHash}
          >
            {shortHash(latest.txHash)}
          </a>
        ) : (
          <span className="text-quiet">—</span>
        )}
      </td>
    </tr>
  );
}

function DashboardBody({ data }: { data: KeeperDashboard }) {
  const xlm = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
  const usdc = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
  const projectKeys = data.keepers.filter((k) => k.kind === "project");
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className={`${CARD} p-5`}>
          <p className="label text-quiet">Fills in event window</p>
          <p className="num mt-2 text-4xl font-semibold tracking-[-0.04em]">{data.totalFills}</p>
          <p className="mt-2 text-xs leading-relaxed text-quiet">
            {data.vaultCount} vaults · ledgers {data.windowStartLedger}–{data.latestLedger}
          </p>
        </div>
        <div className={`${CARD} p-5`}>
          <p className="label text-quiet">Project-run testnet keys</p>
          <p className="num mt-2 text-4xl font-semibold tracking-[-0.04em]">{data.projectKeys}</p>
          <p className="mt-2 text-xs leading-relaxed text-quiet">
            {data.projectFills} fills signed by two separate project testnet keys, not the Railway
            host key. These keys are not outside keepers.
          </p>
        </div>
        <div className={`${CARD} p-5`}>
          <p className="label text-quiet">Keeper fees paid out</p>
          <p className="num mt-2 text-3xl font-semibold tracking-[-0.04em]">
            {formatUnits(data.totalFeesXlm, 7, 7)} XLM
          </p>
          <p className="num mt-1 text-lg font-semibold tracking-[-0.03em]">
            {formatUnits(data.totalFeesUsdc, 7, 7)} USDC
          </p>
          <p className="mt-2 text-xs leading-relaxed text-quiet">Testnet assets only. No real value.</p>
        </div>
        <div className={`${CARD} p-5`}>
          <p className="label text-quiet">Fee rate</p>
          <p className="num mt-2 text-4xl font-semibold tracking-[-0.04em]">25 bps</p>
          <p className="mt-2 text-xs leading-relaxed text-quiet">
            0.25% of swap output, paid in the output token. Fixed at factory deploy.
          </p>
        </div>
      </div>

      {projectKeys.length > 0 ? (
        <div className="mt-4 rounded-[20px] border border-line bg-good-wash px-5 py-4 text-sm leading-relaxed text-body">
          <span className="font-semibold text-ink">Proof of separate keeper keys.</span>{" "}
          {projectKeys.map((k) => (
            <span key={k.address ?? k.label}>
              {k.label} ({shortAddr(k.address ?? "", 6, 6)}) signed {k.fills}{" "}
              {k.fills === 1 ? "fill" : "fills"} and earned {formatUnits(k.feesXlm, 7, 7)} XLM
              {k.feesUsdc > 0n ? ` + ${formatUnits(k.feesUsdc, 7, 7)} USDC` : ""}.{" "}
            </span>
          ))}
          The project runs both testnet keys. They use separate keys, `DATA_DIR`, and network fees.
          They are not outside keepers. The vault pays the fee to the address the signer names as
          `fee_to`.
        </div>
      ) : null}

      <section className={`${CARD} mt-4`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="display text-3xl">Keeper fees</h2>
          <span className="pill pill-neutral">Read from chain events and Horizon</span>
        </div>
        <p className="mt-3 text-sm leading-relaxed text-body">
          Fees come from the vault&apos;s `order_executed` event. The signer is the transaction source
          account from Horizon. Network fees are paid in XLM by that signer and are not income.
          Scanned {timeText(data.scannedAt)}.
        </p>
        <div className="mt-5 overflow-x-auto rounded-[18px] border border-line">
          <table className="w-full min-w-[980px] text-left text-sm">
            <thead className="border-b border-line bg-canvas">
              <tr>
                <th className="label px-3.5 py-3 text-quiet">Keeper / signer</th>
                <th className="label px-3.5 py-3 text-quiet">Fills</th>
                <th className="label px-3.5 py-3 text-quiet">Fees in XLM</th>
                <th className="label px-3.5 py-3 text-quiet">Fees in USDC</th>
                <th className="label px-3.5 py-3 text-quiet">Network fees</th>
                <th className="label px-3.5 py-3 text-quiet">Latest fill</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line bg-card">
              {data.keepers.map((row) => (
                <KeeperRow
                  key={row.address ?? "none"}
                  row={row}
                  fills={data.fills}
                  xlm={xlm}
                  usdc={usdc}
                />
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className={`${CARD} mt-4`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="display text-3xl">Recent fills</h2>
          <span className="pill pill-neutral">Newest first</span>
        </div>
        <p className="mt-3 text-sm leading-relaxed text-body">
          Every fill below is on Stellar testnet. USDC has no real value. Fees are paid from the
          swap output, so the owner still receives at least the oracle floor after the fee.
        </p>
        <div className="mt-5 overflow-x-auto rounded-[18px] border border-line">
          <table className="w-full min-w-[1080px] text-left text-sm">
            <thead className="border-b border-line bg-canvas">
              <tr>
                <th className="label px-3.5 py-3 text-quiet">Time (UTC)</th>
                <th className="label px-3.5 py-3 text-quiet">Keeper</th>
                <th className="label px-3.5 py-3 text-quiet">Order</th>
                <th className="label px-3.5 py-3 text-quiet">Pair</th>
                <th className="label px-3.5 py-3 text-quiet">In</th>
                <th className="label px-3.5 py-3 text-quiet">Net out</th>
                <th className="label px-3.5 py-3 text-quiet">Keeper fee</th>
                <th className="label px-3.5 py-3 text-quiet">Network fee</th>
                <th className="label px-3.5 py-3 text-quiet">Tx</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line bg-card">
              {data.fills.map((fill) => {
                const kind = keeperKind(fill.keeper);
                return (
                  <tr key={`${fill.txHash}:${fill.orderId}`} className="align-top">
                    <td className="mono whitespace-nowrap px-3.5 py-3 text-xs">{timeText(fill.at)}</td>
                    <td className="px-3.5 py-3 text-xs">
                      <span className={keeperPill(kind)}>{keeperLabel(fill.keeper)}</span>
                      {fill.keeper ? (
                        <span className="mono mt-1 block text-quiet">{shortAddr(fill.keeper, 4, 4)}</span>
                      ) : null}
                    </td>
                    <td className="mono px-3.5 py-3 text-xs">#{fill.orderId.toString()}</td>
                    <td className="px-3.5 py-3 text-xs">{pairText(fill, xlm, usdc)}</td>
                    <td className="mono num px-3.5 py-3 text-xs">
                      {amountText(fill.amountIn, fill.tokenIn, xlm, usdc)}
                    </td>
                    <td className="mono num px-3.5 py-3 text-xs">
                      {amountText(fill.amountOut, fill.tokenOut, xlm, usdc)}
                    </td>
                    <td className="mono num px-3.5 py-3 text-xs">{feeText(fill, xlm, usdc)}</td>
                    <td className="mono num px-3.5 py-3 text-xs">
                      {fill.networkFee ? `${formatUnits(fill.networkFee, 7, 7)} XLM` : "—"}
                    </td>
                    <td className="mono px-3.5 py-3 text-xs">
                      <a
                        className="text-info underline decoration-info/30 underline-offset-2 hover:decoration-info"
                        href={`${TX_EXPLORER}${fill.txHash}`}
                        target="_blank"
                        rel="noreferrer"
                        title={fill.txHash}
                      >
                        {shortHash(fill.txHash)}
                      </a>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

export default async function KeepersPage() {
  let data: KeeperDashboard | null = null;
  let error: string | null = null;
  try {
    data = await loadKeeperDashboard();
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }

  const xlm = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
  const usdc = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";

  return (
    <div className="min-h-screen bg-page">
      <NetworkBadge />
      <SiteHeader>
        <nav className="flex items-center gap-5 pr-1 text-[0.9375rem] font-medium">
          <Link href="/" className="hidden text-body transition-colors hover:text-ink md:inline">
            Home
          </Link>
          <Link href="/keepers" className="hidden text-ink underline underline-offset-4 md:inline">
            Keepers
          </Link>
          <ProgressLink href="/app" className={BTN}>
            Open the app
          </ProgressLink>
        </nav>
      </SiteHeader>

      <main id="main-content" className="mx-auto max-w-[1120px] px-5 pb-20 pt-10 sm:pt-14">
        <p className="label text-info">Open keeper network · Stellar testnet</p>
        <h1 className="display mt-3 max-w-3xl text-5xl sm:text-6xl">
          Run a keeper. Earn the fee.
        </h1>
        <p className="mt-5 max-w-2xl text-lg leading-relaxed text-body">
          Autopilot has no keeper allowlist. Any funded testnet account can call `execute` when a
          rule is due or a trigger fires. The vault checks the rule and pays the 25 bps fee to the
          address you name. This page shows live fills and fees, then shows you how to join.
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <a href="#guide" className={BTN}>
            Read the keeper guide
          </a>
          <a href={GUIDE_LINK} className={BTN_GHOST} target="_blank" rel="noreferrer">
            Full guide on GitHub
          </a>
        </div>

        <div className="mt-10">
          {data ? (
            <DashboardBody data={data} />
          ) : (
            <div className={`${CARD} p-5`}>
              <p className="font-semibold">Live fee data is not available right now.</p>
              <p className="mt-2 text-sm text-body">
                The page could not read the chain: {error ?? "unknown error"}. The guide below still
                works.
              </p>
            </div>
          )}
        </div>

        <section id="guide" className={`${CARD} mt-6 scroll-mt-24 p-5 sm:p-8`}>
          <p className="label text-info">Keeper guide</p>
          <h2 className="display mt-2 text-4xl">Start with your own key</h2>
          <p className="mt-3 max-w-2xl text-sm leading-relaxed text-body">
            You need Node.js 22.12 or later, this repo, and your own funded Stellar testnet account.
            Keep your secret in `.env` or your environment. Never share it.
          </p>

          <div className="mt-6 grid gap-6 lg:grid-cols-[1.1fr_0.9fr]">
            <div>
              <h3 className="text-base font-semibold">1. Clone and install</h3>
              <pre className="mono mt-2 overflow-x-auto rounded-[18px] bg-canvas p-4 text-xs leading-6">
{`git clone https://github.com/bolabeatz/autopilot.git
cd autopilot
npm install
cp .env.example .env`}
              </pre>

              <h3 className="mt-6 text-base font-semibold">2. Add your testnet key and own cache</h3>
              <p className="mt-1 text-sm leading-relaxed text-body">
                Set `KEEPER_SECRET` in `.env` to your own testnet secret (`S...`). Set a separate
                `DATA_DIR` so your cache does not mix with another keeper. Fund the account with
                Friendbot or a testnet wallet.
              </p>
              <pre className="mono mt-2 overflow-x-auto rounded-[18px] bg-canvas p-4 text-xs leading-6">
{`KEEPER_SECRET=S...your-testnet-key...
DATA_DIR=./data-keeper2
KEEPER_INTERVAL_MS=15000
DEMO_MAX_ORDER_XLM=1000`}
              </pre>

              <h3 className="mt-6 text-base font-semibold">3. Add a USDC trustline, then start</h3>
              <p className="mt-1 text-sm leading-relaxed text-body">
                Add a testnet USDC trustline to your keeper account for issuer{" "}
                <span className="mono break-all">GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5</span>.
                Without it, sell-XLM fills fail when the vault sends your fee in USDC.
              </p>
              <pre className="mono mt-2 overflow-x-auto rounded-[18px] bg-canvas p-4 text-xs leading-6">
{`npm run keeper
# optional: dry run
KEEPER_DRY_RUN=1 npm run keeper`}
              </pre>
            </div>

            <div>
              <div className="rounded-[20px] border border-line bg-canvas p-4">
                <h3 className="text-base font-semibold">What the keeper does</h3>
                <ul className="mt-2 space-y-2 text-sm leading-relaxed text-body">
                  <li>· Reads vaults from the factory and watches active orders.</li>
                  <li>· Reads the oracle price and a fresh Aquarius quote.</li>
                  <li>· Calls `execute(fee_to, order_id, min_out, route)` with `fee_to` set to its own public key.</li>
                  <li>· Pays the Stellar network fee in XLM. The vault pays the 25 bps keeper fee in the output token.</li>
                  <li>· Logs waiting and failed tries in your own store. The chain stays the source of truth.</li>
                </ul>
              </div>

              <div className="mt-4 rounded-[20px] border border-line bg-canvas p-4">
                <h3 className="text-base font-semibold">Run the monitor</h3>
                <pre className="mono mt-2 overflow-x-auto rounded-[14px] bg-card p-3 text-xs leading-6">
{`DATA_DIR=./data-keeper2 npm run monitor
ALERT_WEBHOOK_URL=https://... DATA_DIR=./data-keeper2 npm run monitor`}
                </pre>
                <p className="mt-2 text-sm leading-relaxed text-body">
                  The monitor exits 1 on a missed fill, a stuck pending tx, or a stale keeper. The
                  webhook URL is a secret. Keep it only in your environment.
                </p>
              </div>

              <div className="mt-4 rounded-[20px] border border-warn bg-warn-wash p-4">
                <h3 className="text-base font-semibold text-ink">Limits</h3>
                <ul className="mt-2 space-y-2 text-sm leading-relaxed text-body">
                  <li>· Testnet only. Testnet USDC has no real value. Fees are not revenue.</li>
                  <li>· No audit yet. Run at your own risk and use small balances.</li>
                  <li>· Keepers may race for the same order. Only the first valid fill is paid. Failed attempts still cost network fees.</li>
                  <li>· The fee is fixed at 25 bps by the factory. There is no registry or leaderboard.</li>
                </ul>
              </div>
            </div>
          </div>

          <p className="mt-6 text-sm text-quiet">
            Read more:{" "}
            <a className={BTN_GHOST} href={GUIDE_LINK} target="_blank" rel="noreferrer">
              Keeper operator guide
            </a>{" "}
            <a className={BTN_GHOST} href={FEE_MODEL_LINK} target="_blank" rel="noreferrer">
              Fee model
            </a>
          </p>
        </section>

        <section id="keeper-key-proof" className={`${CARD} mt-6 scroll-mt-24 p-5 sm:p-8`}>
          <p className="label text-info">Testnet proof</p>
          <h2 className="display mt-2 text-4xl">Two project-run testnet keys</h2>
          <p className="mt-3 max-w-3xl text-sm leading-relaxed text-body">
            The project ran two separate testnet keeper keys, each with its own key and cache. Each
            fill below is a real Stellar testnet transaction. These are project-run testnet keys, not
            outside keepers. Fees are testnet assets only. Owner and keeper balances were read from
            the token contracts to check the fee path.
          </p>
          <div className="mt-5 grid gap-4 md:grid-cols-2">
            <div className="rounded-[20px] border border-line bg-canvas p-4">
              <p className="font-semibold">Project testnet key 2</p>
              <p className="mono mt-1 break-all text-xs text-quiet">
                GCXM2DAD32ONLW7OQAFHCB4MIAD6T4IMQKLEZXQT3KZQOMUULNKUNL6B
              </p>
              <p className="mt-3 text-sm leading-relaxed text-body">
                1 fill on 2026-12-30: DCA 10 USDC → XLM, order #1 on vault `CDERIP…DDOF`.
              </p>
              <p className="mt-2 text-sm">
                Keeper fee: <span className="mono">0.3375009 XLM</span>
              </p>
              <p className="mt-1 text-sm">
                Network fee: <span className="mono">0.0108098 XLM</span>
              </p>
              <a
                className="mono mt-2 inline-block text-xs text-info underline underline-offset-2"
                href={`${TX_EXPLORER}336cfe39a48c6e89b361cf50bcedddd918c7f7db38cd488594c8ad3ccac4393a`}
                target="_blank"
                rel="noreferrer"
              >
                336cfe39…393a
              </a>
            </div>
            <div className="rounded-[20px] border border-line bg-canvas p-4">
              <p className="font-semibold">Project testnet key 3</p>
              <p className="mono mt-1 break-all text-xs text-quiet">
                GB23QFKBSYW5XVL7O74V4IMHLCNEFF5BUJMZGXU7SSXZMQ73TX5OM3SZ
              </p>
              <p className="mt-3 text-sm leading-relaxed text-body">
                4 fills on 2026-12-30: DCA buy, buy-the-dip, limit sell, stop-loss. Full e2e pass.
              </p>
              <p className="mt-2 text-sm">
                Keeper fees: <span className="mono">0.4862007 XLM + 0.0412265 USDC</span>
              </p>
              <p className="mt-1 text-sm">
                Network fees: <span className="mono">0.0267491 XLM</span>
              </p>
              <a
                className="mono mt-2 inline-block text-xs text-info underline underline-offset-2"
                href={`${TX_EXPLORER}2fd232657457c4692954ed83691438aebd32c5c0c2abad0b5f22691f1ea2e175`}
                target="_blank"
                rel="noreferrer"
              >
                2fd23265…e175
              </a>
            </div>
          </div>
          <p className="mt-4 text-xs leading-relaxed text-quiet">
            Live totals: XLM fees are shown above. The table uses the same on-chain event data and
            updates at most once per minute. Expected values for keeper 2 and keeper 3: 3,375,009
            raw XLM and 2,437,972 + 2,424,035 raw XLM + 226,604 + 185,661 raw USDC. Token contracts
            at {shortAddr(xlm, 6, 4)} (XLM) and {shortAddr(usdc, 6, 4)} (USDC).
          </p>
        </section>

        <footer className="mt-10 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-6 text-sm text-quiet">
          <p>Autopilot · Stellar testnet only · Test funds only.</p>
          <div className="flex gap-4">
            <Link href="/" className="text-info underline underline-offset-2">
              Home
            </Link>
            <ProgressLink href="/app" className="text-info underline underline-offset-2">
              Open the app
            </ProgressLink>
          </div>
        </footer>
      </main>
    </div>
  );
}
