import type { AttemptJson } from "@/lib/serialize";
import { formatUnits, reasonText, shortHash, timeText, TX_EXPLORER } from "@/lib/format";
import { CARD } from "@/lib/ui";

const RESULT_STYLE: Record<string, string> = {
  ok: "nb-tag nb-tag-green",
  waiting: "nb-tag nb-tag-ticket",
  failed: "nb-tag nb-tag-red",
  pending: "nb-tag nb-tag-blue",
};

export default function AttemptsTable({ attempts }: { attempts: AttemptJson[] }) {
  return (
    <section className={CARD}>
      <p className="nb-label text-muted">Keeper log</p>
      <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-2xl font-extrabold tracking-tight">Recent keeper attempts</h2>
        <span className="nb-tag nb-tag-cream">{attempts.length} rows</span>
      </div>
      <p className="mt-1 text-sm text-muted">
        The keeper logs every try. A waiting row means no transaction was sent and no funds moved.
      </p>
      {attempts.length === 0 ? (
        <p className="mt-4 text-sm text-muted">No attempts yet. The keeper writes here on its next tick.</p>
      ) : (
        <div className="mt-4 overflow-x-auto border-2 border-ink">
          <table className="w-full text-left text-sm">
            <thead className="border-b-2 border-ink bg-ink">
              <tr>
                <th className="nb-label px-3 py-2 text-cream">Time (UTC)</th>
                <th className="nb-label px-3 py-2 text-cream">Order</th>
                <th className="nb-label px-3 py-2 text-cream">Result</th>
                <th className="nb-label px-3 py-2 text-cream">Detail</th>
                <th className="nb-label px-3 py-2 text-cream">Amount in</th>
                <th className="nb-label px-3 py-2 text-cream">Amount out</th>
                <th className="nb-label px-3 py-2 text-cream">Tx</th>
              </tr>
            </thead>
            <tbody className="divide-y-2 divide-ink">
              {attempts.map((a, i) => (
                <tr key={`${a.onchainId}-${a.at}-${i}`} className="align-top bg-cream">
                  <td className="mono whitespace-nowrap px-3 py-2 text-xs">{timeText(a.at)}</td>
                  <td className="mono px-3 py-2 text-xs">#{a.onchainId}</td>
                  <td className="px-3 py-2">
                    <span className={RESULT_STYLE[a.result] ?? "nb-tag nb-tag-cream"}>{a.result}</span>
                  </td>
                  <td className="px-3 py-2 text-xs">{a.result === "ok" ? "filled" : reasonText(a.reason) || "—"}</td>
                  <td className="mono px-3 py-2 text-xs">{a.amountIn ? formatUnits(a.amountIn, 7, 4) : "—"}</td>
                  <td className="mono px-3 py-2 text-xs">{a.amountOut ? formatUnits(a.amountOut, 7, 4) : "—"}</td>
                  <td className="mono px-3 py-2 text-xs">
                    {a.txHash ? (
                      <a
                        className="underline hover:text-info"
                        href={`${TX_EXPLORER}${a.txHash}`}
                        target="_blank"
                        rel="noreferrer"
                        title={a.txHash}
                      >
                        {shortHash(a.txHash)}
                      </a>
                    ) : (
                      <span className="text-muted">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
