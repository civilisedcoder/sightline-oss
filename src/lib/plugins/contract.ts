/**
 * The open-core plugin contract. Core (AGPL) defines these interfaces and
 * no-op defaults; the Enterprise edition (ee/entry/plugin.ts) implements them.
 * Core code never imports ee/: it calls loadEe(), which imports
 * "@ee-entry/plugin". tsconfig "paths" maps "@ee-entry/*" to ee/entry/* first
 * and to ./no-ee/* when ee/ is absent (honoured by tsc, tsx and Next/Turbopack).
 * Client UI goes the same way through "@ee-entry/ui" and <EeSlot>.
 *
 * Licensing is separate: with ee present, enterprise features are still off
 * unless the licence key enables them (src/lib/licensing).
 */
import type { QueryRunner } from "@/lib/allocation/service";
import type { AiCostSource } from "@/lib/cost-data/ai-source";
import type { PlatformStore } from "@/lib/platform/store";
import type { ApiKeyRecord, ApiScope } from "@/lib/public-api/keys";
import type { ScanResult } from "@/lib/scan-engine/types";
import type { ImportFetcher } from "@/lib/unit-costs/import-error";
import type { Points, UnitMetric } from "@/lib/unit-costs/unit-costs";

/** A Next route handler (request, optional route context). */
export type RouteHandler = (request: Request, context?: unknown) => Promise<Response> | Response;
export type RouteModule = Partial<Record<"GET" | "POST" | "PUT" | "PATCH" | "DELETE", RouteHandler>>;

export interface McpTool {
  name: string;
  title: string;
  description: string;
  scope: ApiScope;
  /** Further scopes the key must also hold (the tool is hidden without them). */
  alsoNeeds?: ApiScope[];
  /** When true the tool never mutates state (default). */
  readOnly?: boolean;
  /** When true the tool deletes or irreversibly replaces something. */
  destructive?: boolean;
  inputSchema: Record<string, unknown>;
  run: (args: Record<string, unknown>, key: ApiKeyRecord) => Promise<unknown>;
}

/** An Enterprise MCP tool, listed right after the core tool named in `after`. */
export interface EeMcpTool extends McpTool {
  after: string;
}

/** The parts of a gross margin result that core exports (PDF / dashboard snapshot) read. */
export interface GrossMarginPoint {
  revenue: number;
  cost: number;
  margin: number;
  marginPct: number | null;
}
export interface GrossMarginSummary {
  currency: string;
  source: string;
  scope: { label: string };
  total: GrossMarginPoint;
  monthly: (GrossMarginPoint & { period: string })[];
  missingDays: string[];
  demoPoints: boolean;
  warnings: string[];
}

export interface EePlugin {
  /** Route handlers by route key (the path under src/app, e.g. "api/ask"). */
  routes: Readonly<Record<string, RouteModule>>;
  /** Enterprise MCP tools (still filtered by licence and key scopes). */
  mcpTools: readonly EeMcpTool[];
  /** AI vendor spend for the cost explorer. */
  aiCostSource(opts: { demo?: boolean }): AiCostSource;
  /** Overlay realised IaC savings on a scan result. */
  overlayScan<T extends ScanResult | undefined | null>(result: T, store?: PlatformStore): Promise<T>;
  /** Daily scheduler jobs. */
  jobs: {
    saasSync(deps: { store: PlatformStore; now: Date }): Promise<{ synced: number; failed: number; skipped?: string }>;
    iacVerify(opts: { now: Date; store: PlatformStore }): Promise<unknown>;
    iacRefresh(store: PlatformStore): Promise<unknown>;
  };
  /** Gross margin for a revenue metric (core PDF / dashboard exports). */
  grossMargin(metricId: string, params: URLSearchParams, opts: { run: QueryRunner; demo?: boolean; store?: PlatformStore }): Promise<GrossMarginSummary>;
  /** Datadog-metrics / Metronome business metric imports. */
  metricImports: {
    listConnections(store: PlatformStore): Promise<{ id: string; kind: string }[]>;
    fetchPoints(m: UnitMetric, range: { start: string; end: string }, deps: { store: PlatformStore; fetcher?: ImportFetcher }): Promise<{ points: Points; warnings: string[]; calls?: number }>;
  };
}
