"use client";

import { useEffect, useState } from "react";
import { liveAwsSetupApi, liveLlmSetupApi } from "./liveApi";
import { SetupChecklist } from "./SetupChecklist";
import type { ChecklistItem } from "@/lib/setup/state";

/** A module's own setup checklist (module settings pages), from GET /api/setup/{module}. */
export function LiveSetupChecklist({ module }: { module: "aws" | "llm" }) {
  const [items, setItems] = useState<ChecklistItem[] | null>(null);
  const [enabled, setEnabled] = useState(true);
  useEffect(() => {
    (module === "aws" ? liveAwsSetupApi : liveLlmSetupApi)
      .status()
      .then((s) => {
        setItems(s.checklist);
        setEnabled(s.state.enabled);
      })
      .catch(() => setItems(null));
  }, [module]);
  if (!items) return null;
  return (
    <SetupChecklist
      items={items}
      module={module}
      href={`/${module}/setup`}
      title={`${module === "aws" ? "AWS" : "LLM"} setup checklist${enabled ? "" : " (module not enabled)"}`}
      always
    />
  );
}
