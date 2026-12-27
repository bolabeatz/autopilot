export default function NetworkBadge() {
  return (
    <section aria-label="Testnet notice" className="relative z-30 w-full bg-notice px-4 py-1.5 text-center">
      <span className="text-xs font-medium text-notice-ink">
        Testnet — test funds only. USDC on testnet has no real value.
      </span>
    </section>
  );
}
