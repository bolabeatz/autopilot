import type { AttemptJson } from "@/lib/serialize";
import { formatUnits, reasonText, shortHash, timeText, TX_EXPLORER } from "@/lib/format";
import { CARD } from "@/lib/ui";

const RESULT_STYLE: Record<string, string> = {
  ok: "pill pill-good",
  waiting: "pill pill-warn",
  failed: "pill pill-bad",
  pending: "pill pill-info",
};

export default function AttemptsTable({
  attempts,
  highlightKey = null,
}: {
  attempts: AttemptJson[];
  highlightKey?: string | null;
}) {
  return (
    <section className={CARD}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="display text-3xl">Recent keeper attempts</h2>
        <span className="pill pill-neutral">{attempts.length} rows</span>
      </div>
      <p className="mt-3 text-sm leading-relaxed text-body">
        The keeper logs every try. A waiting row means no transaction was sent and no funds moved. Filled rows
        are also read from chain events, so they survive a restart of the host.
      </p>
      {attempts.length === 0 ? (
        <p className="mt-4 text-sm text-quiet">No attempts yet. The keeper writes here on its next tick.</p>
      ) : (
        <div className="mt-5 overflow-x-auto rounded-[18px] border border-line">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="border-b border-line bg-canvas">
              <tr>
                <th className="label px-3.5 py-3 text-quiet">Time (UTC)</th>
                <th className="label px-3.5 py-3 text-quiet">Order</th>
                <th className="label px-3.5 py-3 text-quiet">Result</th>
                <th className="label px-3.5 py-3 text-quiet">Detail</th>
                <th className="label px-3.5 py-3 text-quiet">Amount in</th>
                <th className="label px-3.5 py-3 text-quiet">Amount out</th>
                <th className="label px-3.5 py-3 text-quiet">Tx</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line bg-card">
              {attempts.map((a, i) => (
                <tr
                  key={`${a.onchainId}-${a.at}-${i}`}
                  className={`align-top ${highlightKey === `${a.onchainId}-${a.at}` ? "row-flash" : "row-in"}`}
                  style={highlightKey === `${a.onchainId}-${a.at}` ? undefined : { animationDelay: `${Math.min(i, 8) * 40}ms` }}
                >
                  <td className="mono whitespace-nowrap px-3.5 py-3 text-xs">{timeText(a.at)}</td>
                  <td className="mono px-3.5 py-3 text-xs">#{a.onchainId}</td>
                  <td className="px-3.5 py-3">
                    <span className={`${RESULT_STYLE[a.result] ?? "pill pill-neutral"} capitalize`}>
                      {a.result === "ok" ? "OK" : a.result}
                    </span>
                  </td>
                  <td className="px-3.5 py-3 text-xs text-body">{a.result === "ok" ? "filled" : reasonText(a.reason) || "—"}</td>
                  <td className="mono num px-3.5 py-3 text-xs">{a.amountIn ? formatUnits(a.amountIn, 7, 4) : "—"}</td>
                  <td className="mono num px-3.5 py-3 text-xs">{a.amountOut ? formatUnits(a.amountOut, 7, 4) : "—"}</td>
                  <td className="mono px-3.5 py-3 text-xs">
                    {a.txHash ? (
                      <a
                        className="text-info underline decoration-info/30 underline-offset-2 hover:decoration-info"
                        href={`${TX_EXPLORER}${a.txHash}`}
                        target="_blank"
                        rel="noreferrer"
                        title={a.txHash}
                      >
                        {shortHash(a.txHash)}
                      </a>
                    ) : (
                      <span className="text-quiet">—</span>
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
