# Security policy

## Reporting a vulnerability

Please report security vulnerabilities **privately**, through GitHub's private vulnerability reporting:

1. Open the [Security tab](https://github.com/civilisedcoder/sightline-oss/security) of this repository.
2. Choose **Report a vulnerability** (or go straight to [a new advisory](https://github.com/civilisedcoder/sightline-oss/security/advisories/new)).
3. Describe the issue, the affected version or commit, and how to reproduce it.

Do not open a public issue, pull request or discussion for a vulnerability, and do not include real credentials, account IDs or customer data in a report.

We aim to acknowledge a report within 5 working days, and to agree a fix and disclosure date with you. We credit reporters in the advisory unless you prefer otherwise.

## Supported versions

Sightline Community is developed on `main`. Security fixes go into `main` and the latest release; older releases are not patched. Run the latest release, or a recent commit of `main`.

| Version | Supported |
|---|---|
| Latest release and `main` | Yes |
| Older releases | No |

## Scope

In scope: this repository's code, including the web app, the public API and MCP server, the scheduler and notification code, the CloudFormation and Terraform templates under `deploy/`, the Terraform provider and the plan-cost GitHub Action.

Out of scope: vulnerabilities in your own deployment's configuration (for example running without TLS or with a weak `SIGHTLINE_API_SECRET`), in third-party services Sightline connects to, and Sightline Enterprise (report those through your SignalCost support channel).

Sightline is designed to be read-only against AWS and to keep secrets write-only. A way to make it change customer infrastructure, read data outside its least-privilege policies, or reveal a stored secret is always in scope.
