/**
 * Parsers for the public AWS Price List bulk offer files (no credentials, no
 * cost): https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/<Offer>/current/<region>/index.csv
 *
 * Each collector receives rows one at a time from the streaming CSV reader and
 * keeps only the handful of prices Sightline uses. The same filters as the
 * bundled tables apply (On-Demand, AWS Region only, Linux / shared tenancy /
 * no pre-installed software for EC2, licence-free engines for RDS). A key whose
 * rows disagree is dropped rather than guessed, so the bundled price stays.
 */
import type { LlmPrice } from "@/lib/llm-prices";
import { K } from "./keys";

export const AWS_OFFERS = {
  "aws-ec2": "AmazonEC2",
  "aws-rds": "AmazonRDS",
  "aws-eks": "AmazonEKS",
  "aws-elb": "AWSELB",
  "aws-cloudwatch": "AmazonCloudWatch",
} as const;
export type AwsPriceSource = keyof typeof AWS_OFFERS;
export const BEDROCK_OFFERS = ["AmazonBedrock", "AmazonBedrockFoundationModels"] as const;

/** Usage-type region prefixes (us-east-1 rows usually carry none). */
export const REGION_PREFIX: Record<string, string[]> = {
  "us-east-1": ["", "USE1"], "us-east-2": ["USE2"], "us-west-1": ["USW1"], "us-west-2": ["USW2"],
  "ca-central-1": ["CAN1"], "ca-west-1": ["CAW1"], "sa-east-1": ["SAE1"], "mx-central-1": ["MXC1"],
  "eu-west-1": ["EU", "EUW1"], "eu-west-2": ["EUW2"], "eu-west-3": ["EUW3"], "eu-central-1": ["EUC1"], "eu-central-2": ["EUC2"],
  "eu-north-1": ["EUN1"], "eu-south-1": ["EUS1"], "eu-south-2": ["EUS2"],
  "ap-northeast-1": ["APN1"], "ap-northeast-2": ["APN2"], "ap-northeast-3": ["APN3"], "ap-southeast-1": ["APS1"], "ap-southeast-2": ["APS2"],
  "ap-southeast-3": ["APS4"], "ap-southeast-4": ["APS6"], "ap-southeast-5": ["APS7"], "ap-southeast-7": ["APS9"], "ap-south-1": ["APS3"], "ap-south-2": ["APS5"], "ap-east-1": ["APE1"],
  "me-south-1": ["MES1"], "me-central-1": ["MEC1"], "il-central-1": ["ILC1"], "af-south-1": ["AFS1"],
};

export const REGION_RE = /^[a-z]{2}(-gov)?-[a-z]+-\d$/;
const ALL_PREFIXES = new Set(Object.values(REGION_PREFIX).flat().filter(Boolean));

/** Usage type without its region prefix, or undefined when the prefix belongs to another region. */
export function bareUsage(usage: string, region: string): string | undefined {
  const prefixes = REGION_PREFIX[region];
  const m = /^([A-Z]{2,4}\d?)-(.+)$/.exec(usage);
  if (prefixes) {
    if (m && prefixes.includes(m[1]!)) return m[2];
    // Unprefixed rows belong to us-east-1; another region's prefix never does.
    return prefixes.includes("") && !(m && ALL_PREFIXES.has(m[1]!)) ? usage : undefined;
  }
  return m ? m[2] : usage;
}

type Get = (column: string) => string;

/** Collects key → price with conflict detection. */
class Prices {
  private values = new Map<string, Set<number>>();
  add(key: string, v: number) {
    const s = this.values.get(key) ?? new Set<number>();
    s.add(Math.round(v * 1e10) / 1e10);
    this.values.set(key, s);
  }
  result(): { prices: Record<string, number>; conflicts: string[] } {
    const prices: Record<string, number> = {};
    const conflicts: string[] = [];
    for (const [k, s] of this.values) {
      if (s.size === 1) prices[k] = [...s][0]!;
      else conflicts.push(k);
    }
    return { prices, conflicts: conflicts.sort() };
  }
}

/** Common row filter: On-Demand, USD, AWS Region, first (or only) tier, positive price. */
function baseRow(get: Get): number | undefined {
  if (get("TermType") !== "OnDemand" || get("Currency") !== "USD") return undefined;
  const loc = get("Location Type");
  if (loc && loc !== "AWS Region") return undefined;
  const start = get("StartingRange");
  if (start && start !== "0") return undefined;
  const v = Number(get("PricePerUnit"));
  return Number.isFinite(v) && v > 0 ? v : undefined;
}

export interface Collector {
  onRow(get: Get): void;
  result(): { prices: Record<string, number>; conflicts: string[] };
}

const EBS_VOLUMES = new Set(["gp2", "gp3", "io1", "io2", "st1", "sc1", "standard"]);
const IO2_TIERS: Record<string, number | "inf"> = { "EBS:VolumeP-IOPS.io2": 32000, "EBS:VolumeP-IOPS.io2.tier2": 64000, "EBS:VolumeP-IOPS.io2.tier3": "inf" };

export function ec2Collector(region: string): Collector {
  const p = new Prices();
  return {
    onRow(get) {
      const v = baseRow(get);
      if (v === undefined) return;
      const u = bareUsage(get("usageType"), region);
      if (!u) return;
      const unit = get("Unit");
      const pf = get("Product Family");
      if (pf === "Compute Instance") {
        const type = get("Instance Type");
        if (!type || u !== `BoxUsage:${type}` || unit !== "Hrs") return;
        if (get("Operating System") !== "Linux" || get("Tenancy") !== "Shared" || get("Pre Installed S/W") !== "NA") return;
        if (get("CapacityStatus") !== "Used" || get("License Model") !== "No License required") return;
        p.add(K.ec2(region, type), v);
        return;
      }
      if (pf === "NAT Gateway") {
        if (u === "NatGateway-Hours" && unit === "Hrs") p.add(K.natHour(region), v);
        else if (u === "NatGateway-Bytes" && unit === "GB") p.add(K.natGb(region), v);
        return;
      }
      if (/^EBS:VolumeUsage(\.(gp2|gp3|piops|io2|st1|sc1))?$/.test(u) && (unit === "GB-Mo" || unit === "GB-month")) {
        const vol = get("Volume API Name");
        if (EBS_VOLUMES.has(vol)) p.add(K.ebs(region, vol), v);
        return;
      }
      if (u === "EBS:VolumeP-IOPS.gp3" && unit === "IOPS-Mo") p.add(K.gp3Iops(region), v);
      else if (u === "EBS:VolumeP-Throughput.gp3" && unit === "GiBps-mo") p.add(K.gp3MiBps(region), v / 1024);
      else if (u === "EBS:VolumeP-IOPS.piops" && unit === "IOPS-Mo") p.add(K.ebsPiops(region, "io1", "inf"), v);
      else if (IO2_TIERS[u] !== undefined && unit === "IOPS-Mo") p.add(K.ebsPiops(region, "io2", IO2_TIERS[u]!), v);
    },
    result: () => p.result(),
  };
}

const RDS_ENGINES: Record<string, string> = { MySQL: "mysql", PostgreSQL: "postgres", MariaDB: "mariadb" };
const RDS_STORAGE: Record<string, (r: string) => string> = {
  "RDS:GP2-Storage": (r) => K.svc(r, "rdsStoragePerGBMonth.gp2"),
  "RDS:GP3-Storage": (r) => K.svc(r, "rdsStoragePerGBMonth.gp3"),
  "RDS:Multi-AZ-GP2-Storage": (r) => K.svc(r, "rdsMultiAzStoragePerGBMonth.gp2"),
  "RDS:Multi-AZ-GP3-Storage": (r) => K.svc(r, "rdsMultiAzStoragePerGBMonth.gp3"),
  "RDS:ChargedBackupUsage": (r) => K.svc(r, "rdsSnapshotPerGBMonth"),
  "RDS:PIOPS-Storage": (r) => K.rdsExtra(r, "single", "piopsStoragePerGBMonth"),
  "RDS:PIOPS": (r) => K.rdsExtra(r, "single", "piopsPerIopsMonth"),
  "RDS:StorageUsage": (r) => K.rdsExtra(r, "single", "magneticPerGBMonth"),
  "RDS:GP3-PIOPS": (r) => K.rdsExtra(r, "single", "gp3ExtraIopsMonth"),
  "RDS:GP3-Throughput": (r) => K.rdsExtra(r, "single", "gp3ExtraMiBpsMonth"),
  "RDS:Multi-AZ-PIOPS-Storage": (r) => K.rdsExtra(r, "multi", "piopsStoragePerGBMonth"),
  "RDS:Multi-AZ-PIOPS": (r) => K.rdsExtra(r, "multi", "piopsPerIopsMonth"),
  "RDS:Multi-AZ-StorageUsage": (r) => K.rdsExtra(r, "multi", "magneticPerGBMonth"),
  "RDS:Multi-AZ-GP3-PIOPS": (r) => K.rdsExtra(r, "multi", "gp3ExtraIopsMonth"),
  "RDS:Multi-AZ-GP3-Throughput": (r) => K.rdsExtra(r, "multi", "gp3ExtraMiBpsMonth"),
};

export function rdsCollector(region: string): Collector {
  const p = new Prices();
  return {
    onRow(get) {
      const v = baseRow(get);
      if (v === undefined) return;
      const u = bareUsage(get("usageType"), region);
      if (!u) return;
      if (get("Product Family") === "Database Instance") {
        const eng = RDS_ENGINES[get("Database Engine")];
        const dep = get("Deployment Option") === "Single-AZ" ? "single" : get("Deployment Option") === "Multi-AZ" ? "multi" : undefined;
        const cls = get("Instance Type");
        if (!eng || !dep || !cls.startsWith("db.") || get("License Model") !== "No license required" || get("Unit") !== "Hrs") return;
        if (!/^(InstanceUsage|Multi-AZUsage):db\./.test(u)) return;
        p.add(K.rdsInstance(region, eng, dep, cls), v);
        return;
      }
      const key = RDS_STORAGE[u];
      if (key && get("Database Engine") === "Any") p.add(key(region), v);
    },
    result: () => p.result(),
  };
}

export function eksCollector(region: string): Collector {
  const p = new Prices();
  return {
    onRow(get) {
      const v = baseRow(get);
      const u = v === undefined ? undefined : bareUsage(get("usageType"), region);
      if (u === "AmazonEKS-Hours:perCluster") p.add(K.svc(region, "eksClusterPerHour"), v!);
      else if (u === "AmazonEKS-Hours:extendedSupport") p.add(K.svc(region, "eksExtendedSupportExtraPerHour"), v!);
    },
    result: () => p.result(),
  };
}

export function elbCollector(region: string): Collector {
  const p = new Prices();
  return {
    onRow(get) {
      const v = baseRow(get);
      if (v === undefined || get("Product Family") !== "Load Balancer-Application" || get("Unit") !== "Hrs") return;
      if (bareUsage(get("usageType"), region) === "LoadBalancerUsage") p.add(K.svc(region, "albPerHour"), v);
    },
    result: () => p.result(),
  };
}

export function cloudwatchCollector(region: string): Collector {
  const p = new Prices();
  return {
    onRow(get) {
      const v = baseRow(get);
      if (v === undefined || get("Unit") !== "GB-Mo") return;
      if (bareUsage(get("usageType"), region) === "TimedStorage-ByteHrs") p.add(K.svc(region, "logsStoragePerGBMonth"), v);
    },
    result: () => p.result(),
  };
}

export const COLLECTORS: Record<AwsPriceSource, (region: string) => Collector> = {
  "aws-ec2": ec2Collector,
  "aws-rds": rdsCollector,
  "aws-eks": eksCollector,
  "aws-elb": elbCollector,
  "aws-cloudwatch": cloudwatchCollector,
};

/** Bedrock display name → (provider, family, tier), as in scripts/gen-bedrock-llm-prices.py. */
export const BEDROCK_MODELS: Record<string, [string, string, number]> = {
  "Claude 3 Haiku": ["Anthropic", "claude", 1], "Claude 3.5 Haiku": ["Anthropic", "claude", 2],
  "Claude Haiku 4.5": ["Anthropic", "claude", 3], "Claude 3.5 Sonnet": ["Anthropic", "claude", 4],
  "Claude 3.5 Sonnet v2": ["Anthropic", "claude", 4], "Claude 3.7 Sonnet": ["Anthropic", "claude", 4],
  "Claude Sonnet 4": ["Anthropic", "claude", 4], "Claude Sonnet 4.5": ["Anthropic", "claude", 4],
  "Claude Sonnet 4.6": ["Anthropic", "claude", 4], "Claude Sonnet 5": ["Anthropic", "claude", 4],
  "Claude Opus 4": ["Anthropic", "claude", 5], "Claude Opus 4.1": ["Anthropic", "claude", 5],
  "Claude Opus 4.5": ["Anthropic", "claude", 5], "Claude Opus 4.6": ["Anthropic", "claude", 5],
  "Claude Opus 4.7": ["Anthropic", "claude", 5], "Claude Opus 4.8": ["Anthropic", "claude", 5],
  "Claude Opus 5": ["Anthropic", "claude", 5], "Claude Opus 5.5": ["Anthropic", "claude", 5],
  "Claude Sonnet 5.5": ["Anthropic", "claude", 4], "Claude Haiku 5.5": ["Anthropic", "claude", 3],
  "Nova Micro": ["Amazon", "nova", 1], "Nova Lite": ["Amazon", "nova", 2], "Nova Pro": ["Amazon", "nova", 3],
  "Nova Premier": ["Amazon", "nova", 4], "Nova 2.0 Lite": ["Amazon", "nova-2", 1], "Nova 2.0 Pro": ["Amazon", "nova-2", 2],
  "Llama 3.2 1B": ["Meta", "llama", 1], "Llama 3.2 3B": ["Meta", "llama", 2], "Llama 3.1 8B": ["Meta", "llama", 3],
  "Llama 3.2 11B": ["Meta", "llama", 3], "Llama 4 Scout 17B": ["Meta", "llama", 4], "Llama 4 Maverick 17B": ["Meta", "llama", 5],
  "Llama 3.1 70B": ["Meta", "llama", 6], "Llama 3.3 70B": ["Meta", "llama", 6], "Llama 3.2 90B": ["Meta", "llama", 6],
};
const BEDROCK_SKIP = /batch|flex|priority|latency|global|cross|long|1h|provisioned|custom|image|video|audio|speech|reserved/i;
const BEDROCK_KINDS: [keyof LlmPrice, RegExp][] = [
  ["cacheReadPer1M", /cache.?read/i],
  ["cacheWritePer1M", /cache.?write/i],
  ["inputPer1M", /input/i],
  ["outputPer1M", /output/i],
];

/**
 * Bedrock token prices for one region across both Bedrock offers (feed rows
 * from AmazonBedrock and AmazonBedrockFoundationModels into the same
 * collector). Standard tier, on-demand, in-region text tokens only.
 */
export function bedrockCollector(region: string) {
  const seen = new Map<string, Map<string, Map<number, string>>>(); // model → kind → per1M → offer
  let publication = "";
  return {
    setPublication(d: string | undefined) {
      if (d && d > publication) publication = d;
    },
    onRow(get: Get, offer: string) {
      if (get("TermType") !== "OnDemand" || get("Currency") !== "USD") return;
      const model = get("Model");
      if (!BEDROCK_MODELS[model]) return;
      const rc = get("Region Code");
      if (rc && rc !== region) return;
      const ut = get("usageType");
      if (BEDROCK_SKIP.test(ut)) return;
      const unit = get("Unit");
      if (!/tokens$/i.test(unit)) return;
      const kind = BEDROCK_KINDS.find(([, rx]) => rx.test(ut))?.[0];
      if (!kind) return;
      const usd = Number(get("PricePerUnit"));
      if (!Number.isFinite(usd) || usd < 0) return;
      const per1m = Math.round(usd * (/^1k/i.test(unit) ? 1000 : 1) * 1e6) / 1e6;
      const kinds = seen.get(model) ?? new Map<string, Map<number, string>>();
      const vals = kinds.get(kind) ?? new Map<number, string>();
      if (!vals.has(per1m)) vals.set(per1m, offer);
      kinds.set(kind, vals);
      seen.set(model, kinds);
    },
    result(): { rows: LlmPrice[]; conflicts: string[] } {
      const rows: LlmPrice[] = [];
      const conflicts: string[] = [];
      for (const [model, kinds] of [...seen].sort(([a], [b]) => a.localeCompare(b))) {
        if ([...kinds.values()].some((v) => v.size > 1)) {
          conflicts.push(`${model} ${region}`);
          continue;
        }
        const input = kinds.get("inputPer1M");
        const output = kinds.get("outputPer1M");
        if (!input || !output) continue;
        const [provider, family, tier] = BEDROCK_MODELS[model]!;
        const one = (k: string) => (kinds.get(k) ? [...kinds.get(k)!.keys()][0] : undefined);
        const offer = [...input.values()][0]!;
        const row: LlmPrice = {
          model,
          provider,
          family,
          tier,
          regions: [region],
          inputPer1M: one("inputPer1M")!,
          outputPer1M: one("outputPer1M")!,
          source: `https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/${offer}/current/${region}/index.json`,
          effectiveDate: publication.slice(0, 10),
        };
        const cr = one("cacheReadPer1M");
        const cw = one("cacheWritePer1M");
        if (cr !== undefined) row.cacheReadPer1M = cr;
        if (cw !== undefined) row.cacheWritePer1M = cw;
        rows.push(row);
      }
      return { rows, conflicts };
    },
  };
}
