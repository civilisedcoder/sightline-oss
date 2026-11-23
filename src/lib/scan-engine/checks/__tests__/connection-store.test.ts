import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "fs/promises";
import os from "os";
import path from "path";

// The store resolves `.data/connections.json` from process.cwd() at import
// time, so switch to a temp dir before importing it dynamically.
type Store = typeof import("@/lib/connect/store");

describe("connection store backwards compatibility", () => {
  const originalCwd = process.cwd();
  let dir = "";
  let store: Store;

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "sightline-store-"));
    process.chdir(dir);
    store = await import("@/lib/connect/store");
  });
  after(async () => {
    process.chdir(originalCwd);
    await rm(dir, { recursive: true, force: true });
  });

  it("reads legacy single-account records (no kind) unchanged", async () => {
    await mkdir(path.join(dir, ".data"), { recursive: true });
    const legacy = {
      activeConnectionId: "conn-legacy",
      connections: [
        {
          id: "conn-legacy",
          roleArn: "arn:aws:iam::123456789012:role/SightlineReadOnly",
          externalId: "legacy-external-id-abcd",
          region: "eu-west-1",
          accountLabel: "prod",
          createdAt: "2026-10-01T00:00:00.000Z",
          updatedAt: "2026-10-01T00:00:00.000Z",
        },
      ],
    };
    await writeFile(path.join(dir, ".data", "connections.json"), JSON.stringify(legacy));
    const active = await store.getActiveConnection();
    assert.equal(active?.id, "conn-legacy");
    assert.equal(store.connectionKind(active!), "account");
    const [pub] = await store.listConnections();
    assert.equal(pub.kind, "account");
    assert.equal(pub.externalIdMasked, "****abcd");
    assert.equal(pub.organization, undefined);
    assert.ok(!JSON.stringify(pub).includes("legacy-external-id"));
  });

  it("saves single-account connections without kind/organization keys", async () => {
    const saved = await store.saveConnection({
      roleArn: "arn:aws:iam::123456789012:role/Other",
      externalId: "another-external-id-wxyz",
      region: "us-east-1",
    });
    const raw = JSON.parse(await readFile(store.CONNECTIONS_STORE_PATH, "utf8"));
    const rec = raw.connections.find((c: { id: string }) => c.id === saved.id);
    assert.equal("kind" in rec, false);
    assert.equal("organization" in rec, false);
    assert.equal(raw.connections.length, 2, "legacy record kept");
  });

  it("round-trips org connections with masked External ID and can switch kind", async () => {
    const org = await store.saveConnection({
      kind: "organization",
      organization: { memberRoleName: "SightlineReadOnly", excludeAccounts: ["444444444444"] },
      roleArn: "arn:aws:iam::100000000000:role/SightlineOrgScanner",
      externalId: "org-external-id-9876",
      region: "eu-west-1",
    });
    const pub = store.connectionToPublic((await store.getConnection(org.id))!);
    assert.equal(pub.kind, "organization");
    assert.deepEqual(pub.organization, { memberRoleName: "SightlineReadOnly", excludeAccounts: ["444444444444"] });
    assert.equal(pub.externalIdMasked, "****9876");
    assert.ok(!JSON.stringify(pub).includes("org-external-id"));

    await store.saveConnection({
      id: org.id,
      roleArn: "arn:aws:iam::100000000000:role/SightlineOrgScanner",
      externalId: "org-external-id-9876",
      region: "eu-west-1",
    });
    const back = (await store.getConnection(org.id))!;
    assert.equal(store.connectionKind(back), "account");
    assert.equal(back.organization, undefined);
  });
});
