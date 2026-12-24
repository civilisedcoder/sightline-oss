# Contributing to Sightline Community

Thanks for helping. This repository is **Sightline Community**, the open-source core of Sightline, licensed under [AGPL-3.0-only](LICENSE). By contributing you agree that your contribution is licensed under the same licence.

Please read the [Code of Conduct](CODE_OF_CONDUCT.md) first. Report security problems privately as described in [SECURITY.md](SECURITY.md), never in a public issue.

## What we accept

- Bug fixes, tests and documentation for the Community features described in the [README](README.md).
- New read-only checks, cost sources and integrations that keep Sightline's rules: **read-only scans, least privilege, deterministic code calculates and the AI only explains, no secrets in git**.
- Changes must not weaken a security control (authentication, RBAC, the audit log, secret handling, input limits) to make something easier.

Sightline Enterprise features (see [docs/design/open-core.md](docs/design/open-core.md)) are not developed in this repository. Community code must never import Enterprise code; `npm run check:boundary` enforces that.

For anything larger than a small fix, open an issue first so we can agree the approach.

## Developer Certificate of Origin (DCO)

Every commit must be signed off under the [Developer Certificate of Origin 1.1](https://developercertificate.org/). The sign-off certifies that you wrote the change, or otherwise have the right to submit it under the project's licence.

Add it with `-s`:

```sh
git commit -s -m "Fix the Cost Explorer date parsing"
```

That appends a trailer with the name and email of your git identity:

```
Signed-off-by: Ada Lovelace <ada@example.com>
```

Use your real name (or the name you are publicly known by) and an email you control. A GitHub noreply address is fine.

Forgot? Amend the last commit with `git commit --amend -s --no-edit`, or sign off every commit on your branch with `git rebase --signoff main`, then force-push your branch.

**DCO check:** the `DCO` job in CI fails a pull request if any of its commits lacks a `Signed-off-by:` trailer. Pull requests are merged only when it passes.

## Development

Requirements: Node.js 20 or later (CI uses 22), npm, and Go (the version in `terraform-provider-sightline/go.mod`) if you touch the Terraform provider.

```sh
npm ci
npx tsc --noEmit -p .     # typecheck
npm run lint              # eslint, including the Community/Enterprise boundary rule
npm run check:boundary
npm run build
npm run test:core         # unit tests, no AWS calls
(cd terraform-provider-sightline && go test ./...)
```

Generated files have a generator and a `--check` mode in CI: `npm run openapi` (docs/openapi.json, after changing the public API), `npm run permissions-doc` (docs/permissions.md, after changing a role template) and `npx tsx scripts/generate-api-reference.ts` (docs/api-reference.md).

Documentation site: `pip install zensical && npm run docs:site && (cd .docs-site && zensical serve)`. Pages and navigation come from `src/lib/docs/catalog.ts`; add new guides there. Published docs: [https://signalcost.com/docs/sightline/](https://signalcost.com/docs/sightline/).

Container: `docker build -t sightline .` or `./scripts/quickstart.sh` for the Compose stack. Kubernetes: `helm lint charts/sightline -f charts/sightline/ci/quickstart-values.yaml` and [Deploy on Kubernetes](docs/deploy-kubernetes.md).

End-to-end against a local Floci emulator (Docker, Compose, kind): `./scripts/e2e/oss-smoke.sh` (needs Docker, Floci, and for the k8s path kind, kubectl and helm). Never points at a real AWS account.

`npm run dev` starts the app on http://localhost:3000 with sample data. Tests and local runs never need a real AWS account: use the fixtures, or the [Floci AWS emulator suite](docs/testing/floci.md) (`npm run test:floci`) for end-to-end checks. Never commit credentials, account IDs or customer data; tests use placeholder IDs such as `123456789012`.

## Pull requests

- Keep each pull request to one change, with tests that cover it.
- Update the docs (`docs/`, `README.md`) when behaviour or configuration changes. `docs/configuration.md` must list every `SIGHTLINE_*` variable the code reads; a test checks it.
- Add a line under "Unreleased" in [CHANGELOG.md](CHANGELOG.md) for user-facing changes. If operators must do anything by hand when upgrading (a new required setting, a renamed variable, a chart value change), add it under **Upgrading** in that section too.
- CI (typecheck, lint, boundary check, generated-docs check, build, core tests, container smoke test, provider tests, CodeQL and DCO) must pass.
- New to the code? Issues labelled [good first issue](https://github.com/civilisedcoder/sightline-oss/labels/good%20first%20issue) are scoped for a first contribution; comment to claim one.
- A maintainer reviews and squash-merges.
