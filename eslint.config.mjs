import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // React Compiler rules from eslint-plugin-react-hooks 7, enforced as errors.
    rules: { "react-hooks/set-state-in-effect": "error", "react-hooks/refs": "error" },
  },
  {
    // Open-core boundary: core (everything outside ee/) never imports ee/. Enterprise code is
    // reached only through the plugin seam (src/lib/plugins); see scripts/check-ee-boundary.ts.
    files: ["**/*.{ts,tsx,js,mjs,cjs}"],
    ignores: ["ee/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["@ee/*", "@ee/**"], message: "Core must not import ee/. Add a hook to src/lib/plugins/contract.ts (or a UI slot) and implement it in ee/entry/plugin.ts." },
            { regex: "^(\\.\\./)+ee(/|$)", message: "Core must not import ee/ by relative path. Use the plugin seam in src/lib/plugins." },
          ],
        },
      ],
    },
  },
  {
    // Only the two seam files may load the ee plugin aliases (they fall back to no-op stubs without ee/).
    files: ["**/*.{ts,tsx,js,mjs,cjs}"],
    ignores: ["ee/**", "src/lib/plugins/ee.ts", "src/app/_components/plugins/EeSlot.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["@ee-entry/*"], message: "Only src/lib/plugins/ee.ts (loadEe) and src/app/_components/plugins/EeSlot.tsx load the ee entry points." },
            { group: ["@ee/*", "@ee/**"], message: "Core must not import ee/. Add a hook to src/lib/plugins/contract.ts (or a UI slot) and implement it in ee/entry/plugin.ts." },
            { regex: "^(\\.\\./)+ee(/|$)", message: "Core must not import ee/ by relative path. Use the plugin seam in src/lib/plugins." },
          ],
        },
      ],
    },
  },
  globalIgnores([".next/**", "out/**", "build/**", "coverage/**", "next-env.d.ts", ".sightline/**", "deploy/**/*.js", "fixtures/**", "actions/*/dist/**", "public/vendor/**", ".docs-site/**"]),
]);
