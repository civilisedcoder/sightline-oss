"use client";

import { EeSlot } from "@/app/_components/plugins/EeSlot";

/** Enterprise page: rendered by the ee plugin when this build includes it. */
export default function Page() {
  return <EeSlot name="LlmReconciliationView" />;
}
