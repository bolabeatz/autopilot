"use client";

import { signWithWallet } from "./wallet";

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function postJson<T>(url: string, body: unknown, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new ApiError(data.error ?? `request failed (HTTP ${res.status})`, res.status);
  return data as T;
}

export async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new ApiError(data.error ?? `request failed (HTTP ${res.status})`, res.status);
  return data as T;
}

/** Build on the server, sign in the wallet, submit on the server. */
export async function submitAction(
  address: string,
  body: Record<string, unknown>,
): Promise<{ hash: string; vault?: string | null }> {
  const built = await postJson<{ xdr: string }>("/api/tx/build", { ...body, source: address });
  const signed = await signWithWallet(built.xdr, address);
  const sent = await postJson<{ hash: string; status: string; vault?: string | null; error?: string }>(
    "/api/tx/submit",
    { xdr: signed },
  );
  if (sent.status !== "SUCCESS") {
    throw new Error(sent.error ?? `transaction ${sent.status} (${sent.hash})`);
  }
  return { hash: sent.hash, vault: sent.vault };
}
