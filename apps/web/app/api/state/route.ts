import { z } from "zod";
import { loadState } from "@/lib/state";
import { errorMessage } from "@/lib/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z
  .object({
    owner: z.string().regex(/^G[A-Z2-7]{55}$/).optional(),
    vault: z.string().regex(/^C[A-Z2-7]{55}$/).optional(),
  })
  .refine((v) => Boolean(v.owner || v.vault), { message: "owner or vault is required" });

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const parsed = querySchema.safeParse({
      owner: url.searchParams.get("owner") ?? undefined,
      vault: url.searchParams.get("vault") ?? undefined,
    });
    if (!parsed.success) {
      return Response.json({ error: parsed.error.issues[0]?.message ?? "bad query" }, { status: 400 });
    }
    const state = await loadState(parsed.data);
    return Response.json(state);
  } catch (err) {
    return Response.json({ error: errorMessage(err) }, { status: 500 });
  }
}
