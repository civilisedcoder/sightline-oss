/** One step of the runbook rehearsal (scripts/rehearse-runbook.sh). Uses DATABASE_URL and the key env vars. Core only: works without ee/. */
import { getPlatformStore } from "@/lib/platform/store";
import { audit, verifyAuditChain } from "@/lib/platform/audit";
import { openSecret, sealSecret } from "@/lib/security/secret-box";

const step = process.argv[2];
const store = getPlatformStore();
const log = (m: string) => console.log(`[${step}] ${m}`);
// A sealed secret stored like every other sealed config value (same envelope and purpose binding).
const KEY = "rehearsal.sealed-secret";
const PURPOSE = "rehearsal:secret";
const VALUE = "sk-admin-rehearsal-0001";
const read = async () => {
  const sealed = await store.getConfig<string>(KEY);
  if (!sealed) throw new Error("sealed secret missing");
  return (await openSecret(sealed, PURPOSE)).value;
};

async function main() {
  if (step === "seed") {
    for (let i = 0; i < 5; i++) await audit({ action: "config.notifications", actor: { sub: "rehearsal", via: "session" }, target: `t${i}`, outcome: "ok" });
    await store.putConfig(KEY, await sealSecret(VALUE, PURPOSE));
    log("seeded 5 audit entries and a sealed secret");
  } else if (step === "verify" || step === "resave") {
    const entries = await store.listAudit({ limit: 500 });
    const chain = verifyAuditChain(entries);
    if (!chain.ok) throw new Error(`audit chain broken: ${JSON.stringify(chain)}`);
    const k = await read();
    if (k !== VALUE) throw new Error("decrypted value mismatch");
    log(`${entries.length} audit entries, chain ok; sealed secret decrypts (…${k.slice(-4)})`);
    if (step === "resave") {
      await store.putConfig(KEY, await sealSecret(k, PURPOSE));
      log("re-saved the secret with the current key");
    }
  } else if (step === "expect-fail") {
    try {
      await read();
      throw new Error("UNEXPECTED: decrypted without the previous key");
    } catch (e) {
      if (String(e).includes("UNEXPECTED")) throw e;
      log(`refused as expected: ${(e as Error).message}`);
    }
  }
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  }
);
