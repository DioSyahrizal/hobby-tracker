# Dependency monitoring and production releases

## Activation checklist for the repository owner

These files prepare automation locally. Keep deployment on hold through the first migration.

1. Review the workflow changes before merging. The old workflow on GitHub may still deploy on a push to main. Confirm deployment is disabled or gated before the first merge. Never push an intermediate revision that still deploys automatically.
2. Enable the dependency graph, Dependabot alerts and security updates with owner approval. [Weekly version updates](.github/dependabot.yml) cover npm at the pnpm workspace root and GitHub Actions. Check the first Dependabot job for all four importers. Review majors separately and leave automatic merging off.
3. Protect main with required PR review and the three [CI](.github/workflows/ci.yml) checks **Dependency review**, **Build and test** and **Dependency and runtime scan** after their first successful PR run. Review workflow, scanner, baseline, migration and release changes explicitly. Require an independent reviewer where available. Subscribe to failed scheduled runs and security alerts.
4. Before dispatching a release, configure a [protected production environment](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments). Restrict it to main, require approval and prevent self-review where another reviewer is available. Creating the environment implicitly by running a workflow does not configure those protections.
5. Scope SSH_HOST, SSH_USER, SSH_KEY, SSH_KNOWN_HOSTS and DEPLOY_PATH to production. Remove equivalent repository-wide access after migration to the environment. Use an unprivileged deployment account and a dedicated key. Obtain the host key through a trusted console and verify its fingerprint independently before storing the complete known_hosts line. The workflow expects a hostname or IPv4 address, port 22 and an absolute path without spaces. Keep APPROVED_RELEASE_SHA unset until release approval.

## What runs

- Pull requests get [GitHub dependency review](https://github.com/actions/dependency-review-action) for high and critical additions across all scopes. Verification and scanning also run on main pushes, manual runs, release checks and daily at 03:23 UTC. No production credentials are passed to verification jobs.
- Node comes from .nvmrc and Corepack uses the integrity-pinned pnpm version in package.json. CI enforces a frozen install and strict peers, builds and checks the workspace, runs API tests and starts temporary PostgreSQL containers for migration and application checks.
- The scanner downloads a fresh public npm database using [OSV offline mode](https://google.github.io/osv-scanner/usage/offline-mode/). It requires coverage of every locked version, including optional and development packages, and a separate single-package inventory for pnpm. It supplements OSV with public publisher feeds for pnpm, glob, Fastify and selected plugins, fast-jwt and Sharp. It checks the Node release line against the support schedule and security releases. It does not inspect the running VPS.
- Only finding IDs, locked versions and policy outcomes are needed in public logs. The raw scan and local database are discarded. Store any retained full reports in owner-restricted storage outside public Actions artifacts. Check for [scheduled workflow inactivity](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule) monthly.
- To reproduce locally, use the pinned Node version, a frozen install, and OSV Scanner 2.8.1 verified against its platform release digest. Run `node --test scripts/security-policy.test.mjs` and `node scripts/dependency-scan.mjs` from the root. Update the scanner version and checksum together after verifying the publisher release. Refresh action SHAs through reviewed Dependabot PRs.

## Triage

| Severity                            | Response                                                                                                                                                          |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Critical                            | Block. Assess exposure and mitigate the same day.                                                                                                                 |
| High                                | Block. Remediate within 72 hours.                                                                                                                                 |
| Moderate                            | Block unless an exact package, version and advisory has a documented, unexpired review in the [baseline](.github/security-baseline.json). Revisit within 14 days. |
| Low                                 | Report. Review during the next maintenance cycle.                                                                                                                 |
| Unknown severity or incomplete data | Fail the scan and investigate before release.                                                                                                                     |

The baseline is proposed for owner review. Dates are UTC, with moderate reviews expiring at the start of the listed date. High and critical findings cannot be exempted. Remove fixed entries and reassess exposure before extending any date. Review production and development paths weekly. Include the host OS, PostgreSQL, PM2, Node process, proxy, SSH access and restoration test in monthly maintenance.

## Cloudflare Tunnel and request limits

The PM2 production profile enables `CLOUDFLARE_TUNNEL=true`. This binds the API to IPv4 loopback. Verify that the same-host tunnel targets `http://127.0.0.1:3002`, preserves the public Host and supplies a single [Cloudflare visitor IP](https://developers.cloudflare.com/fundamentals/reference/http-headers/#cf-connecting-ip) before cutover. The origin trusts local processes on this interface. Do not use this mode if untrusted applications can proxy requests to the listener or override visitor identity.

The login and upload limits use the normalized visitor IP only from a loopback peer in tunnel mode. Invalid or missing headers fall back to the peer. Fastify's general proxy trust stays disabled. Direct mode defaults to socket identity and retains the original all-interface listener. Restrict access at the firewall if running that mode.

## Release and rollback

The [manual release](.github/workflows/deploy.yml) runs CI for the selected main SHA. It never runs migrations or seeds. The [remote script](scripts/release.sh) still builds in place on the VPS. Plan a maintenance window because a failed build can change files even if PM2 never reloads. A single PM2 fork can restart with downtime.

1. Record the running commit, Node and PM2 versions, process status and public health. Verify a clean main checkout, trusted origin, correct Node version on the non-interactive SSH PATH, Corepack, PM2 and curl. Preserve the previous release with its compiled assets and dependencies. Back up PostgreSQL and uploads together. Verify restoration on isolated infrastructure. Keep secrets out of release archives and logs.
2. Pause traffic and drain all writers. For database changes, follow the [migration and reconciliation procedure](apps/api/drizzle/README.md) using the reviewed code in a separate staging directory on the target host. Require explicit approval before any production database operation. Check zero missing and extra legacy tag relationships at first cutover. Do not repeat that comparison after normal writes resume.
3. After backup and schema verification, set the production environment variable APPROVED_RELEASE_SHA to the full reviewed SHA. Dispatch Deploy on main with the identical SHA and approve the protected job. Clear the variable after the attempt, including on failure. A changed upstream head, missing approval, failed checks or unverified SSH host stops the release.
4. Before merging or installing, the read-only probe uses the existing API's pg dependency and environment file. It checks the candidate commit's journal timestamps, required columns, validated mood-tag constraint and seeded settings. This release path requires a previously provisioned checkout. It does not verify historical data completeness. Confirm the actual process runtime and working directory, loopback health on port 3002, external HTTPS, login, item reads, covers and tags before reopening traffic. Inspect logs without printing credentials.
5. On failure, keep traffic paused. The workflow does not automatically revert files or the database. With compatible schema, switch to the preserved known-good release, restore its runtime and environment references, restart only hobby-track and repeat health checks. Keep the current uploads. For incompatible schema, follow the migration rollback procedure and reconcile any post-cutover writes on a separate restore before switching databases. Never reset the production database or replay the old migration.

For the next deployment improvement, build an immutable Linux release in CI and stage it in a versioned directory with shared persistent uploads, logs and environment configuration. Verify the candidate before switching traffic and retain the prior directory for rapid rollback.
