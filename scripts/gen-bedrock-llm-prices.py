#!/usr/bin/env python3
"""Regenerate src/lib/llm-prices/bedrock-claude-nova-llama.json from the
public AWS Price List API (no credentials, no cost):
  https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrock/current/<region>/index.json
Usage: python3 scripts/gen-bedrock-llm-prices.py <dir> > out.json
  where <dir> holds bedrock-<region>.json (AmazonBedrock) and fm-<region>.json (AmazonBedrockFoundationModels).
Only Standard-tier, on-demand, in-region text-token prices are kept. Batch, flex,
priority, global/cross-region, long-context and 1h-cache rows are skipped. A model
whose rows disagree is dropped rather than guessed."""
import json, re, sys, os

REGIONS = {"us-east-1": "USE1", "us-west-2": "USW2", "eu-west-1": "EU"}
# display name -> (provider, family, tier)
MODELS = {
    "Claude 3 Haiku": ("Anthropic", "claude", 1), "Claude 3.5 Haiku": ("Anthropic", "claude", 2),
    "Claude Haiku 4.5": ("Anthropic", "claude", 3), "Claude 3.5 Sonnet": ("Anthropic", "claude", 4),
    "Claude 3.5 Sonnet v2": ("Anthropic", "claude", 4), "Claude 3.7 Sonnet": ("Anthropic", "claude", 4),
    "Claude Sonnet 4": ("Anthropic", "claude", 4), "Claude Sonnet 4.5": ("Anthropic", "claude", 4),
    "Claude Sonnet 4.6": ("Anthropic", "claude", 4), "Claude Sonnet 5": ("Anthropic", "claude", 4),
    "Claude Opus 4": ("Anthropic", "claude", 5), "Claude Opus 4.1": ("Anthropic", "claude", 5),
    "Claude Opus 4.5": ("Anthropic", "claude", 5), "Claude Opus 4.6": ("Anthropic", "claude", 5),
    "Claude Opus 4.7": ("Anthropic", "claude", 5), "Claude Opus 4.8": ("Anthropic", "claude", 5),
    "Claude Opus 5": ("Anthropic", "claude", 5), "Claude Opus 5.5": ("Anthropic", "claude", 5),
    "Claude Sonnet 5.5": ("Anthropic", "claude", 4), "Claude Haiku 5.5": ("Anthropic", "claude", 3),
    "Nova Micro": ("Amazon", "nova", 1), "Nova Lite": ("Amazon", "nova", 2), "Nova Pro": ("Amazon", "nova", 3),
    "Nova Premier": ("Amazon", "nova", 4), "Nova 2.0 Lite": ("Amazon", "nova-2", 1), "Nova 2.0 Pro": ("Amazon", "nova-2", 2),
    "Llama 3.2 1B": ("Meta", "llama", 1), "Llama 3.2 3B": ("Meta", "llama", 2), "Llama 3.1 8B": ("Meta", "llama", 3),
    "Llama 3.2 11B": ("Meta", "llama", 3), "Llama 4 Scout 17B": ("Meta", "llama", 4), "Llama 4 Maverick 17B": ("Meta", "llama", 5),
    "Llama 3.1 70B": ("Meta", "llama", 6), "Llama 3.3 70B": ("Meta", "llama", 6), "Llama 3.2 90B": ("Meta", "llama", 6),
}
SKIP = re.compile(r"batch|flex|priority|latency|global|cross|long|1h|provisioned|custom|image|video|audio|speech|reserved", re.I)
KINDS = [("cacheReadPer1M", re.compile(r"cache.?read", re.I)), ("cacheWritePer1M", re.compile(r"cache.?write", re.I)),
         ("inputPer1M", re.compile(r"input", re.I)), ("outputPer1M", re.compile(r"output", re.I))]

def main(d):
    out, notes, pub = {}, [], {}
    for region in REGIONS:
        for offer, stem in (("AmazonBedrock", "bedrock"), ("AmazonBedrockFoundationModels", "fm")):
            fn = os.path.join(d, f"{stem}-{region}.json")
            if not os.path.exists(fn):
                continue
            j = json.load(open(fn))
            pub[region] = max(pub.get(region) or "", j.get("publicationDate") or "")
            for sku, p in j["products"].items():
                a = p["attributes"]
                m = a.get("model")
                if m not in MODELS:
                    continue
                ut = a.get("usagetype", "")
                if SKIP.search(ut):
                    continue
                kind = next((k for k, rx in KINDS if rx.search(ut)), None)
                if not kind:
                    continue
                for t in j["terms"]["OnDemand"].get(sku, {}).values():
                    for pd in t["priceDimensions"].values():
                        usd = float(pd["pricePerUnit"].get("USD", "nan"))
                        per1m = round(usd * (1000 if pd["unit"].lower().startswith("1k") else 1), 6)
                        out.setdefault((m, region), {}).setdefault(kind, {}).setdefault(per1m, offer)
    models = []
    for (m, region), ks in sorted(out.items()):
        if any(len(v) > 1 for v in ks.values()):
            notes.append(f"{m} {region}: conflicting rows, omitted")
            continue
        if "inputPer1M" not in ks or "outputPer1M" not in ks:
            continue
        prov, fam, tier = MODELS[m]
        row = {"model": m, "provider": prov, "family": fam, "tier": tier, "regions": [region]}
        for k in ("inputPer1M", "outputPer1M", "cacheReadPer1M", "cacheWritePer1M"):
            if k in ks:
                row[k] = next(iter(ks[k]))
        offer = next(iter(ks["inputPer1M"].values()))
        row["source"] = f"https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/{offer}/current/{region}/index.json"
        row["effectiveDate"] = (pub.get(region) or "")[:10]
        models.append(row)
    print(json.dumps({
        "name": "Amazon Bedrock on-demand list prices: Anthropic Claude, Amazon Nova, Meta Llama (Standard tier, in-region)",
        "kind": "list-prices", "currency": "USD", "unit": "per 1M tokens",
        "version": max(pub.values())[:10] + ".1", "retrievedAt": max(pub.values())[:10],
        "source": "AWS Price List API, offers AmazonBedrock and AmazonBedrockFoundationModels (public, unauthenticated)",
        "notes": ["Standard tier, on-demand, in-region only; global/cross-region inference, batch, flex, priority and long-context rows are excluded.",
                  "Generated by scripts/gen-bedrock-llm-prices.py; models whose rows conflict are omitted, never guessed."] + notes,
        "models": models}, indent=2))


main(sys.argv[1] if len(sys.argv) > 1 else ".")
