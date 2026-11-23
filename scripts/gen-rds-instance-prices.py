#!/usr/bin/env python3
"""Regenerate src/lib/billing/rds-instance-prices.json from the public AWS Price
List offer files (no credentials, no cost):
  https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonRDS/current/<region>/index.json
Usage: python3 scripts/gen-rds-instance-prices.py <dir> > src/lib/billing/rds-instance-prices.json
  where <dir> holds rds-<region>.json for each region below.
Kept: On-Demand, AWS Region (not Outposts/Local Zones), licence "No license required",
engines MySQL / PostgreSQL / MariaDB, Single-AZ and Multi-AZ (one standby; not the
readable-standby cluster option), usage types InstanceUsage:/Multi-AZUsage: only
(UnusedBox and extended-support rows skipped). Families below only. A class whose rows
disagree is dropped rather than guessed."""
import json, os, re, sys

REGIONS = ["us-east-1", "eu-west-2"]
ENGINES = {"MySQL": "mysql", "PostgreSQL": "postgres", "MariaDB": "mariadb"}
FAMILIES = {"t2", "t3", "t4g", "m4", "m5", "m6g", "m6i", "m7g", "r4", "r5", "r6g", "r6i", "r7g"}
USAGE = re.compile(r"(^|-)(InstanceUsage|Multi-AZUsage):db\.")

def main(d):
    out = {"source": "AWS Price List API offer files (AmazonRDS), On-Demand, USD per instance-hour", "publicationDate": None, "prices": {}}
    for region in REGIONS:
        doc = json.load(open(os.path.join(d, f"rds-{region}.json")))
        out["publicationDate"] = doc.get("publicationDate")
        terms = doc["terms"]["OnDemand"]
        seen, bad = {}, set()
        for sku, p in doc["products"].items():
            a = p.get("attributes", {})
            if p.get("productFamily") != "Database Instance" or a.get("locationType") != "AWS Region":
                continue
            eng = ENGINES.get(a.get("databaseEngine"))
            dep = {"Single-AZ": "single", "Multi-AZ": "multi"}.get(a.get("deploymentOption"))
            cls = a.get("instanceType", "")
            if not eng or not dep or a.get("licenseModel") != "No license required" or not USAGE.search(a.get("usagetype", "")):
                continue
            if cls.split(".")[1:2] and cls.split(".")[1] not in FAMILIES:
                continue
            dims = [pd for t in terms.get(sku, {}).values() for pd in t["priceDimensions"].values()]
            if len(dims) != 1 or dims[0]["unit"] != "Hrs":
                continue
            price = float(dims[0]["pricePerUnit"]["USD"])
            key = (eng, dep, cls)
            if key in seen and seen[key] != price:
                bad.add(key)
            seen[key] = price
        reg = out["prices"].setdefault(region, {})
        for (eng, dep, cls), price in sorted(seen.items()):
            if (eng, dep, cls) in bad:
                print(f"dropped {region} {eng} {dep} {cls}: rows disagree", file=sys.stderr)
                continue
            reg.setdefault(eng, {}).setdefault(dep, {})[cls] = price
    json.dump(out, sys.stdout, indent=1, sort_keys=True)
    print()

if __name__ == "__main__":
    main(sys.argv[1])
