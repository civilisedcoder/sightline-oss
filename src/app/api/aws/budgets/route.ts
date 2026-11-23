import { NextResponse } from "next/server";
import { STSClient, GetCallerIdentityCommand } from "@aws-sdk/client-sts";
import { authorizeRequest } from "@/lib/auth";
import { fetchAwsBudgets, type AwsBudgetView } from "@/lib/budgets/aws-budgets";
import { BudgetError } from "@/lib/budgets/budgets";
import { createBudget, deleteBudget, demoBudgets, evaluateBudgets, listBudgets } from "@/lib/budgets/service";
import { CostQueryError } from "@/lib/cost-data";
import { costContext } from "@/lib/cost-data/service";
import { getScanStore } from "@/lib/store";
import { awsConfig } from "@/lib/aws/endpoint";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(err: unknown) {
  if (err instanceof BudgetError) return NextResponse.json({ error: err.message }, { status: 400 });
  if (err instanceof CostQueryError) return NextResponse.json({ error: err.message }, { status: err.status });
  console.error("[sightline] budgets failed:", err instanceof Error ? err.name : "error");
  return NextResponse.json({ error: "Budgets request failed" }, { status: 500 });
}

/** GET /api/aws/budgets[?demo=1]: Sightline budgets with actual vs forecast, plus AWS Budgets (read-only). */
export async function GET(request: Request) {
  const auth = await authorizeRequest(request);
  if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });
  const demo = new URL(request.url).searchParams.get("demo") === "1";
  try {
    const store = getScanStore();
    const budgets = demo ? demoBudgets() : await listBudgets(store);
    const ctx = await costContext(store, demo);
    const evaluated = budgets.length ? await evaluateBudgets(budgets, ctx.deps) : { evaluations: [], source: "none", warnings: [] as string[] };
    let aws: AwsBudgetView[] = [];
    let awsStatus: "ok" | "unavailable" | "skipped" = "skipped";
    if (demo) {
      aws = [{ name: "Monthly cost budget", type: "COST", timeUnit: "MONTHLY", limit: 500, actual: 287.4, forecast: 468.9, currency: "USD", percentUsed: 57.5, forecastPercent: 93.8 }];
      awsStatus = "ok";
    } else {
      try {
        const accountId =
          ctx.state?.accountId ?? (await new STSClient(awsConfig(ctx.credentials ? { region: "us-east-1", credentials: ctx.credentials } : { region: "us-east-1" })).send(new GetCallerIdentityCommand({}))).Account;
        if (accountId) {
          aws = await fetchAwsBudgets({ accountId, credentials: ctx.credentials });
          awsStatus = "ok";
        }
      } catch {
        awsStatus = "unavailable";
        evaluated.warnings.push("AWS Budgets could not be read (budgets:ViewBudget not granted, or no credentials).");
      }
    }
    return NextResponse.json({ budgets, ...evaluated, aws, awsStatus, demo }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return fail(err);
  }
}

/** POST /api/aws/budgets: create a Sightline budget (stored in-account; nothing is created in AWS). */
export async function POST(request: Request) {
  const auth = await authorizeRequest(request);
  if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });
  try {
    const body = await request.json().catch(() => {
      throw new BudgetError("Body must be JSON");
    });
    return NextResponse.json(await createBudget(getScanStore(), body), { status: 201 });
  } catch (err) {
    return fail(err);
  }
}

/** DELETE /api/aws/budgets?id=…: remove a Sightline budget. */
export async function DELETE(request: Request) {
  const auth = await authorizeRequest(request);
  if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });
  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!/^[0-9a-f-]{36}$/.test(id)) return NextResponse.json({ error: "id is required" }, { status: 400 });
  try {
    const ok = await deleteBudget(getScanStore(), id);
    return ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "Not found" }, { status: 404 });
  } catch (err) {
    return fail(err);
  }
}
