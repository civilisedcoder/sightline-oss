## What and why

<!-- What does this change, and which issue does it close? (Closes #...) -->

## How it was tested

<!-- Commands you ran and what you checked. For UI changes, add a screenshot on sample data. -->

## Checklist

- [ ] Every commit is signed off (`git commit -s`, see CONTRIBUTING.md)
- [ ] `npx tsc --noEmit`, `npm run lint`, `npm run build` and `npm run test:core` pass
- [ ] Scans stay read-only; any new IAM action is a read and is added to the role templates (`npm run permissions-doc`)
- [ ] Savings are calculated in code from a cited price source; unknown stays unknown
- [ ] Public API changes update `V1_OPERATIONS`, the schemas and `docs/openapi.json` (`npm run openapi`)
- [ ] No secrets, real account IDs or customer data in code, fixtures, logs or screenshots
- [ ] Docs updated (user-facing change) and a line added under "Unreleased" in CHANGELOG.md
