/**
 * Writes docs/permissions.md from the IAM role templates Sightline scans with, so the
 * published permission list is exactly what the templates grant. `--check` fails if the
 * page is stale. src/lib/security/__tests__/role-templates.test.ts also fails if any
 * template grants an action that is not a read (Describe/List/Get/…) or one of the
 * documented exceptions below.
 *   npx tsx scripts/generate-permissions-doc.ts [--check]
 */
import fs from "node:fs";

export const ROLE_TEMPLATES: { file: string; title: string; use: string }[] = [
  { file: "deploy/customer-role/sightline-read-only-role.yaml", title: "Read-only connection role (AssumeRole)", use: "The role Sightline assumes in your account, with an External ID, for AWS scans, Cost Explorer and optional Bedrock spend." },
  { file: "deploy/in-account/cloudformation/sightline-scanner.yaml", title: "In-account scanner role", use: "The role Sightline uses when it runs inside your account (credential mode in-account). Optional features add their statements only when you set their parameter." },
  { file: "deploy/in-account/cloudformation/sightline-member-role.yaml", title: "Organization member role", use: "Deployed into member accounts so an organization scan can chain into them (trusts the scanner role, same External ID)." },
  { file: "deploy/llm-bedrock-role/sightline-bedrock-read-only-role.yaml", title: "Bedrock spend role (LLM module)", use: "A dedicated read-only role for the LLM module when you do not want to reuse the AWS connection role." },
  { file: "deploy/customer-role/sightline-plan-read-only-role.yaml", title: "IaC agent plan role (Sightline Enterprise, optional)", use: "Lets the IaC agent run `terraform plan -lock=false` for one Terraform root. Uses the AWS-managed ReadOnlyAccess policy (also applied as a session policy) plus read access to the state bucket; no apply and no state-lock writes." },
];

/** Read verbs. Anything else must be an explicit, documented exception. */
export const READ_VERB = /^(Describe|List|Get|View|BatchGet|Lookup|Search|Select)/;
export const EXCEPTIONS: Record<string, string> = {
  "sts:AssumeRole": "Trust policies, and organization scans chaining into member accounts (same organization, External ID).",
  "bedrock:InvokeModel": "Only when you set BedrockModelId for the optional AI explainer, and only on that model. It explains results; it never calculates them.",
  "kms:GenerateDataKey": "Only when you set SecretsKmsKeyArn: envelope-encrypts Sightline's own stored secrets with your key (encryption-context condition).",
  "kms:Decrypt": "Same key and condition as above, to read those secrets back.",
};

/** Every IAM action string in a CloudFormation template (list items and inline `Action: x:y`). */
export function templateActions(file: string): string[] {
  const src = fs.readFileSync(file, "utf8");
  const out = new Set<string>();
  for (const m of src.matchAll(/^\s*(?:-\s+|Action:\s+)["']?([a-z0-9-]+:[A-Za-z*]+)["']?\s*$/gm)) out.add(m[1]!);
  // Flow style: Action: [a:B, c:D]
  for (const m of src.matchAll(/Action:\s*\[([^\]]+)\]/g)) for (const a of m[1]!.split(",")) out.add(a.trim().replace(/^["']|["']$/g, ""));
  return [...out].sort();
}

export const nonReadActions = (actions: string[]) => actions.filter((a) => !READ_VERB.test(a.split(":")[1]!));

export function permissionsDoc(): string {
  let md = `# AWS permissions (least privilege)

Sightline scans are read-only. This page is generated from the role templates in \`deploy/\` (\`npm run permissions-doc\`), so it lists exactly what they grant. A unit test fails the build if a template ever grants an action that is not a read (\`Describe*\`, \`List*\`, \`Get*\`, \`View*\`, …) or one of the exceptions below.

Review the template before you deploy it. Optional statements are added only when you set their parameter; the lists below include them.

## Exceptions to read-only

| Action | Why |
|---|---|
${Object.entries(EXCEPTIONS).map(([a, why]) => `| \`${a}\` | ${why} |`).join("\n")}

No template grants a write to EC2, S3, RDS, IAM, Organizations, Cost Explorer or any other service you run. Recommendations are applied by you (or, in Sightline Enterprise, proposed as review-only pull requests in your IaC repository).

Cost Explorer API requests are billed by AWS ($0.01 each); a scan makes a small, bounded number of them.
`;
  for (const t of ROLE_TEMPLATES) {
    if (!fs.existsSync(t.file)) continue;
    const actions = templateActions(t.file);
    const byService = new Map<string, string[]>();
    for (const a of actions) {
      const [svc, verb] = a.split(":") as [string, string];
      byService.set(svc, [...(byService.get(svc) ?? []), verb]);
    }
    const managed = [...fs.readFileSync(t.file, "utf8").matchAll(/:iam::aws:policy\/([A-Za-z]+)/g)].map((m) => m[1]!);
    md += `\n## ${t.title}\n\n${t.use} Template: [\`${t.file}\`](../${t.file}).\n\n`;
    if (managed.length) md += `AWS-managed policies: ${[...new Set(managed)].map((p) => `\`${p}\``).join(", ")}. Inline actions:\n\n`;
    md += "| Service | Actions |\n|---|---|\n";
    for (const [svc, verbs] of [...byService].sort(([a], [b]) => a.localeCompare(b))) md += `| \`${svc}\` | ${verbs.map((v) => `\`${v}\``).join(", ")} |\n`;
  }
  return md;
}

if (process.argv[1]?.endsWith("generate-permissions-doc.ts")) {
  const file = "docs/permissions.md";
  const next = permissionsDoc();
  if (process.argv.includes("--check")) {
    if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== next) {
      console.error(`${file} is stale; run npm run permissions-doc`);
      process.exitCode = 1;
    }
  } else fs.writeFileSync(file, next);
}
