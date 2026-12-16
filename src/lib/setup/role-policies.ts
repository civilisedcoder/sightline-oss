/**
 * IAM policies for the read-only customer role, derived from the CloudFormation
 * template deploy/customer-role/sightline-read-only-role.yaml (embedded at build
 * time by scripts/generate-role-template.ts). The AWS setup guide's CloudFormation
 * and manual-console tabs both use these functions, and a unit test compares the
 * console-steps JSON with the template, so they cannot drift.
 *
 * Pure and isomorphic (no Node APIs): safe in client components.
 */
import { CUSTOMER_ROLE_MODEL } from "./generated/customer-role-template";
import { BEDROCK_ROLE_MODEL } from "./generated/bedrock-role-template";

type Json = Record<string, unknown>;

export interface RoleTemplateModel {
  parameters: Record<string, { Default?: unknown; AllowedValues?: unknown[]; AllowedPattern?: string }>;
  conditions: Record<string, unknown>;
  role: { RoleName: unknown; AssumeRolePolicyDocument: Json; Policies: unknown[] };
  outputs: string[];
}

export interface RoleOptions {
  scannerPrincipalArn: string;
  externalId: string;
  roleName?: string;
  /** Template default is "true": read-only Bedrock listing for the LLM module. */
  enableBedrock?: boolean;
  /** Optional Bedrock invocation-log bucket (template default ""). */
  bedrockInvocationLogBucket?: string;
  /** Account that owns the invocation-log bucket (${AWS::AccountId} in the template). */
  accountId?: string;
  partition?: string;
}

export const ROLE_TEMPLATE = CUSTOMER_ROLE_MODEL as unknown as RoleTemplateModel;
export const DEFAULT_ROLE_NAME = String(ROLE_TEMPLATE.parameters.RoleName?.Default ?? "SightlineReadOnly");
export const DEFAULT_ENABLE_BEDROCK = String(ROLE_TEMPLATE.parameters.EnableBedrock?.Default ?? "true") === "true";

/** The LLM module's dedicated Bedrock read-only role (deploy/llm-bedrock-role/sightline-bedrock-read-only-role.yaml). */
export const LLM_ROLE_TEMPLATE = BEDROCK_ROLE_MODEL as unknown as RoleTemplateModel;
export const LLM_DEFAULT_ROLE_NAME = String(LLM_ROLE_TEMPLATE.parameters.RoleName?.Default ?? "SightlineBedrockReadOnly");

/** Which module's role the policies are derived for. */
export type RoleModule = "aws" | "llm";
const templateFor = (m: RoleModule): RoleTemplateModel => (m === "llm" ? LLM_ROLE_TEMPLATE : ROLE_TEMPLATE);

const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

interface Ctx {
  params: Record<string, string>;
  accountId: string;
  partition: string;
}

function evalCondition(name: string, ctx: Ctx, model: RoleTemplateModel): boolean {
  const c = model.conditions[name];
  return Boolean(evalValue(c, ctx, model));
}

function sub(template: string, ctx: Ctx): string {
  return template.replace(/\$\{([^}]+)\}/g, (_m, key: string) => {
    if (key === "AWS::AccountId") return ctx.accountId;
    if (key === "AWS::Partition") return ctx.partition;
    if (key in ctx.params) return ctx.params[key]!;
    return `\${${key}}`;
  });
}

/** Resolve CFN intrinsics for the subset the customer-role template uses. */
export function evalValue(v: unknown, ctx: Ctx, model: RoleTemplateModel = ROLE_TEMPLATE): unknown {
  if (Array.isArray(v)) return v.map((x) => evalValue(x, ctx, model)).filter((x) => x !== NO_VALUE);
  if (!isObj(v)) return v;
  if ("Ref" in v) {
    const r = String(v.Ref);
    if (r === "AWS::NoValue") return NO_VALUE;
    if (r === "AWS::AccountId") return ctx.accountId;
    if (r === "AWS::Partition") return ctx.partition;
    return ctx.params[r] ?? "";
  }
  if ("Fn::Sub" in v) {
    const s = v["Fn::Sub"];
    if (typeof s === "string") return sub(s, ctx);
    if (Array.isArray(s)) {
      const vars = (s[1] ?? {}) as Record<string, unknown>;
      return String(s[0]).replace(/\$\{([^}]+)\}/g, (m, key: string) => (key in vars ? String(evalValue(vars[key], ctx, model)) : sub(m, ctx)));
    }
  }
  if ("Fn::Equals" in v) {
    const [a, b] = (v["Fn::Equals"] as unknown[]).map((x) => evalValue(x, ctx, model));
    return String(a) === String(b);
  }
  if ("Fn::Not" in v) return !evalValue((v["Fn::Not"] as unknown[])[0], ctx, model);
  if ("Fn::If" in v) {
    const [cond, t, f] = v["Fn::If"] as [string, unknown, unknown];
    return evalValue(evalCondition(cond, ctx, model) ? t : f, ctx, model);
  }
  const out: Json = {};
  for (const [k, x] of Object.entries(v)) {
    const e = evalValue(x, ctx, model);
    if (e !== NO_VALUE) out[k] = e;
  }
  return out;
}

const NO_VALUE = Symbol("AWS::NoValue");

function ctxFor(o: RoleOptions, m: RoleModule = "aws"): Ctx {
  return {
    params: {
      ExternalId: o.externalId,
      ScannerPrincipalArn: o.scannerPrincipalArn,
      RoleName: o.roleName ?? (m === "llm" ? LLM_DEFAULT_ROLE_NAME : DEFAULT_ROLE_NAME),
      EnableBedrock: (o.enableBedrock ?? DEFAULT_ENABLE_BEDROCK) ? "true" : "false",
      BedrockInvocationLogBucket: o.bedrockInvocationLogBucket ?? "",
    },
    accountId: o.accountId ?? "<ACCOUNT_ID>",
    partition: o.partition ?? "aws",
  };
}

/** Trust policy of the role (who may assume it, with the External ID condition). */
export function roleTrustPolicy(o: RoleOptions, m: RoleModule = "aws"): Json {
  return evalValue(templateFor(m).role.AssumeRolePolicyDocument, ctxFor(o, m), templateFor(m)) as Json;
}

export interface RolePolicy {
  name: string;
  document: Json;
}

/** Permissions policies attached to the role (inline in the template), conditions resolved. */
export function rolePermissionPolicies(o: RoleOptions, m: RoleModule = "aws"): RolePolicy[] {
  const resolved = evalValue(templateFor(m).role.Policies, ctxFor(o, m), templateFor(m)) as { PolicyName: string; PolicyDocument: Json }[];
  return resolved.map((p) => ({ name: p.PolicyName, document: p.PolicyDocument }));
}

export const prettyJson = (v: unknown) => JSON.stringify(v, null, 2);

/** ExternalId allowed pattern from the template (AWS: 2–1224 chars of [\w+=,.@:/-]). */
export function isValidExternalId(v: string): boolean {
  const pattern = ROLE_TEMPLATE.parameters.ExternalId?.AllowedPattern;
  return v.length >= 2 && v.length <= 1224 && (pattern ? new RegExp(pattern).test(v) : /^[\w+=,.@:/-]+$/.test(v));
}

export function isValidRoleName(v: string): boolean {
  return /^[\w+=,.@-]{1,64}$/.test(v);
}

export function isValidLogBucket(v: string): boolean {
  const pattern = ROLE_TEMPLATE.parameters.BedrockInvocationLogBucket?.AllowedPattern ?? "^[a-z0-9.*-]{0,63}$";
  return new RegExp(pattern).test(v);
}
