/**
 * Client UI slots the Enterprise plugin can fill. Core pages render <EeSlot name=… />;
 * ee/entry/ui.tsx maps each name to a (lazily loaded) component. Without ee/ the slot shows
 * an "Enterprise feature" notice. Props are plain wire types so core never imports ee/.
 */
import type { CustomProvider } from "@/lib/custom-providers/store";

export type Period = "daily" | "weekly" | "monthly";

/** What the unit-costs editor needs from a business-metric connection (no keys). */
export interface MetricConnectionOption {
  id: string;
  kind: string;
  name: string;
}

export interface EeUiSlots {
  AskView: Record<string, never>;
  IacReposView: Record<string, never>;
  IacConnectionsView: Record<string, never>;
  IacAuditView: Record<string, never>;
  LlmUsageView: Record<string, never>;
  LlmReconciliationView: Record<string, never>;
  LlmProvidersView: Record<string, never>;
  GrossMarginPanel: { metricId: string; range: { start: string; end: string }; period: Period; demo: boolean; embed?: boolean; reload: number };
  MetricConnectionsPanel: { onChange: (c: MetricConnectionOption[]) => void };
  /** Sync status and "Sync now" for a custom provider filled by a native connector. */
  SaasConnectorNote: { p: CustomProvider; onChanged: () => void };
  /** Admin sections for the native SaaS cost connectors. */
  SaasConnectionsAdmin: { onChanged: () => void };
}

export type EeSlotName = keyof EeUiSlots;
export type EeUiRegistry = { [K in EeSlotName]?: React.ComponentType<EeUiSlots[K]> };

/** Human label for the notice shown when a slot has no implementation. */
export const SLOT_FEATURE: Record<EeSlotName, string> = {
  AskView: "Ask Sightline",
  IacReposView: "IaC remediation",
  IacConnectionsView: "IaC remediation",
  IacAuditView: "IaC remediation",
  LlmUsageView: "LLM usage",
  LlmReconciliationView: "LLM usage",
  LlmProvidersView: "LLM usage",
  GrossMarginPanel: "Gross margin",
  MetricConnectionsPanel: "Business metric imports",
  SaasConnectorNote: "Native SaaS connectors",
  SaasConnectionsAdmin: "Native SaaS connectors",
};
