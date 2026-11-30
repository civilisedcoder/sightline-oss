"use client";

import Script from "next/script";
import { useRef, useState } from "react";

type SwaggerUIBundle = (opts: Record<string, unknown>) => unknown;

/**
 * Swagger UI over /api/v1/openapi.json, loaded from this app (public/vendor/swagger-ui).
 * No external validator, no config from the query string, and the key typed into
 * "Authorize" stays in page memory (persistAuthorization off).
 */
export function ApiExplorer() {
  const node = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const start = () => {
    const bundle = (window as unknown as { SwaggerUIBundle?: SwaggerUIBundle }).SwaggerUIBundle;
    if (!bundle || !node.current) return setFailed(true);
    bundle({
      url: "/api/v1/openapi.json",
      domNode: node.current,
      deepLinking: true,
      docExpansion: "list",
      defaultModelsExpandDepth: 0,
      displayRequestDuration: true,
      filter: true,
      persistAuthorization: false,
      queryConfigEnabled: false,
      validatorUrl: null,
      tryItOutEnabled: false,
    });
  };
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-css-tags -- vendored stylesheet, served from public/ */}
      <link rel="stylesheet" href="/vendor/swagger-ui/swagger-ui.css" />
      <Script src="/vendor/swagger-ui/swagger-ui-bundle.js" strategy="afterInteractive" onReady={start} onError={() => setFailed(true)} />
      {failed ? (
        <p className="muted">
          The interactive explorer is not bundled in this build. The OpenAPI 3.1 description is at <a href="/api/v1/openapi.json">/api/v1/openapi.json</a>.
        </p>
      ) : null}
      <div ref={node} className="api-explorer" />
    </>
  );
}
