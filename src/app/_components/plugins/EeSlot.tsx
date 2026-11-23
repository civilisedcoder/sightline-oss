"use client";
/** Renders an Enterprise UI slot from the ee plugin, or a notice when this build has no ee/. */
import Link from "next/link";
import registry from "@ee-entry/ui";
import { SLOT_FEATURE, type EeSlotName, type EeUiSlots } from "@/lib/plugins/ui-contract";

export function EeSlot<K extends EeSlotName>({ name, props }: { name: K; props?: EeUiSlots[K] }) {
  const C = registry[name] as React.ComponentType<EeUiSlots[K]> | undefined;
  if (C) return <C {...((props ?? {}) as EeUiSlots[K])} />;
  return (
    <div className="card">
      <h2>{SLOT_FEATURE[name]} is a Sightline Enterprise feature</h2>
      <p className="muted small">
        This build of Sightline doesn&apos;t include it. See <Link href="/pricing">pricing</Link> for the hosted and self-hosted Enterprise editions.
      </p>
    </div>
  );
}

/** True when this build includes the Enterprise slot (so callers can hide optional panels instead of showing a notice). */
export const hasEeSlot = (name: EeSlotName) => Boolean(registry[name]);

/** True when this build includes ee/ (licence not considered). Community builds hide Enterprise navigation. */
export const IS_ENTERPRISE_BUILD = Object.keys(registry).length > 0;
