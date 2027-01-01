# Hobby Tracker — dependency vulnerability audit and remediation plan

**Audit date:** 2026-12-31 (Asia/Jakarta)  
**Repository:** [DioSyahrizal/hobby-tracker](https://github.com/DioSyahrizal/hobby-tracker) (public)  
**Default branch:** main  
**Audited commit:** [fa3fd10cea1aa0e807ba6929bbb5338339fc399f](https://github.com/DioSyahrizal/hobby-tracker/commit/fa3fd10cea1aa0e807ba6929bbb5338339fc399f), 2026-04-21 12:07 UTC  
**Mode:** read-only; no repository settings, files, PRs, issues, commits or deployment changed.

## 1. Executive assessment

**Urgent if the API is still deployed and reachable, even if it is lightly used.** It is a Fastify 5 + Vite 6/TanStack Router React SPA + PostgreSQL/Drizzle monorepo, not a Next.js application. Its main security surfaces are a public login endpoint, JWT authentication, HTTP/multipart parsing, native image decoding, static files and production deployment tooling.

- Four workspace importers: root, apps/api, apps/web, packages/shared. 587 unique external package/version pairs and 587 pnpm snapshots; 215 reachable via production roots (146 API, 71 web, overlapping); 372 development-only. All snapshot graph references resolved, including workspace links and optional dependencies.
- Local public OSV npm database: **103 package/version/advisory rows, 94 distinct IDs, 32 affected package/version pairs**: 8 critical, 55 high, 33 moderate, 7 low. 62 rows production-root reachable (56 API, 7 web, with one shared); 41 dev-only.
- Five independently verified December Fastify advisories and one @fastify/jwt advisory absent from the bulk npm match: **109 lockfile rows, 100 distinct advisory IDs, 33 affected pairs** (8 critical, 59 high, 35 moderate, 7 low). Supplemental findings are API production-root reachable.
- The separately pinned package manager pnpm 10.30.3 (not a dependency in the lockfile) has **18 additional matches** (11 high, 7 moderate). Combined **127 rows/118 distinct advisory IDs** (8 critical, 70 high, 42 moderate, 7 low). These are matches, not proof of exploitable paths or incidents; some IDs refer to related or overlapping defects.
- No Dependabot config observed, and connector's alert endpoint is unsupported. Alert state and enablement are unknown, not zero.
- No Dockerfile, container lock or CI checks found. Deployment workflow directly pulls main, installs frozen lock, builds, migrates/seeds DB and reloads PM2 on VPS. Actual deployed commit, Node runtime, OS/PostgreSQL/PM2 versions and ingress are unknown.

### Priority queue

| Priority | Component | Locked | Verified patch floor / suggested candidate |
|---|---|---|---|
| P0 | Fastify | 5.8.5 | 5.12.10 (December vendor security release; npm latest verified) |
| P0 | @fastify/jwt + fast-jwt | 9.1.0 / 5.0.6 | @fastify/jwt 10.2.10 → fast-jwt >=6.3.4 (npm latest 6.3.8); test plugin major migration |
| P0 | @fastify/multipart → @fastify/busboy | 10.0.0 / 3.2.0 | multipart 10.1.10, busboy >=3.2.2 (latest 3.2.7) |
| P0 | sharp | 0.34.5 | >=0.35.5 (latest 0.35.6); validate native binaries |
| P0 | File upload/deletion | trusted stored coverUrl; MIME metadata only | validate image bytes before decoding; constrain local deletion path to generated filenames, add tests |
| P0 if dev exposed; otherwise P1 | Vite | 6.4.2 | 6.4.6; supported-line migration separately |
| P1 | @fastify/static | 9.1.1 | >=10.1.2; npm latest 11.0.0, review compatibility/dependency graph |
| P1 | Drizzle ORM / Kit | 0.40.1 / 0.30.6 | ORM >=0.45.2 (latest 0.45.4); Kit 0.31.11 candidate; review migrations |
| P1 | zod (all 3 workspaces) | 4.3.6 | >=4.6.6 (latest 4.6.7); update shared/API/web together |
| P1 | TanStack Router → seroval | router 1.168.23 / seroval 1.5.2 | seroval >=1.6.11; router 1.172.1 + plugin 1.170.3 candidate resolves router-core 1.173.1 with seroval ^1.8.3 |
| P1 | pnpm / Node runtime | 10.30.3 / Node >=24, .nvmrc 24 | pnpm 10.34.10 (latest-10 verified; no match in bulk dataset); Node >=24.24.0 (Dec 9 security release) |
| P2 | Dev and residual transitives | see Appendix A | update parents, re-scan, avoid uncontrolled major overrides |
| P2 | Monitoring / deploy | direct push to main | Dependabot alerts and weekly updates, daily offline scan, validated deployment |

Patch floors are based on matched advisory branches and supplemental vendor disclosures; candidate versions are not demonstrated to work together. Re-resolve and scan the whole updated graph, including newly introduced packages, validate actual installed versions and test. Do not blindly apply every floor as an override.

## 2. Most important findings and applicability

### Fastify HTTP surface (P0)

Current service listens on 0.0.0.0 and registers /api/auth/login, public health endpoint, and authenticated item/search/settings/cover routes. Fastify options in apps/api/src/server.ts do not explicitly set requestTimeout, connectionTimeout, handlerTimeout or HTTP/2. Production serves the bundle with @fastify/static and falls back to index.html for unmatched requests.

- [CVE-2026-135218 / GHSA-5jx6-q7gq-p2vm](https://github.com/fastify/fastify/security/advisories/GHSA-5jx6-q7gq-p2vm), high: body-buffer memory amplification. Public login is a body-accepting endpoint and default timeout configuration is present. Strong applicability if origin reachable; ingress buffering and limits may change actual exposure. Fixed 5.12.9.
- [CVE-2026-133326 / GHSA-xf8g-mcp2-r5vm](https://github.com/fastify/fastify/security/advisories/GHSA-xf8g-mcp2-r5vm), high: async hook rejection can be bypassed under specific client disconnect/later async hook conditions. apps/api/src/plugins/auth.ts uses async authenticate and async send branch. Later relevant asynchronous response hook not established. Test failure side effects on staging; fix 5.12.9.
- [CVE-2026-154395 / GHSA-7qrp-hgc9-5878](https://github.com/fastify/fastify/security/advisories/GHSA-7qrp-hgc9-5878), high: HTTP/2 stream-reset resource leak. App does not configure http2:true; this prerequisite is not observed. Fixed 5.12.10.
- [GHSA-fqjj-x8w6-f5vq](https://github.com/fastify/fastify/security/advisories/GHSA-fqjj-x8w6-f5vq), moderate: requires configured handlerTimeout, not observed. [GHSA-5qj4-j8jg-phhx](https://github.com/fastify/fastify/security/advisories/GHSA-5qj4-j8jg-phhx), moderate: registered $id header schema, not observed. Both fixed 5.12.9.
- Seven additional local database matches include malformed URL auth bypass via protected not-found handlers ([GHSA-p68q-wchp-6fh7](https://github.com/advisories/GHSA-p68q-wchp-6fh7)), async/boolean schema validation and header validation. Inspected routes use Zod schemas and default global SPA fallback, not a protected sibling not-found handler or JSON Schema $async. Treat as conditional; patch all through 5.12.10. [Fastify releases](https://github.com/fastify/fastify/releases/tag/v5.12.10).
- Transitive find-my-way 9.5.0: HTTP/2 DoS ([GHSA-c96f-x56v-gq3h](https://github.com/advisories/GHSA-c96f-x56v-gq3h)), >=9.7.0. New Fastify release depends on ^9.10.0. fast-uri 3.1.0: 12 URL parsing/normalization advisories via Fastify AJV compiler; reachability of affected operations is unproven given custom Zod validators, but update to >=3.1.9.

Patch framework first and configure finite request timeouts and body limits compatible with 5 MB uploads. Test legitimate slow requests, rate limits and graceful 4xx handling, not production attack requests.

### Authentication (P0)

The app is single-owner: uses APP_PASSWORD, signs JWT sub=owner for 30 days, enables HttpOnly/Secure (production)/SameSite Strict cookie. JWT secret must be >=32 characters. req.jwtVerify() used with static secret. These are useful protections.

- fast-jwt 5.0.6: 10 matches including three critical. [GHSA-gmvf-9v4p-v8jc](https://github.com/advisories/GHSA-gmvf-9v4p-v8jc) needs empty async key resolver; [GHSA-mvf2-f6gm-w987](https://github.com/advisories/GHSA-mvf2-f6gm-w987) needs whitespace-prefixed public key algorithm confusion; [GHSA-rp9m-7r4c-75qg](https://github.com/advisories/GHSA-rp9m-7r4c-75qg) needs custom collision-prone cache key. Static nonempty secret and absence of custom caching mitigate these specific scenarios. No authentication compromise established.
- [CVE-2026-157213 / GHSA-c76c-2mq5-6g7m](https://osv.dev/vulnerability/CVE-2026-157213) high: @fastify/jwt callback-based verification with dynamic key has bypass; request.jwtVerify and static keys explicitly not affected. Package version still affected. Update @fastify/jwt to 10.2.10 ([vendor release](https://github.com/fastify/fastify-jwt/releases/tag/v10.2.10)); upstream supports Fastify 5 from plugin version 9 onward, verified latest plugin declares fast-jwt ^6.3.4. Do not force new major into old plugin.
- Unknown crit header acceptance ([GHSA-hm7r-c7qw-ghp6](https://github.com/nearform/fast-jwt/security/advisories/GHSA-hm7r-c7qw-ghp6)) vendor says patched 6.2.0 despite bulk dataset listing no fixed event. The aggregate candidate >=6.3.4 is above it; use latest compatible 6.x and test.
- Additional hardening independent of CVE: implement login throttling at application and/or Cloudflare; existing IntervalLimiter controls outbound Jikan, not login abuse. Validate high-entropy password/JWT secret operationally (do not collect secrets). Explicitly allow intended JWT signing/verification algorithm, require sub=owner and relevant claims, verify expired/tampered/missing tokens rejected; consider shorter session duration and revocation on password rotation, logout and compromise. Add explicit Origin/CSRF controls for state-changing requests as defense in depth; verify SameSite/HTTPS behavior. Never expose bearer/JWT in logs.

### Multipart and native image decoding (P0)

apps/api/src/routes/cover.ts authenticates before parsing multipart. It checks declared MIME JPEG/PNG/WebP, buffers max 5MB, runs sharp(raw).resize(...).webp(), and serves written cover via /uploads/.

- @fastify/busboy 3.2.0 via @fastify/multipart: [GHSA-x8mw-p69m-v3mx](https://github.com/advisories/GHSA-x8mw-p69m-v3mx) and [GHSA-xjh9-v7x6-24jw](https://github.com/advisories/GHSA-xjh9-v7x6-24jw), high parser DoS; third moderate multipart header issue [GHSA-gxm5-99cw-xjw9](https://github.com/advisories/GHSA-gxm5-99cw-xjw9). Parsing is confirmed, actual pre-auth reachability depends on Fastify integration and request lifecycle. Update parent and verify busboy >=3.2.2. Latest multipart 10.1.10 depends on ^3.0.0; ensure lock resolves patched version rather than reusing old.
- sharp 0.34.5: [libvips GHSA-f88m-g3jw-g9cj](https://github.com/lovell/sharp/security/advisories/GHSA-f88m-g3jw-g9cj) high; [libheif GHSA-rgj7-g3m4-5g8c](https://github.com/advisories/GHSA-rgj7-g3m4-5g8c) high; [librsvg GHSA-wq5f-xc86-pv6w / CVE-2026-96889](https://github.com/lovell/sharp/security/advisories/GHSA-wq5f-xc86-pv6w) high, possible RCE depending on glibc Linux and runtime conditions. Processing user-provided bytes is confirmed. MIME allowlist checks untrusted metadata, not actual format; file size limit does not bound all decoded resource use. Auth limits exposure but does not remediate vulnerable parser. Upgrade to >=0.35.5 (latest published 0.35.6). Confirm sharp.versions on actual VPS, prebuilt versus system libvips, and Node ABI. If no current safe deployment, disable cover upload or restrict access until patch.
- Defensive validation: identify file signatures and decode only intended formats, configure sharp decoder blocking/allowlist per vendor guidance, use sensible pixel and dimension limits and concurrency/rate controls, enforce actual number of files and fields, reject invalid/truncated content, test valid JPEG/PNG/WebP and malicious-format rejection without live exploitation. Keep image processing sandboxed if practical.

### Independent source finding — local cover deletion path containment (P0/P1)

Confirmed code-level unsafe trust boundary, not assigned a CVE: itemCreateSchema/itemUpdateSchema allow editable arbitrary string coverUrl; apps/api/src/services/items.ts stores it. cover.ts later interprets existing URL with /uploads/ prefix as a local filename and joins that substring to UPLOADS_DIR before unlink. There is no check that it is a server-generated UUID .webp basename or that resolved path remains in uploads. An authenticated user who can edit an item can potentially cause deletion outside the upload directory subject to process permissions. Do not test destructive inputs on live VPS.

Fix: establish a distinct server-owned local cover identifier or validate existing stored local filenames to strict UUID.webp pattern and containment, refuse invalid path/encoding/separator values, forbid clients from claiming ownership of a local upload via generic coverUrl, restrict external cover URLs to intended protocols, and test invalid old values in a temporary directory to ensure files outside root remain untouched. Review deleteItem and all cleanup callsites for same boundary. Make upload DB/file operations recoverable; if DB update fails, clean newly created file. Public static /uploads/ is unauthenticated by design in current code; if covers are personal/private, use authenticated download instead of relying on obscure UUID filenames. No actual deletion or data exposure verified.

### Static serving / Drizzle / shared schemas (P1)

- @fastify/static 9.1.1: [GHSA-83w8-p2f5-377r](https://github.com/fastify/fastify-static/security/advisories/GHSA-83w8-p2f5-377r) high route guard bypass, [GHSA-8pvw-jcv7-9cmj](https://github.com/fastify/fastify-static/security/advisories/GHSA-8pvw-jcv7-9cmj) moderate allowedPath bypass. Static plugin registered for SPA and uploads; no protected subtree/allowedPath callback observed. Actual exposure conditional. >=10.1.2 (11.0.0 current, separate compatibility review). Do not use static routing guards for private files. Test SPA deep links, protected API 404 JSON (current fallback returns index.html for unmatched API paths), public asset path containment.
- drizzle-orm 0.40.1 [CVE-2026-39356 / GHSA-gpj5-g38j-94v9](https://github.com/drizzle-team/drizzle-orm/security/advisories/GHSA-gpj5-g38j-94v9), high, published Apr 6 (before last commit): unsafe dynamic SQL identifiers/aliases. items.ts uses static columns via enum-to-sort switch; search uses parameterized ilike; inspected settings/mood-tags queries use schema columns. No untrusted identifier construction established. Upgrade to >=0.45.2 (0.45.4 latest); inspect sql.identifier, .as and dynamic raw SQL. Preserve DB migrations and backup. Pair with drizzle-kit update only after checking migration compatibility; no destructive reset/push.
- Zod 4.3.6 in API, web and shared: [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) high resource exhaustion validating oversized collections. API uses Zod-based validator and arrays on request shapes, some already bounded; precise exploitability depends on validation behavior and body limits. Upgrade all three to >=4.6.6 (4.6.7 latest). Dev transitive Zod 3.25.76 requires parent upgrade; do not force Zod 4 on incompatible legacy consumer.

### SPA and development toolchain

- Vite 6.4.2: 8 matches, including [CVE-2026-140097 / GHSA-p4f5-76q4-ffq7](https://github.com/advisories/GHSA-p4f5-76q4-ffq7), critical RCE on network-reachable development server. Production uses vite build output served by Fastify, so development-server prerequisites are not present in the documented production architecture. vite.config.ts does not set host:true; do not expose dev/preview server via --host, tunnel or public bind. Upgrade Vite to 6.4.6 immediately on legacy major, then plan separately to supported stable line 8 with plugin/Node compatibility. Review [Vite advisory](https://github.com/vitejs/vite/security/advisories/GHSA-p4f5-76q4-ffq7).
- TanStack Router core pulls seroval 1.5.2 with 6 matches, two critical deserialization vulnerabilities ([GHSA-mv8w-475r-vwqw](https://github.com/advisories/GHSA-mv8w-475r-vwqw), [GHSA-p6vx-979v-rg4c](https://github.com/advisories/GHSA-p6vx-979v-rg4c)). App uses createRoot + createRouter, Vite SPA and conventional JSON fetch; no TanStack Start/SSR server deserializing untrusted Seroval payloads observed. Upgrade coordinated router/runtime/plugin/devtools; confirm seroval >=1.6.11 actual graph. Latest router 1.172.1 and plugin 1.170.3 are published; router-core 1.173.1 depends on seroval ^1.8.3 (latest 1.9.12). Recheck router devtools peers and generation of routeTree.gen.ts.
- React and ReactDOM 19.2.5: no direct package match in bulk dataset. No Next.js or React Server Components framework present, so do not conflate React2Shell with this SPA. Keep matched React pair and review current advisories with any update.
- shell-quote 1.8.3 (critical and high) is production-root reachable via drizzle-orm → optional Gel and dev via drizzle-kit; PostgreSQL is actual DB dialect. No shell parsing of user input established. Update compatible parent and confirm graph. cross-spawn 7.0.6 critical + high Windows command/argument injection via ESLint dev tooling: protect developer environments and update parent, not evidence of backend runtime command execution.
- glob/minimatch/brace-expansion are used through static file plugin and dev tooling. Advisory-derived global floors cross major; static 10.1.2 declares glob ^13.0.0, 11.0.0 declares ^14.0.0, so glob 15 floor cannot simply be installed without compatibility evaluation. Check current maintained backport availability and whether affected operations receive untrusted input; document residual if no compatible parent patch. 
- Older Drizzle Kit pulls esbuild 0.19.12 and 0.18.20; patched advisory floor 0.25.0. Latest kit 0.31.11 uses esbuild ^0.25.4 but also old @esbuild-kit/esm-loader. Verify both paths, avoid serving esbuild dev servers or force replacing nested versions across majors. Other toolchain matches listed in Appendix B.

### Package manager and infrastructure (P1)

pnpm pinned 10.30.3: 18 package-level advisories independently matched (Appendix C), including [GHSA-vx52-2968-3vc6](https://github.com/pnpm/pnpm/security/advisories/GHSA-vx52-2968-3vc6) and [GHSA-vq4v-j7r6-jq4m](https://github.com/pnpm/pnpm/security/advisories/GHSA-vq4v-j7r6-jq4m) (untrusted project configuration/tarball manifest trust boundaries). No malicious config found in this snapshot; package installs from untrusted changes are a supply-chain concern. Upgrade packageManager to exact 10.34.10 (published latest-10 dist-tag) and verify provenance; this version has no bulk OSV matches in local pnpm-only candidates. 10.x supported until April 30, 2027 per [pnpm security policy](https://github.com/pnpm/pnpm/security). Schedule major migration (not needed for this patch sprint). Preserve onlyBuiltDependencies allowlist and validate pnpm workspace policy (esbuild, sharp). Do not run installs from untrusted PRs with production credentials. Node >=24 / .nvmrc 24 does not pin patch, verify running node binary/PID and upgrade to Node 24.24.0+ [December security release](https://nodejs.org/en/blog/release/v24.24.0/). OS, PostgreSQL, PM2 and any proxy/tunnel updates need separate runtime inventory.

## 3. Staged implementation plan (for Codex; proposed only)

1. Before edits: confirm branch status/commit, inspect current deployment and whether public ingress exists. If obsolete, prefer take service offline before remediation. Back up DB, uploads and environment on host without exporting secrets; verify recovery. Keep staging separate from production.
2. Patch package manager and API in focused branch. Example commands below are proposed; run only after approval and verification, not blindly. They use minimum verified patch or current published candidate and preserve monorepo layout.
   
```bash
git status --short
git switch -c security/hobby-tracker-dependency-remediation
node --version
pnpm --version
# Update packageManager to pnpm@10.34.10, provision that version through trusted setup.
pnpm --filter @hobby-track/api add --save-exact fastify@5.12.10 @fastify/jwt@10.2.10 @fastify/multipart@10.1.10 sharp@0.35.6
pnpm --filter @hobby-track/api add --save-exact @fastify/static@10.1.2
pnpm --filter @hobby-track/api add --save-exact drizzle-orm@0.45.4
pnpm --filter @hobby-track/api add -D --save-exact drizzle-kit@0.31.11
pnpm --filter @hobby-track/shared add --save-exact zod@4.6.7
pnpm --filter @hobby-track/api add --save-exact zod@4.6.7
pnpm --filter @hobby-track/web add --save-exact zod@4.6.7
pnpm --filter @hobby-track/web add -D --save-exact vite@6.4.6
# Align router, router-plugin and devtools using verified peer compatibility.
pnpm -r why fast-jwt
pnpm -r why @fastify/busboy
pnpm -r why seroval
pnpm -r why glob
pnpm -r why esbuild
pnpm install --frozen-lockfile
pnpm lint
pnpm build
pnpm typecheck
```

The new lockfile may reuse vulnerable transitive versions even when parent permits newer. Use targeted update for affected dependency paths, scope override only if compatible and documented, and scan full graph. Test static plugin v10 with Fastify 5 (plugin compatibility metadata and startup); v11 is a potential further migration. Confirm fastify-type-provider-zod compatibility, update if necessary.

3. Implement the source-level fixes in cover.ts and item schemas/services. Add focused tests using temp uploads and an isolated test database. Add auth tests, request guards, and verify uniform secure fallback /api 404. Do not attempt proof-of-concept attacks against VPS.
4. Regression checklist:
   - Login wrong/right password, missing/tampered/expired token, logout, same-origin cookie behavior, origin checks and login rate limits; protected routes cannot run effects on rejected auth.
   - Create/update/delete/list/filter all hobby types, sort and pagination, mood tags selection, recommendations; settings and external metadata search (RAWG/Jikan/Books), upstream failure/cache paths.
   - Valid image upload/replacement, oversize/invalid-format rejection, allowed static serving, cleanup only within uploads, public/private cover policy. Test with actual Linux native library build.
   - Frontend route transitions, hard refresh, TanStack route generation, mobile mood menu from last commit, forms using shared schemas.
   - Database migrate rehearsal against disposable copy; no unexpected DDL, no production db:reset-dev/db:push. Seed reviewed for idempotency.
5. Compare old/new report and deployment SBOM. Require no newly introduced high/critical, and no unresolved applicable P0. Document any incompatible transitive residual with reason and expiry. Verify running commit, package versions, Node process, service health and backups after explicit approved deployment.

## 4. CI/CD and ongoing CVE monitoring

Workflow deploy.yml triggers on every main push and runs SSH via appleboy/ssh-action@v1.2.0. Good: frozen-lockfile install and set -e. Risk: no preceding PR checks in tree; mutable version tag, git pull may deploy newer than reviewed SHA, compile/migrate/seed on production, no rollback gate. Pin action to verified full SHA and verify host fingerprint; run CI with least privileges and no production credentials; isolate release and approval, deploy reviewed commit only, backup before migration and validate health. Do not merge Dependabot PRs straight into auto-deploy without approval.

Proposed .github/dependabot.yml (not applied; [GitHub reference](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference)). Root pnpm lock represents all workspaces; verify Dependabot resolves all workspace manifests.

```yaml
version: 2
updates:
  - package-ecosystem: "npm"
    directory: "/"
    schedule:
      interval: "weekly"
    open-pull-requests-limit: 5
    groups:
      fastify:
        patterns: ["fastify", "@fastify/*", "fastify-plugin", "fastify-type-provider-zod"]
      tanstack:
        patterns: ["@tanstack/*"]
      dev-tooling:
        applies-to: version-updates
        dependency-type: development
        update-types: ["minor", "patch"]
  - package-ecosystem: "github-actions"
    directory: "/"
    schedule:
      interval: "weekly"
```

- Enable dependency graph, Dependabot alerts and security updates in GitHub UI only with owner approval; alerts are distinct from weekly version update PRs. Existing alert list could not be obtained from connector. Owner can check Security → Dependabot or run authenticated `gh api --paginate repos/DioSyahrizal/hobby-tracker/dependabot/alerts`.
- Every PR: trusted pinned toolchain, pnpm install --frozen-lockfile, lint, typecheck, build, focused API tests and dependency review. Block newly introduced high/critical risk and require documented exceptions.
- Daily: scan exact lock with locally downloaded public OSV database using pinned OSV Scanner (verify current offline flags with help); separately scan pnpm packageManager version and Node releases. Store baseline results as restricted artifacts; no external credentials or env content. For this public repo npm audit may be run locally by owner, but verify data disclosure for private repos.
- Weekly: review both production and development paths, batch compatible minor/patch updates, run integration tests. Critical applicable issues same day; high within 72 h, moderate within 14 days, low next maintenance. Check live host OS, Postgres, PM2 and any proxy monthly. Audit after major dependency changes. No indication of exploitation based on this audit.

## 5. Evidence and limitations

Read exact branch/repo metadata, recursive tree, root/apps/api/apps/web/packages/shared manifests, pnpm v9 lock/workspace config, API server/auth/multipart/cover/search/upload helpers, rate limiter, env schema, routes and item/settings/mood-tag services, shared schemas, Vite config, browser API and entry points, deploy workflow, PM2 config, .nvmrc via GitHub connector. No secrets read, running server probed, package installation, tests, deployment, repository changes or active exploit validation.

Public OSV npm bulk ZIP (https://osv-vulnerabilities.storage.googleapis.com/npm/all.zip; last modified 2026-12-31 01:04:07 UTC), 235,087 JSON records, 528 matching-name affected entries. Locally traversed pnpm importers and snapshot edges (including workspace dependencies and optional/platform packages) with exact version matching for OSV explicit version and SEMVER/ECOSYSTEM range events. Withdrawn records excluded, no unresolved references or unparseable event bounds. Deduplicated by package/version/advisory ID, not CVE alias across libraries. Additional vendor advisory checks for Fastify/JWT and pinned pnpm separately. Severity follows database/vendor classification and may differ across sources. The public dependency advisory data was downloaded; repository inventory not sent to vulnerability scanning services. Queried public npm package metadata only to verify candidate releases and selected direct dependency ranges. No complete new graph generated. Confirm safe target against latest advisories and peer dependencies before install. Affected package version does not establish exploitable code path, actual platform, running code or compromise. Some advisories may be missing or updated after dataset timestamp. Optional Gel and platform binaries may not ship; SPA and dev toolchain exposure is not API runtime exposure. No OS, PostgreSQL, PM2, reverse proxy or deployed runtime scan.

## Appendix A — all affected locked package/version pairs

Each row lists an example path, not necessarily all paths; API/web production reachability means root graph reachability, not proof of execution. Candidate floors may be incompatible with parents. Update parents first, review residual and rescan.

| Package | Locked | Matches | Severity max | Example path | Candidate floor |
|---|---|---:|---|---|---|
| `cross-spawn` | 7.0.6 | 3 | CRITICAL | .:dev: . > eslint > cross-spawn | 7.1.1 |
| `fast-jwt` | 5.0.6 | 10 | CRITICAL | apps/api:prod: apps/api > @fastify/jwt > fast-jwt | 6.3.4 |
| `seroval` | 1.5.2 | 6 | CRITICAL | apps/web:prod: apps/web > @tanstack/react-router > @tanstack/router-core > seroval | 1.6.11 |
| `shell-quote` | 1.8.3 | 2 | CRITICAL | apps/api:prod: apps/api > drizzle-orm > gel > shell-quote | 1.11.0 |
| `vite` | 6.4.2 | 8 | CRITICAL | apps/web:dev: apps/web > vite | 6.4.6 |
| `@fastify/busboy` | 3.2.0 | 3 | HIGH | apps/api:prod: apps/api > @fastify/multipart > @fastify/busboy | 3.2.2 |
| `@fastify/jwt` | 9.1.0 | 1 | HIGH | apps/api:prod: apps/api > @fastify/jwt | 10.2.10 |
| `@fastify/static` | 9.1.1 | 2 | HIGH | apps/api:prod: apps/api > @fastify/static | 10.1.2 |
| `brace-expansion` | 1.1.14 | 6 | HIGH | .:dev: . > eslint > minimatch > brace-expansion | 1.1.21 |
| `brace-expansion` | 5.0.5 | 7 | HIGH | apps/api:prod: apps/api > @fastify/static > glob > minimatch > brace-expansion | 5.0.12 |
| `browserslist` | 4.28.2 | 2 | HIGH | apps/web:dev: apps/web > @tanstack/router-plugin > @babel/core > @babel/helper-compilation-targets > browserslist | 4.28.7 |
| `drizzle-orm` | 0.40.1 | 1 | HIGH | apps/api:prod: apps/api > drizzle-orm | 0.45.2 |
| `fast-uri` | 3.1.0 | 12 | HIGH | apps/api:prod: apps/api > fastify > @fastify/ajv-compiler > fast-uri | 3.1.9 |
| `fastify` | 5.8.5 | 12 | HIGH | apps/api:prod: apps/api > fastify | 5.12.10 |
| `find-my-way` | 9.5.0 | 1 | HIGH | apps/api:prod: apps/api > fastify > find-my-way | 9.7.0 |
| `js-yaml` | 4.1.1 | 5 | HIGH | .:dev: . > eslint > @eslint/eslintrc > js-yaml | 4.3.3 |
| `nanoid` | 3.3.11 | 3 | HIGH | apps/web:dev: apps/web > vite > postcss > nanoid | 3.3.18 |
| `postcss` | 8.5.10 | 3 | HIGH | apps/web:dev: apps/web > vite > postcss | 8.5.23 |
| `sharp` | 0.34.5 | 3 | HIGH | apps/api:prod: apps/api > sharp | 0.35.5 |
| `source-map-js` | 1.2.1 | 1 | HIGH | apps/web:dev: apps/web > @tailwindcss/vite > @tailwindcss/node > source-map-js | 1.2.2 |
| `zod` | 3.25.76 | 1 | HIGH | apps/web:dev: apps/web > @tanstack/router-plugin > zod | 4.6.6 |
| `zod` | 4.3.6 | 1 | HIGH | apps/api:prod: apps/api > @hobby-track/shared > zod | 4.6.6 |
| `baseline-browser-mapping` | 2.10.20 | 1 | MODERATE | apps/web:dev: apps/web > @tanstack/router-plugin > @babel/core > @babel/helper-compilation-targets > browserslist > baseline-browser-mapping | 2.11.0 |
| `esbuild` | 0.18.20 | 1 | MODERATE | apps/api:dev: apps/api > drizzle-kit > @esbuild-kit/esm-loader > @esbuild-kit/core-utils > esbuild | 0.25.0 |
| `esbuild` | 0.19.12 | 1 | MODERATE | apps/api:dev: apps/api > drizzle-kit > esbuild | 0.25.0 |
| `fast-copy` | 4.0.3 | 1 | MODERATE | apps/api:dev: apps/api > pino-pretty > fast-copy | 4.1.0 |
| `glob` | 13.0.6 | 4 | MODERATE | apps/api:prod: apps/api > @fastify/static > glob | 15.0.14 |
| `minimatch` | 10.2.5 | 2 | MODERATE | apps/api:prod: apps/api > @fastify/static > glob > minimatch | 11.0.25 |
| `semver` | 6.3.1 | 1 | MODERATE | apps/web:dev: apps/web > @tanstack/router-plugin > @babel/core > semver | 6.3.2 |
| `semver` | 7.7.4 | 1 | MODERATE | apps/api:prod: apps/api > fastify > semver | 7.8.6 |
| `turbo` | 2.9.6 | 2 | MODERATE | .:dev: . > turbo | 2.9.14 |
| `@babel/core` | 7.29.0 | 1 | LOW | apps/web:dev: apps/web > @tanstack/router-plugin > @babel/core | 7.29.6 |
| `esbuild` | 0.27.7 | 1 | LOW | apps/api:dev: apps/api > tsx > esbuild | 0.28.1 |

## Appendix B — all 109 lockfile advisory rows

Fixed versions are for the matched branch; use Appendix A aggregate or verified candidate. IDs linked to GitHub Advisory Database or vendor (where supplemented). Some advisories overlap.

| Package/version | Severity | Advisory | CVE alias(es) | Fixed | Summary |
|---|---|---|---|---|---|
| `cross-spawn@7.0.6` | CRITICAL | [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) | CVE-2026-137199 | 7.1.0 | cross-spawn: Command injection on Windows when spawning batch files |
| `fast-jwt@5.0.6` | CRITICAL | [GHSA-gmvf-9v4p-v8jc](https://github.com/advisories/GHSA-gmvf-9v4p-v8jc) | CVE-2026-44351 | 6.2.4 | fast-jwt: JWT auth bypass due to empty HMAC secret accepted by async key resolver |
| `fast-jwt@5.0.6` | CRITICAL | [GHSA-mvf2-f6gm-w987](https://github.com/advisories/GHSA-mvf2-f6gm-w987) | CVE-2026-34950 | 6.2.0 | fast-jwt: Incomplete fix for CVE-2023-48223: JWT Algorithm Confusion via Whitespace-Prefixed RSA Public Key |
| `fast-jwt@5.0.6` | CRITICAL | [GHSA-rp9m-7r4c-75qg](https://github.com/advisories/GHSA-rp9m-7r4c-75qg) | CVE-2026-35039 | 6.2.0 | fast-jwt: Cache Confusion via cacheKeyBuilder Collisions Can Return Claims From a Different Token (Identity/Authorization Mixup) |
| `seroval@1.5.2` | CRITICAL | [GHSA-mv8w-475r-vwqw](https://github.com/advisories/GHSA-mv8w-475r-vwqw) | CVE-2026-59940 | 1.5.3 | seroval: `seroval.fromJSON()` Promise resolver type confusion invokes attacker-controlled methods during deserialization |
| `seroval@1.5.2` | CRITICAL | [GHSA-p6vx-979v-rg4c](https://github.com/advisories/GHSA-p6vx-979v-rg4c) | CVE-2026-104846 | 1.6.2 | Seroval: `fromJSON()` Promise thenable assimilation invokes plugin-produced callables (bypass of GHSA-mv8w-475r-vwqw) |
| `shell-quote@1.8.3` | CRITICAL | [GHSA-w7jw-789q-3m8p](https://github.com/advisories/GHSA-w7jw-789q-3m8p) | CVE-2026-9277 | 1.8.4 | shell-quote quote() does not escape newlines in object .op values |
| `vite@6.4.2` | CRITICAL | [GHSA-p4f5-76q4-ffq7](https://github.com/advisories/GHSA-p4f5-76q4-ffq7) | CVE-2026-140097 | 6.4.6 | Vite: Network-exposed development server permits remote code execution |
| `@fastify/busboy@3.2.0` | HIGH | [GHSA-x8mw-p69m-v3mx](https://github.com/advisories/GHSA-x8mw-p69m-v3mx) | CVE-2026-19481 | 3.2.1 | @fastify/busboy vulnerable to Denial of Service via prototype-named multipart part header |
| `@fastify/busboy@3.2.0` | HIGH | [GHSA-xjh9-v7x6-24jw](https://github.com/advisories/GHSA-xjh9-v7x6-24jw) | CVE-2026-19484 | 3.2.1 | @fastify/busboy vulnerable to Denial of Service via oversized multipart boundary |
| `@fastify/jwt@9.1.0` | HIGH | [GHSA-c76c-2mq5-6g7m](https://github.com/fastify/fastify-jwt/security/advisories/GHSA-c76c-2mq5-6g7m) | CVE-2026-157213 | 10.2.10 | Callback verification with dynamic key bypass (vendor supplemental) |
| `@fastify/static@9.1.1` | HIGH | [GHSA-83w8-p2f5-377r](https://github.com/advisories/GHSA-83w8-p2f5-377r) | CVE-2026-15074 | 10.1.1 | @fastify/static vulnerable to route guard bypass via path traversal |
| `brace-expansion@1.1.14` | HIGH | [GHSA-3jxr-9vmj-r5cp](https://github.com/advisories/GHSA-3jxr-9vmj-r5cp) | CVE-2026-13149 | 1.1.16 | brace-expansion: DoS via exponential-time expansion of consecutive non-expanding {} groups |
| `brace-expansion@1.1.14` | HIGH | [GHSA-6j4f-fj2g-mc7p](https://github.com/advisories/GHSA-6j4f-fj2g-mc7p) | CVE-2026-102276 | 1.1.19 | brace-expansion: DoS via uncontrolled recursion in parseCommaParts causing stack exhaustion |
| `brace-expansion@1.1.14` | HIGH | [GHSA-mh99-v99m-4gvg](https://github.com/advisories/GHSA-mh99-v99m-4gvg) | CVE-2026-14257 | 1.1.17 | brace-expansion: DoS via unbounded expansion length causing an out-of-memory process crash |
| `brace-expansion@1.1.14` | HIGH | [GHSA-qhr7-859c-m2p7](https://github.com/advisories/GHSA-qhr7-859c-m2p7) | CVE-2026-102278 | 1.1.20 | brace-expansion: DoS via uncontrolled recursion on nested brace groups causing stack exhaustion |
| `brace-expansion@1.1.14` | HIGH | [GHSA-rgw5-rvv9-x895](https://github.com/advisories/GHSA-rgw5-rvv9-x895) | CVE-2026-69152 | 1.1.18 | brace-expansion: DoS via unbounded intermediate arrays, bypassing the CVE-2026-14257 mitigation |
| `brace-expansion@5.0.5` | HIGH | [GHSA-3jxr-9vmj-r5cp](https://github.com/advisories/GHSA-3jxr-9vmj-r5cp) | CVE-2026-13149 | 5.0.7 | brace-expansion: DoS via exponential-time expansion of consecutive non-expanding {} groups |
| `brace-expansion@5.0.5` | HIGH | [GHSA-6j4f-fj2g-mc7p](https://github.com/advisories/GHSA-6j4f-fj2g-mc7p) | CVE-2026-102276 | 5.0.10 | brace-expansion: DoS via uncontrolled recursion in parseCommaParts causing stack exhaustion |
| `brace-expansion@5.0.5` | HIGH | [GHSA-mh99-v99m-4gvg](https://github.com/advisories/GHSA-mh99-v99m-4gvg) | CVE-2026-14257 | 5.0.8 | brace-expansion: DoS via unbounded expansion length causing an out-of-memory process crash |
| `brace-expansion@5.0.5` | HIGH | [GHSA-qhr7-859c-m2p7](https://github.com/advisories/GHSA-qhr7-859c-m2p7) | CVE-2026-102278 | 5.0.11 | brace-expansion: DoS via uncontrolled recursion on nested brace groups causing stack exhaustion |
| `brace-expansion@5.0.5` | HIGH | [GHSA-rgw5-rvv9-x895](https://github.com/advisories/GHSA-rgw5-rvv9-x895) | CVE-2026-69152 | 5.0.9 | brace-expansion: DoS via unbounded intermediate arrays, bypassing the CVE-2026-14257 mitigation |
| `browserslist@4.28.2` | HIGH | [GHSA-73wf-gq98-2v4g](https://github.com/advisories/GHSA-73wf-gq98-2v4g) | CVE-2026-73088 | 4.28.7 | Browserslist: Uncaught crash / prototype write via untrusted browserslist-stats.json custom stats (normalizeStats) |
| `browserslist@4.28.2` | HIGH | [GHSA-c83g-rgw3-j3cx](https://github.com/advisories/GHSA-c83g-rgw3-j3cx) | CVE-2026-73089 | 4.28.7 | Browserslist: Unbounded memory growth (no cache eviction) via distinct query results, leading to eventual OOM |
| `cross-spawn@7.0.6` | HIGH | [GHSA-m6qr-m48x-3xhh](https://github.com/advisories/GHSA-m6qr-m48x-3xhh) | CVE-2026-137198 | 7.1.0 | cross-spawn: Argument injection on Windows via backslashes before a double quote |
| `cross-spawn@7.0.6` | HIGH | [GHSA-w3gc-668g-rf8f](https://github.com/advisories/GHSA-w3gc-668g-rf8f) | CVE-2026-137197 | 7.1.1 | cross-spawn: Command injection on Windows when the command is not a plain program name or path |
| `drizzle-orm@0.40.1` | HIGH | [GHSA-gpj5-g38j-94v9](https://github.com/advisories/GHSA-gpj5-g38j-94v9) | CVE-2026-39356 | 0.45.2 | Drizzle ORM has SQL injection via improperly escaped SQL identifiers |
| `fast-jwt@5.0.6` | HIGH | [GHSA-5hjw-83fp-phq9](https://github.com/advisories/GHSA-5hjw-83fp-phq9) | CVE-2026-107723 | 6.3.0 | fast-jwt : Silent claim-validator bypass when JWT payload is a JSON array |
| `fast-jwt@5.0.6` | HIGH | [GHSA-8wpc-h4q6-8fxv](https://github.com/advisories/GHSA-8wpc-h4q6-8fxv) | CVE-2026-107720 | 6.3.1 | fast-jwt: createVerifier accepts unsigned JWTs when key is '' or null and algorithms is explicitly set |
| `fast-jwt@5.0.6` | HIGH | [GHSA-hm7r-c7qw-ghp6](https://github.com/advisories/GHSA-hm7r-c7qw-ghp6) | CVE-2026-35042 | 6.2.0 (vendor) | fast-jwt accepts unknown `crit` header extensions (RFC 7515 violation) |
| `fast-uri@3.1.0` | HIGH | [GHSA-4c8g-83qw-93j6](https://github.com/advisories/GHSA-4c8g-83qw-93j6) | CVE-2026-13676 | 3.1.3 | fast-uri vulnerable to host confusion via failed IDN canonicalization |
| `fast-uri@3.1.0` | HIGH | [GHSA-7p8r-x3mc-p8w7](https://github.com/advisories/GHSA-7p8r-x3mc-p8w7) | CVE-2026-18446 | 3.1.5 | fast-uri vulnerable to host confusion via backslash authority introducer |
| `fast-uri@3.1.0` | HIGH | [GHSA-f65p-4m7j-42xc](https://github.com/advisories/GHSA-f65p-4m7j-42xc) | CVE-2026-75975 | 3.1.6 | fast-uri vulnerable to server-side request forgery via malformed IPv6 normalization |
| `fast-uri@3.1.0` | HIGH | [GHSA-jqff-g426-hqxp](https://github.com/advisories/GHSA-jqff-g426-hqxp) | CVE-2026-76172 | 3.1.6 | fast-uri vulnerable to host confusion via percent-encoded scheme normalization |
| `fast-uri@3.1.0` | HIGH | [GHSA-q3j6-qgpj-74h6](https://github.com/advisories/GHSA-q3j6-qgpj-74h6) | CVE-2026-6321 | 3.1.1 | fast-uri vulnerable to path traversal via percent-encoded dot segments |
| `fast-uri@3.1.0` | HIGH | [GHSA-qw65-cvwx-89v3](https://github.com/advisories/GHSA-qw65-cvwx-89v3) | CVE-2026-84292 | 3.1.7 | fast-uri vulnerable to authority injection via an unvalidated port in serialize |
| `fast-uri@3.1.0` | HIGH | [GHSA-v2hh-gcrm-f6hx](https://github.com/advisories/GHSA-v2hh-gcrm-f6hx) | CVE-2026-16221 | 3.1.4 | fast-uri vulnerable to host confusion via literal backslash authority delimiter |
| `fast-uri@3.1.0` | HIGH | [GHSA-v39h-62p7-jpjc](https://github.com/advisories/GHSA-v39h-62p7-jpjc) | CVE-2026-6322 | 3.1.2 | fast-uri vulnerable to host confusion via percent-encoded authority delimiters |
| `fastify@5.8.5` | HIGH | [GHSA-5jx6-q7gq-p2vm](https://github.com/fastify/fastify/security/advisories/GHSA-5jx6-q7gq-p2vm) | CVE-2026-135218 | 5.12.9 | Request body memory amplification DoS (vendor supplemental) |
| `fastify@5.8.5` | HIGH | [GHSA-667r-xxjv-c9mm](https://github.com/advisories/GHSA-667r-xxjv-c9mm) | CVE-2026-84504 | 5.12.2 | fastify vulnerable to request body replacement via an async validation result collision |
| `fastify@5.8.5` | HIGH | [GHSA-7qrp-hgc9-5878](https://github.com/fastify/fastify/security/advisories/GHSA-7qrp-hgc9-5878) | CVE-2026-154395 | 5.12.10 | HTTP/2 stream reset resource leak (vendor supplemental) |
| `fastify@5.8.5` | HIGH | [GHSA-9q9j-q6p8-xq58](https://github.com/advisories/GHSA-9q9j-q6p8-xq58) | CVE-2026-84428 | 5.12.2 | fastify vulnerable to header validation bypass via incomplete schema case normalization |
| `fastify@5.8.5` | HIGH | [GHSA-hwr6-493r-vm6h](https://github.com/advisories/GHSA-hwr6-493r-vm6h) | CVE-2026-84469 | 5.12.2 | fastify vulnerable to request validation bypass via skipped boolean false schemas |
| `fastify@5.8.5` | HIGH | [GHSA-p68q-wchp-6fh7](https://github.com/advisories/GHSA-p68q-wchp-6fh7) | CVE-2026-76169 | 5.12.2 | fastify vulnerable to authentication bypass via malformed URLs reaching encapsulated not-found handlers |
| `fastify@5.8.5` | HIGH | [GHSA-xf8g-mcp2-r5vm](https://github.com/fastify/fastify/security/advisories/GHSA-xf8g-mcp2-r5vm) | CVE-2026-133326 | 5.12.9 | Async authentication hook bypass on client disconnect (vendor supplemental) |
| `find-my-way@9.5.0` | HIGH | [GHSA-c96f-x56v-gq3h](https://github.com/advisories/GHSA-c96f-x56v-gq3h) | CVE-2026-47219 | 9.7.0 | find-my-way: DDoS with HTTP2 |
| `js-yaml@4.1.1` | HIGH | [GHSA-2883-xcg3-v3hh](https://github.com/advisories/GHSA-2883-xcg3-v3hh) | CVE-2026-84375 | 4.3.2 | js-yaml: maxTotalMergeKeys does not limit CPU use for empty merge sources |
| `js-yaml@4.1.1` | HIGH | [GHSA-2xrw-5p2q-h55j](https://github.com/advisories/GHSA-2xrw-5p2q-h55j) | CVE-2026-162278 | 4.3.3 | js-yaml: Uncontrolled Resource Consumption |
| `js-yaml@4.1.1` | HIGH | [GHSA-52cp-r559-cp3m](https://github.com/advisories/GHSA-52cp-r559-cp3m) | CVE-2026-59869 | 4.3.0 | js-yaml: YAML merge-key chains can force quadratic CPU consumption |
| `js-yaml@4.1.1` | HIGH | [GHSA-5p4m-2wfm-xmqj](https://github.com/advisories/GHSA-5p4m-2wfm-xmqj) | — | 4.3.1 | JS-YAML: Quadratic CPU consumption in !!omap resolution (3.x and 4.x) — CVE-2026-59870 fix not backported |
| `nanoid@3.3.11` | HIGH | [GHSA-28wg-ghj8-5hjv](https://github.com/advisories/GHSA-28wg-ghj8-5hjv) | CVE-2026-67214 | 3.3.16 | nanoid: non-secure generators can loop indefinitely with negative size |
| `nanoid@3.3.11` | HIGH | [GHSA-2v37-7h3g-55p8](https://github.com/advisories/GHSA-2v37-7h3g-55p8) | CVE-2026-67213 | 3.3.18 | nanoid: custom generators can loop indefinitely when size is zero |
| `nanoid@3.3.11` | HIGH | [GHSA-xwg4-73v4-xw9w](https://github.com/advisories/GHSA-xwg4-73v4-xw9w) | CVE-2026-73086 | 3.3.12 | nanoid: Integer Overflow or Wraparound |
| `postcss@8.5.10` | HIGH | [GHSA-6g55-p6wh-862q](https://github.com/advisories/GHSA-6g55-p6wh-862q) | CVE-2026-45623 | 8.5.12 | PostCSS: Arbitrary file read and information disclosure via attacker-controlled sourceMappingURL in CSS comments |
| `postcss@8.5.10` | HIGH | [GHSA-r28c-9q8g-f849](https://github.com/advisories/GHSA-r28c-9q8g-f849) | CVE-2026-73646 | 8.5.18 | PostCSS: Path Traversal in Previous Source Map Auto-Loading (sourceMappingURL) leads to Arbitrary .map File Disclosure |
| `seroval@1.5.2` | HIGH | [GHSA-7rv5-mrxv-xcr9](https://github.com/advisories/GHSA-7rv5-mrxv-xcr9) | CVE-2026-116580 | 1.6.8 | Seroval: Deserialization invokes attacker-chosen callables: AsyncIteratorFactoryInstance calls source.on(listener) without type check |
| `seroval@1.5.2` | HIGH | [GHSA-97r2-qh9m-474h](https://github.com/advisories/GHSA-97r2-qh9m-474h) | CVE-2026-116581 | 1.6.8 | Seroval: fromJSON deserializer trusts node-supplied array length and sequence doneAt (unauthenticated event-loop DoS) |
| `seroval@1.5.2` | HIGH | [GHSA-jp82-f5mq-hwhp](https://github.com/advisories/GHSA-jp82-f5mq-hwhp) | CVE-2026-104845 | 1.6.3 | Seroval: Memory exhaustion via unchecked TypedArray length in JSON deserialization |
| `seroval@1.5.2` | HIGH | [GHSA-wp97-x4hv-qvhp](https://github.com/advisories/GHSA-wp97-x4hv-qvhp) | CVE-2026-116584 | 1.6.8 | Seroval `fromJSON`/`fromCrossJSON` denial of service via unvalidated array node length |
| `sharp@0.34.5` | HIGH | [GHSA-f88m-g3jw-g9cj](https://github.com/advisories/GHSA-f88m-g3jw-g9cj) | CVE-2026-114113 | 0.35.0 | sharp inherited vulnerabilities in libvips: CVE-2026-33327, CVE-2026-33328, CVE-2026-35590, CVE-2026-35591 |
| `sharp@0.34.5` | HIGH | [GHSA-rgj7-g3m4-5g8c](https://github.com/advisories/GHSA-rgj7-g3m4-5g8c) | CVE-2026-114112 | 0.35.4 | sharp: Vulnerabilities in libheif: GHSA-g89c-p67h-r497 and GHSA-2jg2-4ch7-h545 |
| `sharp@0.34.5` | HIGH | [GHSA-wq5f-xc86-pv6w](https://github.com/advisories/GHSA-wq5f-xc86-pv6w) | CVE-2026-114111 | 0.35.5 | sharp : Vulnerability in librsvg dependency CVE-2026-96889 |
| `shell-quote@1.8.3` | HIGH | [GHSA-395f-4hp3-45gv](https://github.com/advisories/GHSA-395f-4hp3-45gv) | CVE-2026-13311 | 1.9.0 | shell-quote: Quadratic-complexity Denial of Service in `parse()` (CWE-407) |
| `source-map-js@1.2.1` | HIGH | [GHSA-68fv-2mgg-jv7q](https://github.com/advisories/GHSA-68fv-2mgg-jv7q) | CVE-2026-93749 | 1.2.2 | source-map-js allows event-loop denial of service through indexed source-map section offsets |
| `vite@6.4.2` | HIGH | [GHSA-587h-7wmj-h5pm](https://github.com/advisories/GHSA-587h-7wmj-h5pm) | CVE-2026-112942 | 6.4.4 | launch-editor: `fs.existsSync()` existence check can be bypassed on Windows |
| `zod@3.25.76` | HIGH | [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) | CVE-2023-54404 | 4.6.6 | Zod can exhaust memory while validating oversized constrained collections |
| `zod@4.3.6` | HIGH | [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) | CVE-2023-54404 | 4.6.6 | Zod can exhaust memory while validating oversized constrained collections |
| `@fastify/busboy@3.2.0` | MODERATE | [GHSA-gxm5-99cw-xjw9](https://github.com/advisories/GHSA-gxm5-99cw-xjw9) | CVE-2026-74866 | 3.2.2 | @fastify/busboy vulnerable to CRLF injection via multipart Content-Disposition filename and name |
| `@fastify/static@9.1.1` | MODERATE | [GHSA-8pvw-jcv7-9cmj](https://github.com/advisories/GHSA-8pvw-jcv7-9cmj) | CVE-2026-7120 | 10.1.2 | @fastify/static vulnerable to Authorization Bypass via Non-Canonical URL Paths |
| `baseline-browser-mapping@2.10.20` | MODERATE | [GHSA-w5vr-8v7q-w6rv](https://github.com/advisories/GHSA-w5vr-8v7q-w6rv) | CVE-2026-45819 | 2.11.0 | baseline-browser-mapping process termination on invalid input causes denial of service |
| `brace-expansion@1.1.14` | MODERATE | [GHSA-q2hr-2g5m-vwhr](https://github.com/advisories/GHSA-q2hr-2g5m-vwhr) | CVE-2026-102277 | 1.1.21 | brace-expansion: Quadratic-time expansion of the `{a},b}` rewrite causes CPU denial of service |
| `brace-expansion@5.0.5` | MODERATE | [GHSA-jxxr-4gwj-5jf2](https://github.com/advisories/GHSA-jxxr-4gwj-5jf2) | CVE-2026-45149 | 5.0.6 | brace-expansion: Large numeric range defeats documented `max` DoS protection |
| `brace-expansion@5.0.5` | MODERATE | [GHSA-q2hr-2g5m-vwhr](https://github.com/advisories/GHSA-q2hr-2g5m-vwhr) | CVE-2026-102277 | 5.0.12 | brace-expansion: Quadratic-time expansion of the `{a},b}` rewrite causes CPU denial of service |
| `esbuild@0.18.20` | MODERATE | [GHSA-67mh-4wv8-2f99](https://github.com/advisories/GHSA-67mh-4wv8-2f99) | — | 0.25.0 | esbuild enables any website to send any requests to the development server and read the response |
| `esbuild@0.19.12` | MODERATE | [GHSA-67mh-4wv8-2f99](https://github.com/advisories/GHSA-67mh-4wv8-2f99) | — | 0.25.0 | esbuild enables any website to send any requests to the development server and read the response |
| `fast-copy@4.0.3` | MODERATE | [GHSA-jggr-w7fw-pc2j](https://github.com/advisories/GHSA-jggr-w7fw-pc2j) | — | 4.1.0 | fast-copy: Stack exhaustion in fast-copy when copying deeply-nested values |
| `fast-jwt@5.0.6` | MODERATE | [GHSA-3j8v-cgw4-2g6q](https://github.com/advisories/GHSA-3j8v-cgw4-2g6q) | CVE-2026-35040 | 6.2.1 | fast-jwt: Stateful RegExp (/g or /y) causes non-deterministic allowed-claim validation (logical DoS) |
| `fast-jwt@5.0.6` | MODERATE | [GHSA-687g-22h4-j4w4](https://github.com/advisories/GHSA-687g-22h4-j4w4) | CVE-2026-107721 | 6.3.0 | fast-jwt clockTolerance: Infinity silently bypasses both exp and nbf validation (and persists in the verifier cache) |
| `fast-jwt@5.0.6` | MODERATE | [GHSA-cjw9-ghj4-fwxf](https://github.com/advisories/GHSA-cjw9-ghj4-fwxf) | CVE-2026-35041 | 6.2.1 | fast-jwt has a ReDoS when using RegExp in allowed* leading to CPU exhaustion during token verification |
| `fast-jwt@5.0.6` | MODERATE | [GHSA-x937-hj6v-793p](https://github.com/advisories/GHSA-x937-hj6v-793p) | CVE-2026-107719 | 6.3.4 | fast-jwt: Verifier cache accepts expired JWTs without iat. |
| `fast-uri@3.1.0` | MODERATE | [GHSA-hrr3-gc8f-f4qj](https://github.com/advisories/GHSA-hrr3-gc8f-f4qj) | CVE-2026-86472 | 3.1.8 | fast-uri vulnerable to inconsistent host case normalization via percent-encoded octets |
| `fast-uri@3.1.0` | MODERATE | [GHSA-w74x-v6f9-j3xg](https://github.com/advisories/GHSA-w74x-v6f9-j3xg) | CVE-2026-110306 | 3.1.9 | fast-uri vulnerable to URI scheme spoofing via percent-encoded scheme decoding |
| `fastify@5.8.5` | MODERATE | [GHSA-3m5p-2c4r-xxw2](https://github.com/advisories/GHSA-3m5p-2c4r-xxw2) | CVE-2026-16732 | 5.12.1 | fastify vulnerable to X-Forwarded-* spoofing under trustProxy hop-count |
| `fastify@5.8.5` | MODERATE | [GHSA-4mh8-r7rc-xpvc](https://github.com/advisories/GHSA-4mh8-r7rc-xpvc) | CVE-2026-92081 | 5.12.5 | fastify vulnerable to Denial of Service via unhandled exception on HTTP/2 trailer responses |
| `fastify@5.8.5` | MODERATE | [GHSA-5qj4-j8jg-phhx](https://github.com/fastify/fastify/security/advisories/GHSA-5qj4-j8jg-phhx) | CVE-2026-147708 | 5.12.9 | Registered header schema validation bypass (vendor supplemental) |
| `fastify@5.8.5` | MODERATE | [GHSA-fqjj-x8w6-f5vq](https://github.com/fastify/fastify/security/advisories/GHSA-fqjj-x8w6-f5vq) | CVE-2026-147697 | 5.12.9 | Handler timeout crash with pending hooks (vendor supplemental) |
| `fastify@5.8.5` | MODERATE | [GHSA-w2qp-rph6-63g4](https://github.com/advisories/GHSA-w2qp-rph6-63g4) | CVE-2026-18504 | 5.12.1 | fastify vulnerable to schema validation bypass via root primitive coercion mismatch |
| `glob@13.0.6` | MODERATE | [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4) | CVE-2026-118773 | 13.0.7 | Glob: AbortSignal cancellation bypass allows post-timeout filesystem traversal |
| `glob@13.0.6` | MODERATE | [GHSA-ph72-6qx5-m2gq](https://github.com/advisories/GHSA-ph72-6qx5-m2gq) | CVE-2026-162270 | 15.0.5 | Glob: includeChildMatches:false ignore pattern built from unescaped directory name leaks children and suppresses siblings |
| `glob@13.0.6` | MODERATE | [GHSA-qxr8-q827-836c](https://github.com/advisories/GHSA-qxr8-q827-836c) | CVE-2026-137196 | 14.0.6 | Glob : `ignore` patterns lack the braceExpandMax limit applied to `pattern` |
| `js-yaml@4.1.1` | MODERATE | [GHSA-h67p-54hq-rp68](https://github.com/advisories/GHSA-h67p-54hq-rp68) | CVE-2026-53550 | 4.2.0 | JS-YAML: Quadratic-complexity DoS in merge key handling via repeated aliases |
| `minimatch@10.2.5` | MODERATE | [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4) | CVE-2026-140006 | 11.0.8 | minimatch: minimatch.escape() output matches more or less than the literal input |
| `minimatch@10.2.5` | MODERATE | [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) | CVE-2026-118764 | 11.0.1 | minimatch has potential denial of service via globparts amplification |
| `postcss@8.5.10` | MODERATE | [GHSA-fxqj-rqcc-2cmp](https://github.com/advisories/GHSA-fxqj-rqcc-2cmp) | CVE-2026-69153 | 8.5.23 | PostCSS: incomplete fix of GHSA-6g55-p6wh-862q — attacker-controlled sourceMappingURL reads arbitrary .map files when `from` is unset |
| `semver@6.3.1` | MODERATE | [GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6) | CVE-2026-137201 | 6.3.2 | node-semver has Regular Expression Denial of Service (ReDoS) in range parsing |
| `semver@7.7.4` | MODERATE | [GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6) | CVE-2026-137201 | 7.8.6 | node-semver has Regular Expression Denial of Service (ReDoS) in range parsing |
| `turbo@2.9.6` | MODERATE | [GHSA-hcf7-66rw-9f5r](https://github.com/advisories/GHSA-hcf7-66rw-9f5r) | CVE-2026-45773 | 2.9.14 | Turbo: Login callback CSRF/session fixation |
| `vite@6.4.2` | MODERATE | [GHSA-698v-4r3x-3vcv](https://github.com/advisories/GHSA-698v-4r3x-3vcv) | CVE-2026-112943 | 6.4.4 | launch-editor: escapeCmdArgs() omits % escaping on Windows |
| `vite@6.4.2` | MODERATE | [GHSA-fx2h-pf6j-xcff](https://github.com/advisories/GHSA-fx2h-pf6j-xcff) | CVE-2026-53571 | 6.4.3 | vite: `server.fs.deny` bypass on Windows alternate paths |
| `vite@6.4.2` | MODERATE | [GHSA-r825-w8mm-5pxw](https://github.com/advisories/GHSA-r825-w8mm-5pxw) | CVE-2026-112944 | 6.4.4 | launch-editor: Editor CLI flag misinterpretation causing arbitrary command execution for some editors |
| `vite@6.4.2` | MODERATE | [GHSA-rq7h-c2jc-7f22](https://github.com/advisories/GHSA-rq7h-c2jc-7f22) | CVE-2026-112946 | 6.4.4 | Vite: Files outside `server.fs.allow` could be served when project paths match system paths on non-Windows machine |
| `vite@6.4.2` | MODERATE | [GHSA-v6wh-96g9-6wx3](https://github.com/advisories/GHSA-v6wh-96g9-6wx3) | CVE-2026-53632 | 6.4.3 | launch-editor: NTLMv2 hash disclosure via UNC path handling on Windows |
| `@babel/core@7.29.0` | LOW | [GHSA-4x5r-pxfx-6jf8](https://github.com/advisories/GHSA-4x5r-pxfx-6jf8) | CVE-2026-49356 | 7.29.6 | @babel/core: Arbitrary File Read via sourceMappingURL Comment |
| `esbuild@0.27.7` | LOW | [GHSA-g7r4-m6w7-qqqr](https://github.com/advisories/GHSA-g7r4-m6w7-qqqr) | — | 0.28.1 | esbuild allows arbitrary file read when running the development server on Windows |
| `fast-uri@3.1.0` | LOW | [GHSA-333x-w4r6-6crp](https://github.com/advisories/GHSA-333x-w4r6-6crp) | CVE-2026-110725 | 3.1.9 | fast-uri vulnerable to scheme injection via an unescaped first-segment colon in suffix references |
| `fast-uri@3.1.0` | LOW | [GHSA-xhq7-xmqj-769h](https://github.com/advisories/GHSA-xhq7-xmqj-769h) | CVE-2026-110095 | 3.1.9 | fast-uri vulnerable to improper path equivalence in relative reference normalization |
| `glob@13.0.6` | LOW | [GHSA-w4g8-mp59-hhc3](https://github.com/advisories/GHSA-w4g8-mp59-hhc3) | CVE-2026-162268 | 15.0.14 | Glob: Bypass of childrenIgnored() in GlobWalker.#step() and Processor.processPatterns() for Literal Path Prefixes |
| `turbo@2.9.6` | LOW | [GHSA-3qcw-2rhx-2726](https://github.com/advisories/GHSA-3qcw-2rhx-2726) | CVE-2026-45772 | 2.9.14 | Turbo: Unexpected local code execution during Yarn Berry detection |
| `vite@6.4.2` | LOW | [GHSA-9jrq-w75r-8gcw](https://github.com/advisories/GHSA-9jrq-w75r-8gcw) | CVE-2026-112945 | 6.4.4 | Vite: Cross origin script execution through Vite custom middleware |

## Appendix C — pnpm 10.30.3 packageManager pin (18 separate matches)

| Severity | Advisory | CVE aliases | Fixed in 10.x | Summary |
|---|---|---|---|---|
| HIGH | [GHSA-5wx6-mg75-v57r](https://github.com/advisories/GHSA-5wx6-mg75-v57r) | CVE-2026-55487 | 10.34.2 | pnpm: Manifest identity spoof satisfies allowBuilds and runs attacker lifecycle |
| HIGH | [GHSA-72r4-9c5j-mj57](https://github.com/advisories/GHSA-72r4-9c5j-mj57) | CVE-2026-59194 | 10.34.4 | pnpm: `patch-remove` could delete project-selected files outside the patches directory |
| HIGH | [GHSA-c59q-g84q-2gj5](https://github.com/advisories/GHSA-c59q-g84q-2gj5) | CVE-2026-82392 | 10.34.5 | pnpm: Virtual store linker path traversal via unvalidated depPath name in lockfileToDepGraph |
| HIGH | [GHSA-fr4h-3cph-29xv](https://github.com/advisories/GHSA-fr4h-3cph-29xv) | CVE-2026-59196 | 10.34.4 | pnpm: Hoisted install imports lockfile alias outside node_modules |
| HIGH | [GHSA-gj8w-mvpf-x27x](https://github.com/advisories/GHSA-gj8w-mvpf-x27x) | CVE-2026-55697 | 10.34.2 | pnpm: Repository-controlled configDependencies can select a pacquet native install engine |
| HIGH | [GHSA-hwx4-2j3j-g496](https://github.com/advisories/GHSA-hwx4-2j3j-g496) | CVE-2026-50016 | 10.34.0 | pnpm: Transitive dependency alias path traversal allows project path override via symlink replacement |
| HIGH | [GHSA-qrv3-253h-g69c](https://github.com/advisories/GHSA-qrv3-253h-g69c) | CVE-2026-59195 | 10.34.4 | pnpm: Path traversal in configDependencies env lockfile allows symlink creation outside node_modules/.pnpm-config |
| HIGH | [GHSA-rxhj-4m44-96r4](https://github.com/advisories/GHSA-rxhj-4m44-96r4) | CVE-2026-50015 | 10.34.0 | pnpm Vulnerable to Arbitrary File Write/Delete via Malicious Patch File (Path Traversal) |
| HIGH | [GHSA-vq4v-j7r6-jq4m](https://github.com/advisories/GHSA-vq4v-j7r6-jq4m) | CVE-2026-82393 | 10.34.5 | pnpm: A tarball dependency's manifest `name` escapes node_modules → arbitrary file write/overwrite on install |
| HIGH | [GHSA-vx52-2968-3vc6](https://github.com/advisories/GHSA-vx52-2968-3vc6) | CVE-2026-101043 | 10.34.5 | pnpm: Environment secrets exfiltrated via env-placeholder expansion in proxy settings read from an untrusted pnpm-workspace.yaml |
| HIGH | [GHSA-w466-c33r-3gjp](https://github.com/advisories/GHSA-w466-c33r-3gjp) | CVE-2026-55698 | 10.34.2 | pnpm: Project env lockfile can short-circuit package-manager resolution and execute lockfile-selected pnpm bytes |
| MODERATE | [GHSA-3qhv-2rgh-x77r](https://github.com/advisories/GHSA-3qhv-2rgh-x77r) | CVE-2026-55180 | 10.34.2 | pnpm: Repository config can expand victim environment secrets into registry requests before scripts run |
| MODERATE | [GHSA-4gxm-v5v7-fqc4](https://github.com/advisories/GHSA-4gxm-v5v7-fqc4) | CVE-2026-55699 | 10.34.2 | pnpm: Reserved bin name deletes PNPM_HOME during global remove |
| MODERATE | [GHSA-54hh-g5mx-jqcp](https://github.com/advisories/GHSA-54hh-g5mx-jqcp) | CVE-2026-50573 | 10.34.0 | pnpm: Unsafe default behavior breaks integrity check |
| MODERATE | [GHSA-cjhr-43r9-cfmw](https://github.com/advisories/GHSA-cjhr-43r9-cfmw) | CVE-2026-50017 | 10.34.0 | pnpm binds unscoped user-level npm auth credentials to a repository-selected registry |
| MODERATE | [GHSA-hg3w-7f8c-63hp](https://github.com/advisories/GHSA-hg3w-7f8c-63hp) | CVE-2026-48995 | 10.33.4 | pnpm: Tarball hash of GitHub git dependencies is not stored in lockfile |
| MODERATE | [GHSA-p4xf-rf54-rj3x](https://github.com/advisories/GHSA-p4xf-rf54-rj3x) | CVE-2026-50014 | 10.34.0 | pnpm: Git Fetch Argument Injection via Lockfile resolution.commit |
| MODERATE | [GHSA-q6j5-fjx5-2mc3](https://github.com/advisories/GHSA-q6j5-fjx5-2mc3) | CVE-2026-50021 | 10.34.1 | pnpm Has an Integrity Check Bypass via Missing Lockfile Integrity Field |

## Codex handoff prompt

> Read this Markdown audit for hobby-tracker as a remediation specification. Verify current branch and lockfile, fresh advisories, package manager and deployed Node versions. Present staged diffs and stop before pushes, PRs, GitHub settings or deployment. Start with Fastify 5.12.10, JWT plugin and fast-jwt, multipart/busboy, Sharp and safe cover deletion containment. Patch Vite (6.4.6 or supported line after compatibility review), then Drizzle, Zod, router/seroval, remaining tooling and transitive risks. Maintain current API and SPA features, use temporary test files and disposable database, run lint, build, typecheck and auth/upload/UI integration tests. Re-scan full new graph and report residual findings/advisory IDs. Propose CI/Dependabot config separately; no production migration or deployment without explicit approval.
