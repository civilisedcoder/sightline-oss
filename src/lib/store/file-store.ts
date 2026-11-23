/**
 * File-backed ScanStore (default; no database needed).
 *  - `.data/scan-runs.json`: run metadata, newest first (same format as before).
 *  - `.data/scans/<runId>.json`: full ScanResult for that run.
 * Keeps the newest MAX_STORED_RUNS runs. SIGHTLINE_SCAN_RUN_STORE=memory keeps
 * everything in memory (tests, read-only filesystems).
 */

import { mkdir, readFile, rename, unlink, writeFile } from "fs/promises";
import path from "path";
import type { CostOpportunity } from "@/lib/scan-engine/cost-opportunity";
import { isSetupModuleId, type SetupModuleId, type SetupStateFor } from "@/lib/setup/state";
import type { ScanResult, ScanRun } from "@/lib/scan-engine/types";
import { MAX_STORED_RUNS, matchesFilter, type ScanStore, type ScopeFilter } from "./types";

const RUN_ID_RE = /^[A-Za-z0-9-]{1,100}$/;

export class FileScanStore implements ScanStore {
  readonly kind: "file" | "memory";
  private runs: ScanRun[] = [];
  private results = new Map<string, ScanResult>();
  private loaded = false;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(private readonly dataDir: string | null) {
    this.kind = dataDir ? "file" : "memory";
  }

  private get runsPath() {
    return path.join(this.dataDir!, "scan-runs.json");
  }
  private resultPath(id: string) {
    return path.join(this.dataDir!, "scans", `${id}.json`);
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    if (!this.dataDir) return;
    try {
      const parsed = JSON.parse(await readFile(this.runsPath, "utf8")) as { runs?: ScanRun[] };
      if (Array.isArray(parsed.runs)) {
        const known = new Set(this.runs.map((r) => r.id));
        this.runs.push(...parsed.runs.filter((r) => r?.id && !known.has(r.id)));
        this.runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
        this.runs.splice(MAX_STORED_RUNS);
      }
    } catch {
      // Missing / unreadable: start empty.
    }
  }

  private async readResult(id: string): Promise<ScanResult | undefined> {
    const cached = this.results.get(id);
    if (cached) return cached;
    if (!this.dataDir || !RUN_ID_RE.test(id)) return undefined;
    try {
      const r = JSON.parse(await readFile(this.resultPath(id), "utf8")) as ScanResult;
      this.cacheResult(id, r);
      return r;
    } catch {
      return undefined; // Legacy metadata-only run.
    }
  }

  /** Bounded LRU of parsed results (memory mode keeps everything). */
  private cacheResult(id: string, r: ScanResult) {
    this.results.delete(id);
    this.results.set(id, r);
    if (!this.dataDir) return;
    while (this.results.size > 10) this.results.delete(this.results.keys().next().value!);
  }

  private async atomicWrite(file: string, data: string) {
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, data, { encoding: "utf8", mode: 0o600 });
    await rename(tmp, file);
  }

  async saveScan(result: ScanResult): Promise<void> {
    await this.load();
    const run = result.scanRun;
    if (!RUN_ID_RE.test(run.id)) throw new Error("Invalid scan run id");
    this.runs = [run, ...this.runs.filter((r) => r.id !== run.id)];
    const dropped = this.runs.splice(MAX_STORED_RUNS);
    for (const d of dropped) this.results.delete(d.id);
    this.cacheResult(run.id, result);
    if (!this.dataDir) return;
    const dir = this.dataDir;
    const snapshot = JSON.stringify({ runs: this.runs }, null, 2);
    this.writeChain = this.writeChain.then(async () => {
      await mkdir(path.join(dir, "scans"), { recursive: true, mode: 0o700 });
      await this.atomicWrite(this.resultPath(run.id), JSON.stringify(result));
      await this.atomicWrite(this.runsPath, snapshot);
      for (const d of dropped) await unlink(this.resultPath(d.id)).catch(() => undefined);
    });
    await this.writeChain;
  }

  async listRuns(limit = 20): Promise<ScanRun[]> {
    await this.load();
    return this.runs.slice(0, Math.max(0, limit));
  }

  async getRun(runId: string): Promise<ScanRun | undefined> {
    await this.load();
    return this.runs.find((r) => r.id === runId);
  }

  async getScan(runId: string): Promise<ScanResult | undefined> {
    await this.load();
    if (!this.runs.some((r) => r.id === runId)) return undefined;
    return this.readResult(runId);
  }

  async getLatestScan(filter: ScopeFilter = {}): Promise<ScanResult | undefined> {
    await this.load();
    for (const run of this.runs) {
      if (run.status === "running" || !matchesFilter(run, filter)) continue;
      const r = await this.readResult(run.id);
      if (r) return r;
    }
    return undefined;
  }

  async findOpportunity(id: string): Promise<CostOpportunity | undefined> {
    await this.load();
    for (const run of this.runs) {
      const r = await this.readResult(run.id);
      const o = r?.opportunities?.find((x) => x.id === id);
      if (o) return o;
    }
    return undefined;
  }

  private setup = new Map<SetupModuleId, unknown>();
  private setupLoaded = new Set<SetupModuleId>();

  /** `.data/setup-<module>.json` (0600); in memory when dataDir is null. */
  async getSetupState<M extends SetupModuleId>(moduleId: M): Promise<SetupStateFor<M> | undefined> {
    if (!isSetupModuleId(moduleId)) throw new Error("Unknown setup module");
    if (!this.setupLoaded.has(moduleId) && this.dataDir) {
      this.setupLoaded.add(moduleId);
      try {
        this.setup.set(moduleId, JSON.parse(await readFile(path.join(this.dataDir, `setup-${moduleId}.json`), "utf8")));
      } catch {
        this.setup.delete(moduleId);
      }
    }
    return this.setup.get(moduleId) as SetupStateFor<M> | undefined;
  }

  async saveSetupState<M extends SetupModuleId>(moduleId: M, state: SetupStateFor<M>): Promise<void> {
    if (!isSetupModuleId(moduleId)) throw new Error("Unknown setup module");
    this.setup.set(moduleId, state);
    this.setupLoaded.add(moduleId);
    if (!this.dataDir) return;
    const dir = this.dataDir;
    const data = JSON.stringify(state, null, 2);
    this.writeChain = this.writeChain.then(async () => {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await this.atomicWrite(path.join(dir, `setup-${moduleId}.json`), data);
    });
    await this.writeChain;
  }
}
