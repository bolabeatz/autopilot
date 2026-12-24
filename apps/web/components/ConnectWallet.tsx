"use client";

import { useEffect, useState } from "react";
import { errorText, shortAddr } from "@/lib/format";
import { setLoading } from "@/lib/loading";
import { connectWallet, disconnectWallet } from "@/lib/wallet";
import { BTN_SM, BTN_GHOST_SM } from "@/lib/ui";

export default function ConnectWallet({
  address,
  onChange,
}: {
  address: string | null;
  onChange: (address: string | null) => void;
}) {
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading("wallet", connecting);
    return () => setLoading("wallet", false);
  }, [connecting]);

  async function connect() {
    setConnecting(true);
    setError(null);
    try {
      const next = await connectWallet();
      onChange(next);
    } catch (err) {
      setError(errorText(err, "could not connect the wallet"));
    } finally {
      setConnecting(false);
    }
  }

  async function disconnect() {
    setError(null);
    try {
      await disconnectWallet();
    } catch {
      // ignore wallet errors on disconnect
    }
    onChange(null);
  }

  if (address) {
    return (
      <div className="flex items-center gap-2">
        <span
          className="mono rounded-full border border-line bg-canvas px-3 py-1.5 text-xs font-medium"
          title={address}
        >
          {shortAddr(address, 6, 4)}
        </span>
        <button type="button" className={BTN_GHOST_SM} onClick={() => void disconnect()}>
          Disconnect
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <button type="button" className={BTN_SM} onClick={() => void connect()} disabled={connecting}>
        {connecting ? (
          <>
            <span className="spinner" aria-hidden="true" />
            Connecting…
          </>
        ) : (
          "Connect wallet"
        )}
      </button>
      {error ? <span className="max-w-xs text-right text-xs font-medium text-bad">{error}</span> : null}
    </div>
  );
}
