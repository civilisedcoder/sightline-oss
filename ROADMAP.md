# Roadmap

Where Sightline Community is heading. This is a direction, not a promise of dates; priorities move with what users ask for. Vote with a 👍 on the linked issue or discussion, or start a thread in [Discussions → Ideas](https://github.com/civilisedcoder/sightline-oss/discussions/categories/ideas).

Two rules shape everything here: scans stay **read-only and least privilege**, and **code calculates** every figure (AI only explains).

## Now

- First tagged release with published multi-arch container images.
- Public documentation site and API explorer.
- More good-first-issue work items for new contributors.

## Next

- **Helm chart** for running Sightline on Kubernetes next to OpenCost.
- **Headless scan CLI**: run a read-only scan from a terminal or CI job and get a ranked savings table or JSON, without the web app.
- **More savings checks**, each with a cited price source: for example gp2 → gp3 volumes, previous-generation instance families, idle RDS instances and S3 incomplete multipart uploads.
- **Terraform Registry** listing for the provider.

## Later

- Scheduled scans and digests out of the box in the container image.
- Saved-view sharing between users and finer-grained roles.

## Not planned for now

- Making changes in your AWS account from Sightline. Recommendations are applied by you, through your own change process.
- Azure and GCP scanning (other clouds' bills can be imported as FOCUS CSV today).

Enterprise features (SSO, Ask Sightline, the IaC agent, SaaS cost connectors) are developed separately; see [open core](docs/design/open-core.md).
