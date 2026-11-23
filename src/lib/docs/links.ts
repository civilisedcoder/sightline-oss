import path from "node:path";
import { DOCS } from "./catalog";

/** Relative source links stay useful in both GitHub Markdown and the public site. */
export function docHref(href: string, source: string): string | undefined {
  if (/^https?:\/\//i.test(href)) return href;
  if (href.startsWith("//")) return undefined;
  if (href.startsWith("#")) return href;
  if (href.startsWith("/") && !href.startsWith("//") && !href.includes("\\")) return href;
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.includes("\\")) return undefined;
  const [file, fragment] = href.split("#");
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(source), file));
  if (resolved.startsWith("../")) return undefined;
  if (/^public\/screenshots\/[a-z0-9-]+\.webp$/.test(resolved)) return "/" + resolved.slice("public/".length);
  const doc = DOCS.find((d) => d.file === resolved);
  return `${doc ? `/docs/${doc.slug}` : `https://github.com/civilisedcoder/sightline-oss/blob/main/${resolved}`}${fragment ? `#${fragment}` : ""}`;
}
export function headingId(text: string): string {
  return text.toLowerCase().replace(/[`*]/g, "").replace(/[^\p{L}\p{N} _-]/gu, "").trim().replace(/\s+/g, "-");
}
