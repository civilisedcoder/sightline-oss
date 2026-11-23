/**
 * Read attribute values from one side (before/after) of a plan resource
 * change, honouring Terraform's unknown and sensitive markers so the estimator
 * never prices a value it can't see and never echoes a sensitive one.
 */
import type { PlanResourceChange } from "./types";

export type AttrRead =
  | { status: "known"; value: unknown }
  | { status: "absent" }
  | { status: "unknown" }
  | { status: "sensitive" };

type Path = (string | number)[];

function dig(root: unknown, path: Path): unknown {
  let cur: unknown = root;
  for (const p of path) {
    if (cur === true) return true; // a whole subtree marked unknown/sensitive
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    cur = (cur as Record<string | number, unknown>)[p];
  }
  return cur;
}

export class StateView {
  constructor(
    private readonly values: Record<string, unknown>,
    private readonly unknown: unknown,
    private readonly sensitive: unknown
  ) {}

  static of(rc: PlanResourceChange, side: "before" | "after"): StateView | undefined {
    const v = side === "before" ? rc.change.before : rc.change.after;
    if (!v || typeof v !== "object") return undefined;
    return new StateView(v, side === "after" ? rc.change.after_unknown : undefined, side === "before" ? rc.change.before_sensitive : rc.change.after_sensitive);
  }

  get(...path: Path): AttrRead {
    if (dig(this.sensitive, path) === true) return { status: "sensitive" };
    if (dig(this.unknown, path) === true) return { status: "unknown" };
    const v = dig(this.values, path);
    if (v === undefined || v === null) return { status: "absent" };
    return { status: "known", value: v };
  }

  /** Known non-empty string, else undefined. */
  str(...path: Path): string | undefined {
    const r = this.get(...path);
    return r.status === "known" && typeof r.value === "string" && r.value !== "" ? r.value : undefined;
  }

  /** Known finite number (numeric strings accepted), else undefined. */
  num(...path: Path): number | undefined {
    const r = this.get(...path);
    if (r.status !== "known") return undefined;
    const n = typeof r.value === "number" ? r.value : typeof r.value === "string" && r.value.trim() !== "" ? Number(r.value) : NaN;
    return Number.isFinite(n) ? n : undefined;
  }

  bool(...path: Path): boolean | undefined {
    const r = this.get(...path);
    return r.status === "known" && typeof r.value === "boolean" ? r.value : undefined;
  }

  /** Length of a known list attribute (0 when absent), or undefined when unknown/sensitive. */
  listLength(...path: Path): number | undefined {
    const r = this.get(...path);
    if (r.status === "absent") return 0;
    if (r.status !== "known") return undefined;
    return Array.isArray(r.value) ? r.value.length : undefined;
  }
}
