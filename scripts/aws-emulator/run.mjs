/** Run against an already-started official AWS Emulator. No ambient AWS identity. */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const port = process.env.SIGHTLINE_EMULATOR_PORT ?? "9297";
if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw new Error("Invalid emulator port");
const dir = path.join(homedir(), ".aws/emulator", port);
for (const file of ["ca.pem", "config", "emulator_credentials"]) {
  if (!existsSync(path.join(dir, file))) throw new Error(`Start aws-emulator --telemetry off -p ${port} first (missing ${file})`);
}
const result = spawnSync(process.execPath, ["--import", "tsx", "scripts/aws-emulator/check.ts"], {
  stdio: "inherit",
  // Deliberately whitelist variables: no real credentials, profiles, web identity,
  // container credentials, database URLs or enabled AI explainer are inherited.
  env: {
    PATH: process.env.PATH,
    NODE_EXTRA_CA_CERTS: path.join(dir, "ca.pem"),
    AWS_CONFIG_FILE: path.join(dir, "config"),
    AWS_SHARED_CREDENTIALS_FILE: path.join(dir, "emulator_credentials"),
    AWS_EC2_METADATA_DISABLED: "true",
    AWS_REGION: "us-east-1",
    AWS_DEFAULT_REGION: "us-east-1",
    AWS_ENDPOINT_URL: `https://127.0.0.1:${port}`,
    SIGHTLINE_AWS_ENDPOINT: `https://127.0.0.1:${port}`,
    SIGHTLINE_PLATFORM_STORE: "memory",
    SIGHTLINE_SCAN_RUN_STORE: "memory",
    SIGHTLINE_LLM_PROVIDER: "none",
    HTTP_PROXY: "http://127.0.0.1:9",
    HTTPS_PROXY: "http://127.0.0.1:9",
    NO_PROXY: "localhost,127.0.0.1",
  },
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
