/**
 * Writes docs/openapi.json: the Community (AGPL core) OpenAPI 3.1 contract, without
 * Enterprise operations or a server URL. `--check` fails if the file is stale.
 *   npx tsx scripts/generate-openapi.ts [--check]
 */
import fs from "node:fs";
import { openApiDocument } from "../src/lib/public-api/openapi";

export const OPENAPI_FILE = "docs/openapi.json";
export const communitySpec = () => JSON.stringify(openApiDocument(undefined, { enterprise: false }), null, 2) + "\n";

if (process.argv[1]?.endsWith("generate-openapi.ts")) {
  const next = communitySpec();
  if (process.argv.includes("--check")) {
    if (!fs.existsSync(OPENAPI_FILE) || fs.readFileSync(OPENAPI_FILE, "utf8") !== next) {
      console.error(`${OPENAPI_FILE} is stale; run npx tsx scripts/generate-openapi.ts`);
      process.exitCode = 1;
    }
  } else fs.writeFileSync(OPENAPI_FILE, next);
}
