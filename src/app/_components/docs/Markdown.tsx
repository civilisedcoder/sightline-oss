import React, { Fragment, type ReactNode } from "react";
import { docHref, headingId } from "@/lib/docs/links";

/** Small, deliberately non-HTML Markdown renderer for our checked-in guides.
 * No raw HTML, executable links, plugins or client-side fetching. */
function inline(text: string, source: string): ReactNode[] {
  const re = /(!?\[([^\]]*)\]\(([^\s)]+)\)|`([^`]+)`|\*\*([^*]+)\*\*)/g;
  const nodes: ReactNode[] = [];
  let start = 0;
  for (const m of text.matchAll(re)) {
    nodes.push(text.slice(start, m.index));
    const key = m.index;
    if (m[4]) nodes.push(<code key={key}>{m[4]}</code>);
    else if (m[5]) nodes.push(<strong key={key}>{m[5]}</strong>);
    else {
      const href = docHref(m[3], source);
      if (m[1].startsWith("!") && href?.startsWith("/screenshots/")) {
        // Only our own published screenshots, never remote tracking pixels.
        // eslint-disable-next-line @next/next/no-img-element
        nodes.push(<img key={key} src={href} alt={m[2]} loading="lazy" />);
      } else nodes.push(href ? <a key={key} href={href}>{m[2]}</a> : <Fragment key={key}>{m[2]}</Fragment>);
    }
    start = m.index! + m[0].length;
  }
  nodes.push(text.slice(start));
  return nodes;
}

export function Markdown({ text, source }: { text: string; source: string }) {
  const lines = text.replace(/\r/g, "").split("\n");
  const blocks: ReactNode[] = [];
  const cells = (line: string) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const key = i;
    if (line.startsWith("```")) {
      const code: string[] = []; i++;
      while (i < lines.length && !lines[i].startsWith("```")) code.push(lines[i++]);
      i++;
      blocks.push(<pre key={key}><code>{code.join("\n")}</code></pre>);
      continue;
    }
    const h = /^(#{1,6}) (.+)$/.exec(line);
    if (h) {
      blocks.push(React.createElement(`h${h[1].length}`, { key, id: headingId(h[2]) }, inline(h[2], source)));
      i++; continue;
    }
    if (line.trim().startsWith("|") && /^\|?\s*:?-{3}/.test(lines[i + 1]?.trim() ?? "")) {
      const headers = cells(line); i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) rows.push(cells(lines[i++]));
      blocks.push(<div className="table-scroll" key={key}><table><thead><tr>{headers.map((c, n) => <th scope="col" key={n}>{inline(c, source)}</th>)}</tr></thead><tbody>{rows.map((row, n) => <tr key={n}>{row.map((c, j) => <td key={j}>{inline(c, source)}</td>)}</tr>)}</tbody></table></div>);
      continue;
    }
    const list = /^(?:- |\d+\. )/.test(line);
    if (list) {
      const ordered = /^\d/.test(line);
      const items: ReactNode[] = [];
      while (i < lines.length && /^(?:- |\d+\. )/.test(lines[i])) {
        items.push(<li key={i}>{inline(lines[i++].replace(/^(?:- |\d+\. )/, ""), source)}</li>);
      }
      blocks.push(ordered ? <ol key={key}>{items}</ol> : <ul key={key}>{items}</ul>);
      continue;
    }
    const para: string[] = [line.replace(/^> ?/, "")]; i++;
    while (i < lines.length && lines[i].trim() && !/^(#|```|\||- |\d+\. )/.test(lines[i])) para.push(lines[i++].replace(/^> ?/, ""));
    blocks.push(<p key={key}>{inline(para.join(" "), source)}</p>);
  }
  return <div className="guide-prose">{blocks}</div>;
}
