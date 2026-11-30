// Copies the Swagger UI bundle (swagger-ui-dist, Apache-2.0) into public/vendor/swagger-ui/
// so the API explorer at /docs/api/explorer is served from this app, with no CDN.
// Runs before `npm run dev` and `npm run build`; the output is git-ignored.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
let dir;
try {
  dir = path.dirname(require.resolve("swagger-ui-dist/package.json"));
} catch {
  console.warn("copy-swagger-ui: swagger-ui-dist is not installed; the API explorer will link to the raw OpenAPI file instead");
  process.exit(0);
}
const out = path.join(process.cwd(), "public", "vendor", "swagger-ui");
mkdirSync(out, { recursive: true });
for (const f of ["swagger-ui-bundle.js", "swagger-ui.css", "LICENSE", "NOTICE"]) if (existsSync(path.join(dir, f))) copyFileSync(path.join(dir, f), path.join(out, f));
console.log(`copy-swagger-ui: swagger-ui-dist ${require("swagger-ui-dist/package.json").version} -> public/vendor/swagger-ui`);
