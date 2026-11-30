import Link from "next/link";
import { ApiExplorer } from "@/app/_components/docs/ApiExplorer";

export const metadata = { title: "API explorer", description: "Interactive reference for the Sightline public API (OpenAPI 3.1)." };

export default function ApiExplorerPage() {
  return (
    <main id="main" className="site-inner">
      <p className="eyebrow">Sightline public API</p>
      <h1>API explorer</h1>
      <p className="section-sub muted">
        Every v1 operation, its scope, parameters, request and response schemas, generated from the same description the server publishes at{" "}
        <a href="/api/v1/openapi.json">/api/v1/openapi.json</a>. To try a call, choose <strong>Authorize</strong> and paste a scoped key (Admin → API keys); it is kept in this page only. Guides and curl examples:{" "}
        <Link href="/docs/api">API reference</Link>.
      </p>
      <ApiExplorer />
    </main>
  );
}
