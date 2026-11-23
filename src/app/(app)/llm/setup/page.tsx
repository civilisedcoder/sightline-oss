"use client";

import { useRouter } from "next/navigation";
import { liveLlmSetupApi } from "@/app/_components/setup/liveApi";
import { LlmSetupWizard } from "@/app/_components/setup/LlmSetupWizard";

/** LLM module setup guide: standalone (no AWS module needed), resumable, progress stored server-side. */
export default function LlmSetupPage() {
  const router = useRouter();
  return (
    <div className="page">
      <header className="page-head">
        <h1>Set up LLM spend</h1>
        <p className="muted">Pick a spend source, connect it read-only, set attribution and budget, and run your first LLM scan. You don&apos;t need the AWS module.</p>
      </header>
      <LlmSetupWizard api={liveLlmSetupApi} onFinished={() => router.push("/llm")} onExit={() => router.push("/app")} />
    </div>
  );
}
