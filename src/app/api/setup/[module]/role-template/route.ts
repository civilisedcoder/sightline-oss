import { NextResponse } from "next/server";
import { authorizeRequest } from "@/lib/auth";
import { isSetupModuleId } from "@/lib/setup/state";
import { prefilledRoleTemplate } from "@/lib/setup/service";
import { getScanStore } from "@/lib/store";
import { LLM_ROLE_TEMPLATE_FILE_NAME, ROLE_TEMPLATE_FILE_NAME } from "@/lib/setup/role-onboarding";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ module: string }> };

/**
 * GET /api/setup/{aws|llm}/role-template[?bedrock=0|1&logsBucket=…] (admin): download
 * deploy/customer-role/sightline-read-only-role.yaml with the External ID and
 * scanner principal filled in as parameter defaults. The file contains the
 * External ID: keep it private.
 */
export async function GET(request: Request, ctx: Ctx) {
  const auth = await authorizeRequest(request);
  if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });
  const { module } = await ctx.params;
  if ((module !== "aws" && module !== "llm") || !isSetupModuleId(module)) return NextResponse.json({ error: "The CloudFormation template download exists for the AWS and LLM modules." }, { status: 404 });
  const url = new URL(request.url);
  const bedrock = url.searchParams.get("bedrock");
  const logsBucket = url.searchParams.get("logsBucket") ?? "";
  try {
    const body = await prefilledRoleTemplate(
      getScanStore(),
      {
      enableBedrock: bedrock === null ? undefined : bedrock !== "0",
        bedrockInvocationLogBucket: logsBucket,
      },
      module
    );
    return new NextResponse(body, {
      headers: {
        "Content-Type": "application/yaml; charset=utf-8",
        "Content-Disposition": `attachment; filename="${module === "llm" ? LLM_ROLE_TEMPLATE_FILE_NAME : ROLE_TEMPLATE_FILE_NAME}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    const status = (err as { status?: number }).status ?? 500;
    return NextResponse.json({ error: status === 500 ? "Template download failed" : (err as Error).message }, { status });
  }
}
