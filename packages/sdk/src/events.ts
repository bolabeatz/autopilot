import { scValToNative, type rpc } from "@stellar/stellar-sdk";
import type { DecodedEvent } from "./types.js";

export const VAULT_EVENT_NAMES = [
  "order_created",
  "order_executed",
  "order_cancelled",
  "vault_paused",
  "withdrawn",
] as const;

export const FACTORY_EVENT_NAMES = ["vault_created"] as const;

/** Decode one contract event from `server.getEvents` into a typed shape. */
export function decodeEvent(event: rpc.Api.EventResponse): DecodedEvent {
  const topics = (event.topic ?? []).map((t) => scValToNative(t));
  const name = String(topics[0] ?? "");
  const value = scValToNative(event.value);
  const data =
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : { value };
  return {
    name,
    topics: topics.slice(1),
    data,
    txHash: event.txHash,
    ledger: event.ledger,
    ledgerClosedAt: "ledgerClosedAt" in event ? String(event.ledgerClosedAt) : undefined,
    contractId: event.contractId ? String(event.contractId) : undefined,
  };
}

/** Fetch and decode contract events for one contract starting at `startLedger`. */
export async function fetchContractEvents(
  server: rpc.Server,
  contractId: string,
  startLedger: number,
  limit = 100,
): Promise<DecodedEvent[]> {
  const res = await server.getEvents({
    startLedger,
    filters: [{ type: "contract", contractIds: [contractId] }],
    limit,
  });
  return res.events.map(decodeEvent);
}
