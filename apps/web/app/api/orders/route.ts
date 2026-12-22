import { z } from "zod";
import { loadState } from "@/lib/state";
import { errorMessage } from "@/lib/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z.object({
  vault: z.string().regex(/^C[A-Z2-7]{55}$/, "vault must be a contract address (C...)"),
});

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const parsed = querySchema.safeParse({ vault: url.searchParams.get("vault") ?? "" });
    if (!parsed.success) {
      return Response.json({ error: parsed.error.issues[0]?.message ?? "bad query" }, { status: 400 });
    }
    const state = await loadState({ vault: parsed.data.vault });
    return Response.json({ vault: state.vault, orders: state.orders, syncedAt: state.syncedAt });
  } catch (err) {
    return Response.json({ error: errorMessage(err) }, { status: 500 });
  }
}
