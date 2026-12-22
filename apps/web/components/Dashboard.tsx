"use client";

import { useCallback, useEffect, useState } from "react";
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
  errorText,
  formatPrice,
  formatUnits,
  isAccountId,
  isContractId,
  shortAddr,
  shortHash,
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

export default function Dashboard({ vaultParam }: { vaultParam: string | null }) {
  const [address, setAddress] = useState<string | null>(null);
  const [selectedVault, setSelectedVault] = useState<string | null>(vaultParam);
  const [vaultInput, setVaultInput] = useState("");
  const [state, setState] = useState<StateResponse | null>(null);
  const [prices, setPrices] = useState<PricesResponse | null>(null);
  const [pricesReady, setPricesReady] = useState(false);
  const [stateLoading, setStateLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; hash?: string | null } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [tick, setTick] = useState<TickResponse | null>(null);
  const [demoToken, setDemoToken] = useState<string | null>(null);
  const [depositAmount, setDepositAmount] = useState("10");
  const [depositAsset, setDepositAsset] = useState<"xlm" | "quote">("quote");

  useEffect(() => {
    const saved = localStorage.getItem(ADDRESS_KEY);
    if (saved && isAccountId(saved)) setAddress(saved);
  }, []);

  // The faucet and "Run keeper now" need the demo token; the server only gives it to this page.
  useEffect(() => {
    getJson<{ token: string }>("/api/demo-token")
      .then((res) => setDemoToken(res.token))
      .catch(() => setDemoToken(null));
  }, []);

  useEffect(() => {
    setSelectedVault(vaultParam);
  }, [vaultParam]);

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
    } catch (err) {
      setError(errorText(err, "could not load vault state"));
    } finally {
      setStateLoading(false);
    }
  }, [selectedVault, address]);

  const loadPrices = useCallback(async () => {
    try {
      setPrices(await getJson<PricesResponse>("/api/prices"));
    } catch {
      // prices are best effort; keep the last values
    } finally {
      setPricesReady(true);
    }
  }, []);

  // Top loading bar: first price load, first vault load, and explicit actions.
  useEffect(() => {
    setLoading("prices", !pricesReady);
    return () => setLoading("prices", false);
  }, [pricesReady]);

  useEffect(() => {
    setLoading("state", stateLoading && !state?.vault);
    return () => setLoading("state", false);
  }, [stateLoading, state]);

  useEffect(() => {
    void loadPrices();
  }, [loadPrices]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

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

  async function action(body: Record<string, unknown>, label: string) {
    await run(label, async () => {
      if (!address) throw new Error("connect a wallet first");
      const result = await submitAction(address, body);
      setNotice({ text: `${label} confirmed.`, hash: result.hash });
      await loadState();
    });
  }

  const demoHeaders: Record<string, string> = demoToken ? { "x-demo-tick-token": demoToken } : {};

  async function faucet(asset: "xlm" | "tusdc") {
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
      await loadState();
    });
  }

  const isOwner = Boolean(address && state?.owner && state.owner === address);
  const xlm = state?.config?.xlm ?? "";
  const quoteSac = state?.config?.quoteAsset ?? "";
  const quoteCode = prices?.quoteCode ?? "TUSDC";
  const walletVault = isOwner ? state?.vault : null;

  return (
    <div className="min-h-screen">
      <NetworkBadge />
      <SiteHeader>
        <div className="flex flex-wrap items-center gap-2">
          <ProgressLink href="/#how-it-works" className="nb-label hidden hover:underline lg:inline">
            How it works
          </ProgressLink>
          <ProgressLink href="/#faq" className="nb-label hidden hover:underline lg:inline">
            FAQ
          </ProgressLink>
          <button type="button" className={BTN_GHOST_SM} onClick={() => void runKeeper()} disabled={busy !== null}>
            {busy === "Run keeper" ? "Running…" : "Run keeper now"}
          </button>
          <ConnectWallet address={address} onChange={changeAddress} />
        </div>
      </SiteHeader>

      <main className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6 sm:py-8">
        {error ? (
          <div className="border-2 border-ink bg-[#ffd4cd] px-4 py-3 text-sm font-medium shadow-[3px_3px_0_var(--ink)]">
            {error}
          </div>
        ) : null}
        {notice ? (
          <div className="border-2 border-ink bg-[#c7f0d8] px-4 py-3 text-sm font-medium shadow-[3px_3px_0_var(--ink)]">
            {notice.text}{" "}
            {notice.hash ? (
              <a className="mono underline" href={`${TX_EXPLORER}${notice.hash}`} target="_blank" rel="noreferrer">
                tx {shortHash(notice.hash)}
              </a>
            ) : null}
          </div>
        ) : null}

        {/* Prices */}
        <section className="grid gap-4 sm:grid-cols-2" aria-busy={!pricesReady}>
          <div className={CARD_FLAT}>
            <p className="nb-label text-muted">Reflector oracle · triggers use this</p>
            {!pricesReady ? (
              <>
                <Sk className="mt-3 h-6 w-48 max-w-full" />
                <Sk className="mt-2 h-3 w-24" />
              </>
            ) : prices?.oracle ? (
              <>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <span className="mono text-xl font-semibold">{formatPrice(prices.oracle.price7)}</span>
                  <span className={`nb-tag ${prices.oracle.fresh ? "nb-tag-green" : "nb-tag-ticket"}`}>
                    {prices.oracle.fresh ? "fresh" : "stale — orders wait"}
                  </span>
                </div>
                <p className="mono mt-1 text-xs text-muted">updated {prices.oracle.ageSecs} s ago</p>
              </>
            ) : (
              <p className="mt-2 text-sm font-medium">{prices?.oracleError ?? "Oracle price unavailable."}</p>
            )}
          </div>
          <div className={CARD_FLAT}>
            <p className="nb-label text-muted">Demo pool mid price · TUSDC is a test token</p>
            {!pricesReady ? (
              <Sk className="mt-3 h-6 w-44 max-w-full" />
            ) : prices?.pool ? (
              <p className="mono mt-2 text-xl font-semibold">{formatPrice(prices.pool.price7)}</p>
            ) : (
              <p className="mt-2 text-sm text-muted">{prices?.poolError ?? "Pool price unavailable."}</p>
            )}
          </div>
        </section>

        {/* No wallet and no vault selected */}
        {!selectedVault && !address ? (
          <section className={CARD}>
            <p className="nb-label text-muted">Read-only</p>
            <h1 className="mt-1 text-2xl font-extrabold tracking-tight">Open your vault</h1>
            <p className="mt-2 text-sm leading-relaxed text-ink/80">
              Connect a Stellar testnet wallet to create or open a vault. You can also view any vault read-only
              with its contract address.
            </p>
            <form
              className="mt-4 flex flex-col gap-2 sm:flex-row"
              onSubmit={(e) => {
                e.preventDefault();
                if (isContractId(vaultInput.trim())) setSelectedVault(vaultInput.trim());
                else setError("Enter a vault contract address (C...)");
              }}
            >
              <input
                className={INPUT}
                placeholder="Vault contract address (C...)"
                value={vaultInput}
                onChange={(e) => setVaultInput(e.target.value)}
              />
              <button type="submit" className={BTN_GHOST}>
                View read-only
              </button>
            </form>
          </section>
        ) : null}

        {/* Connected wallet but no vault yet */}
        {address && !selectedVault && state && !state.vault && !stateLoading ? (
          <section className={CARD}>
            <p className="nb-label text-muted">Step 1</p>
            <h2 className="mt-1 text-2xl font-extrabold tracking-tight">Create your vault</h2>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-ink/80">
              A vault is your own contract. It holds your funds and checks every order rule on-chain. Only you
              can withdraw, cancel orders or pause it.
            </p>
            <button
              type="button"
              className={`${BTN} mt-4`}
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
              {busy === "Create vault" ? "Waiting for wallet…" : "Create vault"}
            </button>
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
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-2xl font-extrabold tracking-tight">
                      {isOwner ? "Your vault" : "Vault (read-only)"}
                    </h2>
                    <span className={`nb-tag ${state.config.paused ? "nb-tag-ticket" : "nb-tag-green"}`}>
                      {state.config.paused ? "Paused" : "Active"}
                    </span>
                  </div>
                  <p className="mono mt-1 break-all text-sm">{state.vault}</p>
                  <p className="mt-1 break-all text-xs text-muted">
                    Owner: <span className="mono break-all">{state.owner}</span> · max slippage{" "}
                    {(state.config.maxSlippageBps / 100).toFixed(2)}% · oracle max age{" "}
                    {state.config.maxOracleAgeSecs} s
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

              <div className="mt-5 grid gap-4 sm:grid-cols-2">
                <div className="nb-inset p-4">
                  <p className="nb-label text-muted">XLM balance</p>
                  <p className="mono mt-1 text-2xl font-semibold">{formatUnits(state.balances.xlm)} XLM</p>
                  {isOwner ? (
                    <button
                      type="button"
                      className={`${BTN_GHOST_SM} mt-3`}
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
                        )
                      }
                    >
                      Withdraw all XLM
                    </button>
                  ) : null}
                </div>
                <div className="nb-inset p-4">
                  <p className="nb-label text-muted">{quoteCode} balance · test token</p>
                  <p className="mono mt-1 text-2xl font-semibold">
                    {formatUnits(state.balances.quote)} {quoteCode}
                  </p>
                  {isOwner ? (
                    <button
                      type="button"
                      className={`${BTN_GHOST_SM} mt-3`}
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
                        )
                      }
                    >
                      Withdraw all {quoteCode}
                    </button>
                  ) : null}
                </div>
              </div>

              {isOwner ? (
                <div className="mt-5 space-y-4">
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      className={BTN_GHOST_SM}
                      disabled={busy !== null}
                      onClick={() =>
                        void action(
                          { action: "set_paused", vault: state.vault, paused: !state.config!.paused },
                          state.config!.paused ? "Resume vault" : "Pause vault",
                        )
                      }
                    >
                      {state.config.paused ? "Resume vault" : "Pause vault"}
                    </button>
                  </div>

                  <form
                    className="nb-inset flex flex-col gap-3 p-4 sm:flex-row sm:items-end"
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
                    <label className="block text-sm sm:w-44">
                      <span className="nb-label mb-1 block text-muted">Deposit asset</span>
                      <select
                        className={INPUT}
                        value={depositAsset}
                        onChange={(e) => setDepositAsset(e.target.value as "xlm" | "quote")}
                      >
                        <option value="quote">{quoteCode} (test token)</option>
                        <option value="xlm">XLM</option>
                      </select>
                    </label>
                    <label className="block flex-1 text-sm">
                      <span className="nb-label mb-1 block text-muted">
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
                      {busy === "Deposit" ? "Waiting for wallet…" : "Deposit"}
                    </button>
                  </form>

                  <div className="nb-inset p-4">
                    <p className="nb-label text-muted">Test funds · testnet only</p>
                    <p className="mt-1 text-xs leading-relaxed text-muted">
                      TUSDC is a test token with no value. A wallet needs the TUSDC trustline before it can hold
                      TUSDC. The demo faucet needs the demo token that `npm run demo` creates.
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button
                        type="button"
                        className={BTN_GHOST_SM}
                        disabled={busy !== null}
                        onClick={() => void faucet("xlm")}
                      >
                        Get test XLM (Friendbot)
                      </button>
                      <button
                        type="button"
                        className={BTN_GHOST_SM}
                        disabled={busy !== null}
                        onClick={() =>
                          void action({ action: "trust_tusdc", vault: state.vault }, `Add ${quoteCode} trustline`)
                        }
                      >
                        Add {quoteCode} trustline
                      </button>
                      <button
                        type="button"
                        className={BTN_GHOST_SM}
                        disabled={busy !== null}
                        onClick={() => void faucet("tusdc")}
                      >
                        Get 500 test {quoteCode}
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <p className="mt-4 text-sm text-ink/80">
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
                void action({ action: "cancel_order", vault: state.vault, orderId }, `Cancel order #${orderId}`)
              }
            />

            {isOwner && walletVault ? (
              <OrderForm
                key={walletVault}
                vault={walletVault}
                xlm={xlm}
                quoteSac={quoteSac}
                oraclePrice7={prices?.oracle?.price7 ?? null}
                disabled={busy !== null}
                busy={busy === "Create order"}
                onSubmit={async (body, label) => {
                  await action(body, label);
                }}
              />
            ) : null}

            <AttemptsTable attempts={state.attempts} />

            {tick ? (
              <section className={CARD}>
                <h2 className="text-2xl font-extrabold tracking-tight">Last keeper tick</h2>
                <p className="mt-1 text-sm">
                  Checked {tick.summary.checked} · executed {tick.summary.executed} · waiting{" "}
                  {tick.summary.waiting} · not due {tick.summary.notDue} · trigger waiting{" "}
                  {tick.summary.triggerWaiting} · failed {tick.summary.failed}
                </p>
                {tick.logs.length > 0 ? (
                  <pre className="mono mt-3 overflow-x-auto border-2 border-ink bg-ink p-3 text-xs text-cream">
                    {tick.logs.join("\n")}
                  </pre>
                ) : null}
              </section>
            ) : null}
          </>
        ) : null}

        {selectedVault ? (
          <p className="text-xs text-muted">
            Viewing vault {shortAddr(selectedVault, 6, 6)} ·{" "}
            <button
              type="button"
              className="underline"
              onClick={() => {
                setSelectedVault(null);
                setState(null);
              }}
            >
              close read-only view
            </button>
          </p>
        ) : null}
      </main>
    </div>
  );
}
