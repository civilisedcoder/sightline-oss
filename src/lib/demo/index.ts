/**
 * Static demo dataset for the public landing page and /demo.
 * Generated from scan-engine fixtures by scripts/generate-demo-data.ts —
 * never from a live scan. Public routes import ONLY this module, so they
 * cannot expose real account data or call any API.
 */
import type { ScanResult, ScanRun } from "@/lib/scan-engine/types";
import raw from "./demo-data.json";

interface DemoData {
  generatedFrom: "fixtures";
  result: ScanResult;
  /** Older runs shown in scan history after result.scanRun. */
  extraRuns: ScanRun[];
}

const data = raw as unknown as DemoData;

export const DEMO_RESULT: ScanResult = data.result;
export const DEMO_RUNS: ScanRun[] = [data.result.scanRun, ...data.extraRuns];
export const DEMO_SOURCE = data.generatedFrom;
