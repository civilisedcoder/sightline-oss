import { NextResponse } from "next/server";
import { authorizeRequest } from "@/lib/auth";
import { PAYMENTS, TERMS, fixtureCommitments, type CommitmentResult, type Payment, type Term } from "@/lib/commitments/commitments";
import { getCachedCommitments } from "@/lib/commitments/service";
import { costContext } from "@/lib/cost-data/service";
import { getScanStore } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/aws/commitments?term=ONE_YEAR|THREE_YEARS&payment=NO_UPFRONT|PARTIAL_UPFRONT|ALL_UPFRONT[&demo=1][&refresh=1]
 * RI / Savings Plans coverage, utilisation and purchase recommendations as
 * CostOpportunity items (category "commitment"). Recommend only, never purchase.
 */
export async function GET(request: Request) {
  const auth = await authorizeRequest(request);
  if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });
  const p = new URL(request.url).searchParams;
  const term = (p.get("term") ?? "ONE_YEAR") as Term;
  const payment = (p.get("payment") ?? "NO_UPFRONT") as Payment;
  if (!TERMS.includes(term) || !PAYMENTS.includes(payment)) return NextResponse.json({ error: "Invalid term or payment option" }, { status: 400 });
  try {
    let result: CommitmentResult;
    if (p.get("demo") === "1") result = fixtureCommitments(term, payment);
    else {
      const ctx = await costContext(getScanStore(), false);
      result = await getCachedCommitments({ term, payment, credentials: ctx.credentials, refresh: p.get("refresh") === "1" });
    }
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[sightline] commitments failed:", err instanceof Error ? err.name : "error");
    return NextResponse.json({ error: "Commitment recommendations are unavailable" }, { status: 502 });
  }
}
