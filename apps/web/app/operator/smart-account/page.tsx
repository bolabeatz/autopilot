import Link from "next/link";
import type { SmartAccountTickRow } from "@autopilot/keeper/db";
import NetworkBadge from "@/components/NetworkBadge";
import SiteHeader from "@/components/SiteHeader";
import { shortHash, timeText, TX_EXPLORER } from "@/lib/format";
import { errorMessage, getDb } from "@/lib/server";
import {
  DEFAULT_SMART_ACCOUNT_TICKS_LIMIT,
  formatSmartAccountAmount,
  loadSmartAccountTicks,
  parseSmartAccountTicksQuery,
  type SmartAccountTicksQuery,
} from "@/lib/smart-account-ticks";
import { BTN_GHOST, BTN_SM, CARD, INPUT } from "@/lib/ui";

export const dynamic = "force-dynamic";

function paramText(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

function HashLink({ hash }: { hash: string | null }) {
  if (!hash) return <span className="text-quiet">—</span>;
  return (
    <a
      className="mono text-info underline decoration-info/30 underline-offset-2 hover:decoration-info"
      href={`${TX_EXPLORER}${hash}`}
      target="_blank"
      rel="noreferrer"
      title={hash}
    >
      {shortHash(hash)}
    </a>
  );
}

function TickRow({ row }: { row: SmartAccountTickRow }) {
  return (
    <tr className="align-top">
      <td className="mono whitespace-nowrap px-3.5 py-3 text-xs">{timeText(row.at)}</td>
      <td className="px-3.5 py-3 text-xs">
        <span className="pill pill-neutral">{row.action}</span>
      </td>
      <td className="mono px-3.5 py-3 text-xs">{row.reason ?? "—"}</td>
      <td className="px-3.5 py-3 text-xs">
        <HashLink hash={row.swap_hash} />
      </td>
      <td className="px-3.5 py-3 text-xs">
        <HashLink hash={row.fee_hash} />
      </td>
      <td className="mono num px-3.5 py-3 text-xs">{formatSmartAccountAmount(row.min_out)}</td>
      <td className="mono num px-3.5 py-3 text-xs">{formatSmartAccountAmount(row.fee_amount)}</td>
    </tr>
  );
}

export default async function SmartAccountOperatorPage({
  searchParams,
}: {
  searchParams: Promise<{ policy?: string | string[]; limit?: string | string[] }>;
}) {
  const params = await searchParams;
  let query: SmartAccountTicksQuery | null = null;
  let rows: SmartAccountTickRow[] = [];
  let error: string | null = null;
  try {
    query = parseSmartAccountTicksQuery(params);
    if (query.policy) {
      rows = await loadSmartAccountTicks(await getDb(), query.policy, query.limit);
    }
  } catch (err) {
    error = errorMessage(err);
  }

  const policyInput = paramText(params.policy) || query?.policy || "";
  const limitInput = paramText(params.limit) || String(query?.limit ?? DEFAULT_SMART_ACCOUNT_TICKS_LIMIT);

  return (
    <div className="min-h-screen bg-page">
      <NetworkBadge />
      <SiteHeader>
        <nav className="flex items-center gap-5 pr-1 text-[0.9375rem] font-medium">
          <Link href="/" className="hidden text-body transition-colors hover:text-ink md:inline">
            Home
          </Link>
          <Link href="/keepers" className="hidden text-body transition-colors hover:text-ink md:inline">
            Keepers
          </Link>
          <Link href="/app" className="text-ink underline underline-offset-4">
            Open the app
          </Link>
        </nav>
      </SiteHeader>

      <main id="main-content" className="mx-auto max-w-[1120px] px-5 pb-20 pt-10 sm:pt-14">
        <p className="label text-info">Operator view · Stellar testnet</p>
        <h1 className="display mt-3 max-w-3xl text-5xl sm:text-6xl">Smart-account ticks</h1>
        <p className="mt-5 max-w-2xl text-lg leading-relaxed text-body">
          Recent rows from the keeper store. This view is read-only and testnet-only. It shows the
          action, reason, swap hash, fee hash and stored amounts for one policy, newest first.
        </p>

        <form method="get" className={`${CARD} mt-6 flex flex-wrap items-end gap-3`}>
          <label className="min-w-[280px] flex-1 text-sm">
            <span className="label text-quiet">Policy contract</span>
            <input
              name="policy"
              defaultValue={policyInput}
              placeholder="C... policy contract address"
              className={`${INPUT} mono mt-2 w-full`}
            />
          </label>
          <label className="w-28 text-sm">
            <span className="label text-quiet">Rows</span>
            <input
              name="limit"
              type="number"
              min={1}
              max={100}
              defaultValue={limitInput}
              className={`${INPUT} mt-2 w-full`}
            />
          </label>
          <button type="submit" className={BTN_SM}>
            Show rows
          </button>
        </form>

        {error ? (
          <div className={`${CARD} mt-4`}>
            <p className="font-semibold">Could not load tick rows.</p>
            <p className="mt-2 text-sm text-body">{error}</p>
          </div>
        ) : !query?.policy ? (
          <div className={`${CARD} mt-4`}>
            <p className="font-semibold">Choose a policy contract.</p>
            <p className="mt-2 text-sm text-body">
              Enter a policy address above, or set <span className="mono">SMART_ACCOUNT_POLICY</span>{" "}
              for this web service.
            </p>
          </div>
        ) : (
          <section className={`${CARD} mt-4`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="display text-3xl">Recent smart-account tick rows</h2>
                <p className="mono mt-2 break-all text-xs text-quiet">Policy {query.policy}</p>
              </div>
              <span className="pill pill-neutral">Newest first · {rows.length} row(s)</span>
            </div>
            <p className="mt-3 text-sm leading-relaxed text-body">
              Amounts are in token units with 7 decimals. Swap and fee hashes link to the Stellar
              testnet explorer. No funds move from this page.
            </p>
            {rows.length === 0 ? (
              <p className="mt-5 text-sm text-body">
                No tick rows are saved for this policy yet. Rows appear after the keeper runs the
                smart-account pass with <span className="mono">SMART_ACCOUNT_TICK_ENABLED=1</span>.
              </p>
            ) : (
              <div className="mt-5 overflow-x-auto rounded-[18px] border border-line">
                <table className="w-full min-w-[980px] text-left text-sm">
                  <thead className="border-b border-line bg-canvas">
                    <tr>
                      <th className="label px-3.5 py-3 text-quiet">Time (UTC)</th>
                      <th className="label px-3.5 py-3 text-quiet">Action</th>
                      <th className="label px-3.5 py-3 text-quiet">Reason</th>
                      <th className="label px-3.5 py-3 text-quiet">Swap hash</th>
                      <th className="label px-3.5 py-3 text-quiet">Fee hash</th>
                      <th className="label px-3.5 py-3 text-quiet">Min out</th>
                      <th className="label px-3.5 py-3 text-quiet">Fee amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line bg-card">
                    {rows.map((row, index) => (
                      <TickRow key={`${row.at}:${row.action}:${row.swap_hash ?? ""}:${row.fee_hash ?? ""}:${index}`} row={row} />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        <footer className="mt-10 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-6 text-sm text-quiet">
          <p>Autopilot · Stellar testnet only · Test funds only.</p>
          <div className="flex gap-4">
            <Link href="/" className="text-info underline underline-offset-2">
              Home
            </Link>
            <Link href="/keepers" className="text-info underline underline-offset-2">
              Keepers
            </Link>
            <a className={BTN_GHOST} href="/api/health">
              Health
            </a>
          </div>
        </footer>
      </main>
    </div>
  );
}
