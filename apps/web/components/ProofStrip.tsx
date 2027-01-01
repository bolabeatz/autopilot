import { PROOFS } from "@/lib/proofs";
import { shortHash, TX_EXPLORER } from "@/lib/format";

/** Real testnet transactions on the landing page. Every link opens stellar.expert (testnet). */
export default function ProofStrip() {
  const ledgers = PROOFS.map((p) => p.ledger);
  const firstLedger = Math.min(...ledgers);
  const lastLedger = Math.max(...ledgers);
  return (
    <section aria-label="Testnet proofs" className="mx-auto max-w-[1080px] px-5 py-10 sm:py-12">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-[-0.03em] sm:text-2xl">Real testnet transactions</h2>
          <p className="mt-1.5 text-sm leading-relaxed text-body">
            Each row links to stellar.expert (testnet). Test funds only. USDC on testnet has no real value.
          </p>
        </div>
        <p className="text-xs text-quiet">
          Ledger {firstLedger} – {lastLedger}
        </p>
      </div>
      <ul className="mt-5 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
        {PROOFS.map((p) => (
          <li key={p.hash}>
            <a
              href={`${TX_EXPLORER}${p.hash}`}
              target="_blank"
              rel="noreferrer"
              title={p.hash}
              className="inset block h-full rounded-[16px] p-3.5 transition-colors hover:border-ink"
            >
              <span className="block font-semibold tracking-[-0.015em]">{p.label}</span>
              <span className="mono mt-1.5 block text-xs text-info underline decoration-info/30 underline-offset-2">
                {shortHash(p.hash)}
              </span>
              <span className="mt-1 block text-xs text-quiet">Ledger {p.ledger}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
