/**
 * Minimal CloudFormation-YAML → JSON conversion (keeps `!Ref`, `!Sub`, `!If`,
 * `!GetAtt`, `!Equals`, `!Not` as `{"Fn::…": …}` / `{"Ref": …}` like CFN JSON).
 * Uses the `yaml` package; only used by the generator script and tests, never
 * at runtime (the runtime reads the generated JSON).
 */
import YAML from "yaml";

type Node = YAML.Node | null | undefined;

const SEQ_TAGS = new Set(["If", "Not", "Equals", "And", "Or"]);

function convert(node: Node): unknown {
  if (node === null || node === undefined) return null;
  const tag = node.tag?.startsWith("!") ? node.tag.slice(1) : undefined;
  if (YAML.isScalar(node)) {
    if (tag === "Ref") return { Ref: node.value };
    if (tag) return { [`Fn::${tag}`]: node.value };
    return node.value;
  }
  if (YAML.isSeq(node)) {
    const items = node.items.map((i) => convert(i as Node));
    if (tag) return { [`Fn::${tag}`]: items };
    return items;
  }
  if (YAML.isMap(node)) {
    const out: Record<string, unknown> = {};
    for (const pair of node.items) {
      const key = YAML.isScalar(pair.key) ? String(pair.key.value) : String(pair.key);
      out[key] = convert(pair.value as Node);
    }
    if (tag) return { [`Fn::${tag}`]: out };
    return out;
  }
  return null;
}
void SEQ_TAGS;

export function parseCfnYaml(src: string): Record<string, unknown> {
  const doc = YAML.parseDocument(src, {
    logLevel: "silent",
    customTags: ["Ref", "Sub", "GetAtt", "If", "Not", "Equals", "And", "Or", "Join", "Select", "Split", "ImportValue", "FindInMap", "Condition"].map((t) => ({
      tag: `!${t}`,
      resolve: (v: unknown) => v,
    })),
  });
  return convert(doc.contents as Node) as Record<string, unknown>;
}
