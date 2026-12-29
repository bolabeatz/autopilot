"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import ProgressLink from "@/components/ProgressLink";
import NetworkBadge from "@/components/NetworkBadge";
import SiteHeader from "@/components/SiteHeader";
import ConnectWallet from "@/components/ConnectWallet";
import OrderList from "@/components/OrderList";
import OrderForm from "@/components/OrderForm";
import AttemptsTable from "@/components/AttemptsTable";
import { ListSkeleton, Sk, VaultSkeleton } from "@/components/Skeletons";
import { setLoading } from "@/lib/loading";
import {
  CONTRACT_EXPLORER,
  DEMO_VAULT,
  errorText,
  formatPrice,
  formatUnits,
  isAccountId,
  QUOTE_CODE,
  isContractId,
  reasonText,
  shortAddr,
  shortHash,
  timeText,
  TX_EXPLORER,
} from "@/lib/format";
import { getJson, postJson, submitAction } from "@/lib/client-tx";
import type { StateResponse } from "@/lib/serialize";
import { BTN, BTN_GHOST, BTN_GHOST_SM, CARD, CARD_FLAT, INPUT } from "@/lib/ui";

interface PricesResponse {
  oracle: { price7: string; updatedAt: number; ageSecs: number; fresh: boolean } | null;
  oracleError: string | null;
  pool: { pool: string; xlm: string; quote: string; price7: string } | null;
  poolError: string | null;
  quoteCode: string;
}

interface TickResponse {
  summary: Record<string, number>;
  logs: string[];
}

const ADDRESS_KEY = "autopilot:address";

function attemptKey(a: { onchainId: string; at: number } | undefined): string | null {
  return a ? `${a.onchainId}-${a.at}` : null;
}

export default function Dashboard({
  vaultParam,
  initialState = null,
  initialError = null,
  initialPrices = null,
  initialDemo = null,
  initialKeeper = null,
}: {
  vaultParam: string | null;
  initialState?: StateResponse | null;
  initialError?: string | null;
  initialPrices?: PricesResponse | null;
  initialDemo?: { enabled: boolean; token: string | null } | null;
  initialKeeper?: { background: boolean } | null;
}) {
  const router = useRouter();
  const [address, setAddress] = useState<string | null>(null);
  const [selectedVault, setSelectedVault] = useState<string | null>(vaultParam);
  const [vaultInput, setVaultInput] = useState("");
  const [state, setState] = useState<StateResponse | null>(initialState);
  const [prices, setPrices] = useState<PricesResponse | null>(initialPrices);
  const [pricesReady, setPricesReady] = useState(Boolean(initialPrices));
  const [stateLoading, setStateLoading] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const [notice, setNotice] = useState<{ text: string; hash?: string | null } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [tick, setTick] = useState<TickResponse | null>(null);
  const [demoToken, setDemoToken] = useState<string | null>(initialDemo?.token ?? null);
  const [demoOff, setDemoOff] = useState(initialDemo ? !initialDemo.enabled : false);
  const [demoReady, setDemoReady] = useState(Boolean(initialDemo));
  const keeperBackground = Boolean(initialKeeper?.background);
  const [freshAttempt, setFreshAttempt] = useState<string | null>(null);
  const lastAttemptTop = useRef<string | null>(attemptKey(initialState?.attempts[0]));
  const [depositAmount, setDepositAmount] = useState("10");
  const [depositAsset, setDepositAsset] = useState<"xlm" | "quote">("quote");

  useEffect(() => {
    const saved = localStorage.getItem(ADDRESS_KEY);
    if (saved && isAccountId(saved)) setAddress(saved);
  }, []);

  // The faucet and "Run keeper now" need the demo token; the server only gives it to this page.
  // A public host turns these demo endpoints off and answers `{ enabled: false }`.
  useEffect(() => {
    if (initialDemo) return;
    getJson<{ enabled?: boolean; token?: string | null }>("/api/demo-token")
      .then((res) => {
        setDemoToken(res.token ?? null);
        setDemoOff(res.enabled === false);
        setDemoReady(true);
      })
      .catch(() => {
        setDemoToken(null);
        setDemoReady(true);
      });
  }, [initialDemo]);

  useEffect(() => {
    setSelectedVault(vaultParam);
  }, [vaultParam]);

  // Flash a new keeper attempt row when a refresh brings a new result (for example after "Run keeper now").
  useEffect(() => {
    const top = attemptKey(state?.attempts[0]);
    const prev = lastAttemptTop.current;
    lastAttemptTop.current = top;
    if (!top || !prev || top === prev) return;
    setFreshAttempt(top);
    const timer = setTimeout(() => setFreshAttempt((cur) => (cur === top ? null : cur)), 6000);
    return () => clearTimeout(timer);
  }, [state]);

  const loadState = useCallback(async () => {
    if (!selectedVault && !address) {
      setState(null);
      return;
    }
    setStateLoading(true);
    try {
      const q = selectedVault ? `vault=${selectedVault}` : `owner=${address}`;
      const data = await getJson<StateResponse>(`/api/state?${q}`);
      setState(data);
      setError(null);
      // Keep the vault in the URL, so a refresh or a shared link opens it directly.
      if (!selectedVault && data.vault) {
        setSelectedVault(data.vault);
        router.replace(`/app?vault=${data.vault}`, { scroll: false });
      }
    } catch (err) {
      setError(errorText(err, "could not load vault state"));
    } finally {
      setStateLoading(false);
    }
  }, [selectedVault, address, router]);

  const loadPrices = useCallback(async () => {
    try {
      setPrices(await getJson<PricesResponse>("/api/prices"));
    } catch {
      // prices are best effort; keep the last values
    } finally {
      setPricesReady(true);
    }
  }, []);

  // Route moves show the page loading screen; in-page loads show a skeleton. The top bar
  // is kept for explicit actions only (wallet connect, transactions, keeper tick).
  const firstPricesLoad = useRef(true);
  const firstStateLoad = useRef(true);

  useEffect(() => {
    if (firstPricesLoad.current) {
      firstPricesLoad.current = false;
      if (initialPrices) return;
    }
    void loadPrices();
  }, [loadPrices, initialPrices]);

  useEffect(() => {
    if (firstStateLoad.current) {
      firstStateLoad.current = false;
      if (initialState?.vault && initialState.vault === selectedVault) return;
    }
    void loadState();
  }, [loadState, initialState, selectedVault]);

  useEffect(() => {
    const timer = setInterval(() => {
      void loadPrices();
      void loadState();
    }, 15000);
    return () => clearInterval(timer);
  }, [loadPrices, loadState]);

  function changeAddress(next: string | null) {
    setAddress(next);
    if (next) localStorage.setItem(ADDRESS_KEY, next);
    else localStorage.removeItem(ADDRESS_KEY);
  }

  function openVault(vault: string) {
    setError(null);
    setSelectedVault(vault);
    router.replace(`/app?vault=${vault}`, { scroll: false });
  }

  function closeVaultView() {
    setSelectedVault(null);
    setState(null);
    router.replace("/app", { scroll: false });
  }

  async function run(label: string, fut: () => Promise<void>) {
    setBusy(label);
    setLoading("action", true);
    setError(null);
    setNotice(null);
    try {
      await fut();
    } catch (err) {
      setError(errorText(err, `${label} failed`));
    } finally {
      setLoading("action", false);
      setBusy(null);
    }
  }

  async function action(body: Record<string, unknown>, label: string, done?: string) {
    await run(label, async () => {
      if (!address) throw new Error("connect a wallet first");
      const result = await submitAction(address, body);
      setNotice({ text: done ?? `${label} confirmed.`, hash: result.hash });
      await loadState();
    });
  }

  const demoHeaders: Record<string, string> = demoToken ? { "x-demo-tick-token": demoToken } : {};

  async function faucet(asset: "xlm" | "usdc") {
    await run("Test faucet", async () => {
      if (!address) throw new Error("connect a wallet first");
      const res = await postJson<{ ok: boolean; hash?: string; message: string }>(
        "/api/faucet",
        { address, asset },
        demoHeaders,
      );
      setNotice({ text: res.message, hash: res.hash ?? null });
    });
  }

  async function runKeeper() {
    await run("Run keeper", async () => {
      const res = await postJson<TickResponse>("/api/keeper/tick", {}, demoHeaders);
      setTick(res);
      const s = res.summary;
      setNotice({
        text: `Keeper tick finished: ${s.checked ?? 0} checked, ${s.executed ?? 0} executed, ${s.waiting ?? 0} waiting, ${s.failed ?? 0} failed.`,
      });
      await loadState();
    });
  }

  // Hide the demo buttons until the server says the demo endpoints are on.
  const showDemoButtons = demoReady && !demoOff;
  const isOwner = Boolean(address && state?.owner && state.owner === address);
  const viewingOther = Boolean(selectedVault) && (!address || Boolean(state?.owner && state.owner !== address));
  const xlm = state?.config?.xlm ?? "";
  const quoteSac = state?.config?.quoteAsset ?? "";
  const quoteCode = prices?.quoteCode ?? QUOTE_CODE;
  const walletVault = isOwner ? state?.vault : null;

  // Plain gap between the demo pool mid price and the oracle price (in bps of the oracle price).
  let poolGap: { far: boolean; label: string } | null = null;
  if (prices?.pool && prices.oracle && BigInt(prices.oracle.price7) > 0n) {
    const oracle = BigInt(prices.oracle.price7);
    const pool = BigInt(prices.pool.price7);
    const diff = pool - oracle;
    const abs = diff < 0n ? -diff : diff;
    const bps = Number((abs * 10_000n) / oracle);
    const pct = (bps / 100).toFixed(1);
    const side = diff < 0n ? "below" : "above";
    poolGap =
      diff === 0n
        ? { far: false, label: "Pool price equals the oracle price" }
        : { far: bps > 500, label: `Pool price is ${pct}% ${side} the oracle price` };
  }

  const testFundsPanel = (
    <div className="inset p-4">
      <p className="label text-quiet">Test funds · testnet only</p>
      <p className="mt-2 text-xs leading-relaxed text-quiet">
        {demoOff
          ? "The demo faucet is off on this public host. Get testnet XLM from Friendbot, then get testnet USDC from the Stellar test anchor (testanchor.stellar.org) or a swap on Aquarius. Run the local judge quickstart (npm run demo) for the one-click faucet."
          : "Get test XLM first to create a vault. The demo faucet needs the demo token that npm run demo creates."}{" "}
        USDC on testnet has no real value. A wallet needs the USDC trustline before it can hold USDC.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {showDemoButtons ? (
          <button
            type="button"
            className={BTN_GHOST_SM}
            disabled={busy !== null}
            onClick={() => void faucet("xlm")}
          >
            Get test XLM (Friendbot)
          </button>
        ) : null}
        <button
          type="button"
          className={BTN_GHOST_SM}
          disabled={busy !== null}
          onClick={() =>
            void action({ action: "trust_tusdc" }, `Add ${quoteCode} trustline`, `${quoteCode} trustline added.`)
          }
        >
          Add {quoteCode} trustline
        </button>
        {showDemoButtons ? (
          <button
            type="button"
            className={BTN_GHOST_SM}
            disabled={busy !== null}
            onClick={() => void faucet("usdc")}
          >
            Get 500 test {quoteCode}
          </button>
        ) : null}
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-page">
      <NetworkBadge />
      <SiteHeader>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2 pr-1">
          <div className="hidden items-center gap-5 lg:flex">
            <ProgressLink
              href="/#how-it-works"
              className="text-sm font-medium text-body transition-colors hover:text-ink"
            >
              How it works
            </ProgressLink>
            <ProgressLink href="/#faq" className="text-sm font-medium text-body transition-colors hover:text-ink">
              Questions
            </ProgressLink>
          </div>
          {state?.vault && showDemoButtons ? (
            <button type="button" className={BTN_GHOST_SM} onClick={() => void runKeeper()} disabled={busy !== null}>
              {busy === "Run keeper" ? (
                <>
                  <span className="spinner" aria-hidden="true" />
                  Running…
                </>
              ) : (
                "Run keeper now"
              )}
            </button>
          ) : null}
          <ConnectWallet address={address} onChange={changeAddress} />
        </div>
      </SiteHeader>

      <main id="main-content" className="page-in mx-auto max-w-[1120px] px-5 pb-20 pt-10 sm:px-6 sm:pt-12">
        <div className="mb-8 flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl">
            <h1 className="display text-4xl sm:text-5xl">{viewingOther ? "Read-only vault" : "Your vault"}</h1>
            <p className="mt-4 text-[1.05rem] leading-relaxed text-body">
              {state?.vault
                ? viewingOther && selectedVault
                  ? `Balances, orders and keeper attempts for ${shortAddr(selectedVault, 6, 6)}, read from the chain.`
                  : "Balances, orders and keeper attempts, read from the chain."
                : selectedVault && !error
                  ? `Reading vault ${shortAddr(selectedVault, 6, 6)} from the chain.`
                  : "Connect a testnet wallet, or open a vault read-only."}
            </p>
            <p className="mt-2 text-xs leading-relaxed text-quiet">
              {state?.attempts[0]
                ? `Last keeper try: ${timeText(state.attempts[0].at)} · ${
                    state.attempts[0].result === "ok"
                      ? "filled"
                      : reasonText(state.attempts[0].reason) || state.attempts[0].result
                  }.`
                : "No keeper try yet."}{" "}
              {showDemoButtons
                ? "The local keeper loop runs every 15 s."
                : keeperBackground
                  ? "A background keeper runs on this host every minute."
                  : "The keeper runs locally; this public host has no background keeper."}
            </p>
          </div>
          {viewingOther ? (
            <button type="button" className={BTN_GHOST_SM} onClick={closeVaultView}>
              Close read-only view
            </button>
          ) : null}
        </div>

        <div className="space-y-5">
          {error ? (
            <div
              role="alert"
              className="feedback-in rounded-[16px] border border-bad/30 bg-bad-wash px-4 py-3 text-sm font-medium text-bad"
            >
              {error}
            </div>
          ) : null}
          {notice ? (
            <div
              role="status"
              className="feedback-in rounded-[16px] border border-good/30 bg-good-wash px-4 py-3 text-sm font-medium text-good"
            >
              {notice.text}{" "}
              {notice.hash ? (
                <a
                  className="mono underline decoration-good/30 underline-offset-2 hover:decoration-good"
                  href={`${TX_EXPLORER}${notice.hash}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  tx {shortHash(notice.hash)}
                </a>
              ) : null}
            </div>
          ) : null}

          {/* Prices */}
          <section className="grid gap-4 sm:grid-cols-2" aria-busy={!pricesReady}>
            <div className={CARD_FLAT}>
              <p className="label flex items-center gap-1.5 text-quiet">
                <span
                  className={`live-dot ${
                    !prices?.oracle ? "live-dot-idle" : prices.oracle.fresh ? "" : "live-dot-stale"
                  }`}
                  aria-hidden="true"
                />
                Autopilot oracle · triggers use this
              </p>
              {!pricesReady ? (
                <>
                  <Sk className="mt-4 h-7 w-56 max-w-full" />
                  <Sk className="mt-3 h-3 w-24" />
                </>
              ) : prices?.oracle ? (
                <>
                  <div className="mt-3 flex flex-wrap items-center gap-2.5">
                    <span
                      key={prices.oracle.price7}
                      className="value-pop num text-xl font-semibold tracking-[-0.03em] sm:text-2xl"
                    >
                      {formatPrice(prices.oracle.price7)}
                    </span>
                    <span className={`pill ${prices.oracle.fresh ? "pill-good" : "pill-warn"}`}>
                      {prices.oracle.fresh ? "Fresh" : "Stale — orders wait"}
                    </span>
                  </div>
                  <p className="mono mt-2 text-xs text-quiet">updated {prices.oracle.ageSecs} s ago</p>
                  {!prices.oracle.fresh ? (
                    <p className="mt-2 text-sm font-medium text-warn">
                      Stale oracle: no order can fill until the price updates (the oracle contract reads Reflector
                      first, then Chainlink when Reflector is stale).
                    </p>
                  ) : null}
                </>
              ) : (
                <p className="mt-3 text-sm font-medium">{prices?.oracleError ?? "Oracle price unavailable."}</p>
              )}
            </div>
            <div className={CARD_FLAT}>
              <p className="label text-quiet">XLM/USDC pool mid price · testnet USDC has no real value</p>
              {!pricesReady ? (
                <Sk className="mt-4 h-7 w-52 max-w-full" />
              ) : prices?.pool ? (
                <>
                  <p
                    key={prices.pool.price7}
                    className="value-pop num mt-3 text-xl font-semibold tracking-[-0.03em] sm:text-2xl"
                  >
                    {formatPrice(prices.pool.price7)}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    {poolGap ? (
                      <span className={`pill ${poolGap.far ? "pill-warn" : "pill-info"}`}>
                        {poolGap.label}
                      </span>
                    ) : null}
                    <span className="text-xs leading-relaxed text-quiet">
                      {poolGap?.far
                        ? "The vault fills only if the pool quote clears the oracle floor. When the pool stays far off, orders wait."
                        : "The vault fills only if the pool quote clears the oracle price minus your slippage."}
                    </span>
                  </div>
                </>
              ) : (
                <p className="mt-3 text-sm text-quiet">{prices?.poolError ?? "Pool price unavailable."}</p>
              )}
            </div>
          </section>

          {/* No wallet and no vault selected */}
          {!selectedVault && !address ? (
            <section className={CARD}>
              <h2 className="display text-3xl">Open a vault read-only</h2>
              <form
                className="mt-5 flex flex-col gap-2.5 sm:flex-row"
                onSubmit={(e) => {
                  e.preventDefault();
                  const vault = vaultInput.trim();
                  if (isContractId(vault)) openVault(vault);
                  else setError("Enter a vault contract address (C...)");
                }}
              >
                <input
                  className={INPUT}
                  aria-label="Vault contract address"
                  placeholder="Vault contract address (C...)"
                  value={vaultInput}
                  onChange={(e) => setVaultInput(e.target.value)}
                />
                <button type="submit" className={`${BTN_GHOST} shrink-0`}>
                  Open read-only
                </button>
              </form>
              <button
                type="button"
                className="mt-4 text-sm font-medium underline underline-offset-2 hover:text-body"
                onClick={() => openVault(DEMO_VAULT)}
              >
                Open the demo vault read-only
              </button>
            </section>
          ) : null}

          {/* Connected wallet but no vault yet */}
          {address && !selectedVault && state && !state.vault && !stateLoading ? (
            <section className={CARD}>
              <h2 className="display text-3xl">Create your vault</h2>
              <p className="mt-3 max-w-2xl text-sm leading-relaxed text-body">
                A vault is your own contract. It holds your funds and checks every order rule on-chain. Only
                you can withdraw, cancel orders or pause it.
              </p>
              <button
                type="button"
                className={`${BTN} mt-5`}
                disabled={busy !== null}
                onClick={() =>
                  void run("Create vault", async () => {
                    const result = await submitAction(address, {
                      action: "create_vault",
                      maxSlippageBps: 100,
                    });
                    setNotice({ text: "Vault created.", hash: result.hash });
                    await loadState();
                  })
                }
              >
                {busy === "Create vault" ? (
                  <>
                    <span className="spinner" aria-hidden="true" />
                    Waiting for wallet…
                  </>
                ) : (
                  "Create vault"
                )}
              </button>
              <div className="mt-5">{testFundsPanel}</div>
            </section>
          ) : null}

          {stateLoading && !state?.vault && (selectedVault || address) ? (
            <>
              <VaultSkeleton />
              <ListSkeleton rows={2} />
            </>
          ) : null}

          {/* Vault card */}
          {state?.vault && state.config ? (
            <>
              <section className={CARD}>
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <p className="mono break-all text-sm text-ink">{state.vault}</p>
                      <span className={`pill ${state.config.paused ? "pill-warn" : "pill-good"}`}>
                        {state.config.paused ? "Paused" : "Active"}
                      </span>
                    </div>
                    <p className="mt-2 break-all text-xs leading-relaxed text-quiet">
                      Owner: <span className="mono break-all">{state.owner}</span> · max slippage{" "}
                      {(state.config.maxSlippageBps / 100).toFixed(2)}% · oracle max age{" "}
                      {state.config.maxOracleAgeSecs} s · keeper fee {(state.config.keeperFeeBps / 100).toFixed(2)}%
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className={BTN_GHOST_SM}
                      onClick={() => {
                        void navigator.clipboard?.writeText(state.vault ?? "");
                        setNotice({ text: "Vault address copied." });
                      }}
                    >
                      Copy address
                    </button>
                    <a
                      className={BTN_GHOST_SM}
                      href={`${CONTRACT_EXPLORER}${state.vault}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Explorer
                    </a>
                  </div>
                </div>

                <div className="mt-6 grid gap-4 sm:grid-cols-2">
                  <div className="inset p-5">
                    <p className="label text-quiet">XLM balance</p>
                    <p
                      key={state.balances.xlm}
                      className="value-pop num mt-2 text-3xl font-semibold tracking-[-0.04em]"
                    >
                      {formatUnits(state.balances.xlm)} XLM
                    </p>
                    {isOwner ? (
                      <button
                        type="button"
                        className={`${BTN_GHOST_SM} mt-4`}
                        disabled={busy !== null || BigInt(state.balances.xlm) <= 0n}
                        onClick={() =>
                          void action(
                            {
                              action: "withdraw",
                              vault: state.vault,
                              asset: state.config!.xlm,
                              amount: state.balances.xlm,
                            },
                            "Withdraw XLM",
                            "XLM withdrawn.",
                          )
                        }
                      >
                        Withdraw all XLM
                      </button>
                    ) : null}
                  </div>
                  <div className="inset p-5">
                    <p className="label text-quiet">{quoteCode} balance · testnet</p>
                    <p
                      key={state.balances.quote}
                      className="value-pop num mt-2 text-3xl font-semibold tracking-[-0.04em]"
                    >
                      {formatUnits(state.balances.quote)} {quoteCode}
                    </p>
                    {isOwner ? (
                      <button
                        type="button"
                        className={`${BTN_GHOST_SM} mt-4`}
                        disabled={busy !== null || BigInt(state.balances.quote) <= 0n}
                        onClick={() =>
                          void action(
                            {
                              action: "withdraw",
                              vault: state.vault,
                              asset: state.config!.quoteAsset,
                              amount: state.balances.quote,
                            },
                            `Withdraw ${quoteCode}`,
                            `${quoteCode} withdrawn.`,
                          )
                        }
                      >
                        Withdraw all {quoteCode}
                      </button>
                    ) : null}
                  </div>
                </div>

                {isOwner && BigInt(state.balances.xlm) === 0n && BigInt(state.balances.quote) === 0n ? (
                  <p className="mt-4 rounded-[16px] bg-canvas px-4 py-3 text-sm text-body">
                    {demoOff
                      ? "This vault is empty. Deposit funds into it."
                      : "This vault is empty. Get test funds below, then deposit them into your vault."}
                  </p>
                ) : null}

                {isOwner ? (
                  <div className="mt-6 space-y-4">
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        className={BTN_GHOST_SM}
                        disabled={busy !== null}
                        onClick={() =>
                          void action(
                            { action: "set_paused", vault: state.vault, paused: !state.config!.paused },
                            state.config!.paused ? "Resume vault" : "Pause vault",
                            state.config!.paused ? "Vault resumed." : "Vault paused.",
                          )
                        }
                      >
                        {state.config.paused ? "Resume vault" : "Pause vault"}
                      </button>
                    </div>

                    {testFundsPanel}

                    <form
                      className="inset flex flex-col gap-3 p-4 sm:flex-row sm:items-end"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void run("Deposit", async () => {
                          const { parseUnits } = await import("@/lib/format");
                          const raw = parseUnits(depositAmount);
                          if (raw <= 0n) throw new Error("deposit amount must be positive");
                          const asset = depositAsset === "xlm" ? state.config!.xlm : state.config!.quoteAsset;
                          const result = await submitAction(address!, {
                            action: "deposit",
                            vault: state.vault,
                            asset,
                            amount: raw.toString(),
                          });
                          setNotice({ text: "Deposit confirmed.", hash: result.hash });
                          await loadState();
                        });
                      }}
                    >
                      <label className="block text-sm sm:w-48">
                        <span className="label mb-1.5 block text-quiet">Deposit asset</span>
                        <select
                          className={INPUT}
                          value={depositAsset}
                          onChange={(e) => setDepositAsset(e.target.value as "xlm" | "quote")}
                        >
                          <option value="quote">{quoteCode} (testnet)</option>
                          <option value="xlm">XLM</option>
                        </select>
                      </label>
                      <label className="block flex-1 text-sm">
                        <span className="label mb-1.5 block text-quiet">
                          Amount ({depositAsset === "xlm" ? "XLM" : quoteCode})
                        </span>
                        <input
                          className={INPUT}
                          inputMode="decimal"
                          value={depositAmount}
                          onChange={(e) => setDepositAmount(e.target.value)}
                        />
                      </label>
                      <button type="submit" className={BTN} disabled={busy !== null}>
                        {busy === "Deposit" ? (
                          <>
                            <span className="spinner" aria-hidden="true" />
                            Waiting for wallet…
                          </>
                        ) : (
                          "Deposit"
                        )}
                      </button>
                    </form>
                  </div>
                ) : (
                  <p className="mt-5 rounded-[16px] bg-canvas px-4 py-3 text-sm text-body">
                    Read-only view. Connect the owner wallet to deposit, create orders, withdraw or pause.
                  </p>
                )}
              </section>

              <OrderList
                orders={state.orders}
                xlm={xlm}
                canCancel={isOwner}
                busy={busy !== null}
                onCancel={(orderId) =>
                  void action(
                    { action: "cancel_order", vault: state.vault, orderId },
                    `Cancel order #${orderId}`,
                    `Order #${orderId} cancelled.`,
                  )
                }
              />

              {isOwner && walletVault ? (
                <OrderForm
                  key={walletVault}
                  vault={walletVault}
                  xlm={xlm}
                  quoteSac={quoteSac}
                  keeperFeeBps={state.config.keeperFeeBps}
                  oraclePrice7={prices?.oracle?.price7 ?? null}
                  poolPrice7={prices?.pool?.price7 ?? null}
                  disabled={busy !== null}
                  busy={busy !== null && busy.startsWith("Create ")}
                  onSubmit={async (body, label) => {
                    const what = label.replace(/^Create /, "");
                    await action(body, label, `${what.charAt(0).toUpperCase()}${what.slice(1)} created.`);
                  }}
                />
              ) : null}

              <AttemptsTable attempts={state.attempts} highlightKey={freshAttempt} />

              {tick ? (
                <section className={CARD}>
                  <h2 className="display text-3xl">Last keeper tick</h2>
                  <p className="mt-3 text-sm text-body">
                    Checked {tick.summary.checked} · executed {tick.summary.executed} · waiting{" "}
                    {tick.summary.waiting} · not due {tick.summary.notDue} · trigger waiting{" "}
                    {tick.summary.triggerWaiting} · failed {tick.summary.failed}
                  </p>
                  {tick.logs.length > 0 ? (
                    <pre className="mono mt-4 overflow-x-auto rounded-[18px] bg-[#0d0d0f] p-4 text-xs leading-relaxed text-[#d9dbde]">
                      {tick.logs.join("\n")}
                    </pre>
                  ) : null}
                </section>
              ) : null}
            </>
          ) : null}

        </div>

        <footer className="mt-14 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-6 text-xs text-quiet">
          <span>Autopilot · Stellar testnet only. USDC on testnet has no real value.</span>
          <span>Stellar Hacks: Full Orbit</span>
        </footer>
      </main>
    </div>
  );
}
