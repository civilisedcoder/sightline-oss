"use client";

import { useRouter } from "next/navigation";
import { liveAwsSetupApi } from "@/app/_components/setup/liveApi";
import { AwsSetupWizard } from "@/app/_components/setup/AwsSetupWizard";

/** AWS module setup guide: standalone, resumable, progress stored server-side. */
export default function AwsSetupPage() {
  const router = useRouter();
  return (
    <div className="page">
      <header className="page-head">
        <h1>Set up AWS</h1>
        <p className="muted">Connect a read-only role, choose regions and scope, test every permission and run your first AWS scan. Progress is saved as you go.</p>
      </header>
      <AwsSetupWizard api={liveAwsSetupApi} onFinished={() => router.push("/aws")} onExit={() => router.push("/app")} />
    </div>
  );
}
