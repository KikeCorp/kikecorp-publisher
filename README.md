# KikeCorp Publisher — Lite

[![Version](https://img.shields.io/badge/version-1.3.0-blue)](CHANGELOG.md)
[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![Worker tests](https://github.com/KikeCorp/kikecorp-publisher/actions/workflows/worker-tests.yml/badge.svg?branch=main)](https://github.com/KikeCorp/kikecorp-publisher/actions/workflows/worker-tests.yml)

A small Cloudflare Worker that schedules daily Cloudflare Pages rebuilds. Hugo decides which articles are eligible for publication. The Worker tracks the deployment and sends a success, failure or uncertainty email to an administrator.

## Optional IndexNow integration (1.3.0)

### Editorial fingerprints from Hugo

Deploy the Hugo site first. Check that `/indexnow.json` returns JSON with numeric version 3 and a `posts` array. Each entry contains an absolute canonical article URL in `url` and 64 lowercase hexadecimal characters in `hash`. The URLs must match the article subset of the sitemap exactly. Missing, duplicate or invalid entries abort the run. Generate hashes from article source and metadata before CDN transformations. Keep the manifest and sitemap fresh on the CDN.

Finish pending local receipts. Deploy this module, keep the same D1 binding, credentials, delivery mode and schedule. Set the Worker text variable `INDEXNOW_SOURCE=hugo`. The default remains HTML for existing installations. Once v3 records exist, this version refuses a downgrade to HTML. Keep the Hugo output enabled.

Preview reads the next batch without saving. Run a normal sync to upgrade existing fingerprints. An unchanged 1.2.x HTML fingerprint converts silently. A page already different at migration time can cause one precautionary notification. Only an accepted receipt advances a changed fingerprint. No SQL migration is required.

After migration, unchanged editorial hashes skip HTML requests. New or changed articles still require successful live HTML, canonical and robots checks. Deletions require HTTP 404 or 410. Changes limited to rendered shortcodes, images, templates or CDN output may need a separate editorial update. The manifest contains no article text.

### Local synchronization guards in 1.2.2

Update both the Worker and the Windows client. After the first batch, the client sends the original `expectedDeployment` and the list of URLs already accepted in that run (`sent`, up to 120 entries) with each reserve request. A changed deployment or repeated candidate stops the run before a new reservation. Older clients omit these optional fields. No database or fingerprint migration from 1.2.1 is needed.

### Updating from 1.2.0

Keep the existing D1 tables, settings and local client. Finish pending receipts first. Deploy the Worker and run a regular sync before publishing again. The first sync checks old fingerprints in batches of six even if the Pages deployment has not changed. Preview never writes a migration. The waiting count can temporarily include previously accepted articles.

The Worker compares each page with the stored 1.2.0 fingerprint using the original algorithm. An exact match upgrades the record without sending a notification. If the rendered page has already changed, the old digest cannot distinguish a recommendation change from a real edit. The Worker then submits that page once under the normal receipt and retry rules. Subsequent comparisons ignore the KikeCorp `aside.kc-related` block following the article body. Keep that reserved class for recommendations only.


The scheduler continues to run without IndexNow. With no INDEXNOW_MODE set, the new endpoint is unavailable. The integration targets one Hugo site per D1 database, with a single XML sitemap, canonical URLs under `/posts/slug/` and PaperMod-style HTML. Keep the existing deployment cron and DB binding.

1. Run `indexnow.sql` once against the existing D1 database. Do not rerun the base schema on upgrade.
2. Set `INDEXNOW_SITE` to the canonical HTTPS origin without a trailing slash. Set `INDEXNOW_KEY` to the public verification key (8–128 letters, digits or hyphens). Serve that exact key at `/<key>.txt`. The key is public and grants no administration rights.
3. Set a separate random secret `INDEXNOW_TOKEN` of at least 32 characters and optionally a distinct read-only secret `INDEXNOW_READ_TOKEN` for the editorial dashboard. Set `INDEXNOW_MODE=preview`. Deploy the module, open `/indexnow` over HTTPS on the Worker, enter the admin token and simulate a batch. Keep access controls in place.
4. Only when ready, set `INDEXNOW_MODE=live`. Existing `DRY_RUN=true` blocks real sends too. Do not disable it solely to test IndexNow because it controls Pages rebuilds. Test a single URL with the manual button before enabling the additional UTC trigger `3,13,23,33,43,53 * * * *`. Use the exact expression. Remove this additional trigger and revert to preview to pause.
5. The first automatic pass starts a backfill of all eligible posts in batches of six. Later checks compare the active successful Pages production deployment including Git pushes, skipping intermediate releases between polls. Title, description and article HTML changes trigger notifications. A missing sitemap entry requires HTTP 404 or 410 before a deletion is sent. Set a new database for a different site. Maximum 2000 posts, subject to Worker CPU and D1 limits.
6. HTTP 200 and 202 acknowledge receipt only. Monitor Bing separately. Transient errors back off up to five attempts, 429 pauses batches, permanent failures require manual review. Manual action forces a new submission. Timeouts or failure between sending and writing D1 may produce duplicates. Review D1 history in `indexnow_events` and monitor Worker CPU, especially on the free plan.

The admin panel lists the latest ten HTTP requests separately from per-URL events. It records the batch size, response time, status, Retry-After (seconds, HTTP date, missing or invalid), global pause and a limited diagnostic message from plain text or JSON. These details are stored in the existing D1 state and excluded from read-only snapshots. Past events cannot be reconstructed. No migration or additional secret is required for 1.1.0 installations. A 429 without a usable Retry-After triggers a local ten-minute minimum pause, which is not an upstream guarantee.

The JSON endpoint accepts POST /indexnow with Bearer authentication. Actions are `status`, `preview`, `auto` (one real batch), and `manual` (requires url). The reader is restricted to {"action":"status"} and receives counters plus the latest 100 events. The built-in admin interface is in French. Run `node test-lite.mjs` to exercise all suites with simulated network calls.

[Protocol](https://www.indexnow.org/documentation)

## Local delivery from a trusted workstation

Use this optional mode instead of automatic Worker delivery. No new D1 migration for 1.1.x. Keep the existing public key, DB, diagnostics, reader and Pages scheduler. Remove the additional IndexNow cron if installed. Deploy the new Worker, add a distinct random secret `INDEXNOW_LOCAL_TOKEN` (at least 32 characters), then set `INDEXNOW_MODE=local`. Leave `DRY_RUN` unchanged. Real reservations require it to already be false. The IndexNow cron and web send buttons are disabled in local mode. Publication triggers remain independent.

Use POST /indexnow over HTTPS with the local bearer token only when calling the Publisher. Never pass the bearer token to IndexNow. Supported actions:

- `status` returns the mode, site, pause, active reservation deadline and history. `preview` simulates the next batch without D1 writes.
- `reserve` optionally accepts a single published article URL as `url`. Without it, the Worker checks up to six candidates from the production sitemap and includes confirmed removals. Only changed items enter the reservation. When the result includes `reservation`, submit its exact URL list once with the public verification key. No reservation means no submission. Unchanged batches can advance the scan without an HTTP submission.
- `report` accepts the issued `ticket`, numeric `http` (0 for unknown transport outcome) and optional raw `retryAfter`. The client is trusted to report the real outcome. D1 records only URLs and fingerprints stored in the reservation. The most recent receipt is idempotent. Do not retry the external submission after an ambiguous response.
- A single reservation is valid for 15 minutes. A subsequent reservation detects an expired batch, records unknown delivery and schedules a delayed retry. The local client must stop after any 429. Existing cooldowns and blocked entries remain effective. Resolve outstanding receipts before changing mode. Keep a single trusted workstation and rotate the local token if necessary.

The admin console shows local delivery results. The read-only dashboard snapshot continues to work. A notification accepted outside the queue is not automatically reconciled.

## Status

This distribution is a portable adaptation of the KikeCorp Publisher 1.0.0 Lite Worker deployed on 12 December 2026. Project name and sender/recipient are now configuration variables rather than hard-coded values. Site-specific notification links have been removed. The production Worker itself has not been changed. The portable 1.0.1 adaptation has passed 36 local tests using SQLite and simulated services; it has not been deployed to Cloudflare. The original implementation completed its first real deployment on 13 December 2026, with 5 ms CPU for submission and 6 ms for follow-up. Those measurements apply to the original, not this adaptation.

## How it works

```mermaid
flowchart TD
    Cron["Cron · Europe/Paris slots"] --> Worker["Publisher Lite"]
    Worker --> Check{"D1 and Pages checks"}
    Check -->|Eligible| Hook["Production Deploy Hook"]
    Hook --> Build["Pages builds Hugo"]
    Check -->|Tracked ID| Follow["Read deployment status"]
    Build --> Follow
    Follow --> DB["Record outcome in D1"]
    DB --> Email["Notify administrator"]
    Check -->|Unresolved| Wait["Hold new requests"]
```

[Read the original KikeCorp implementation notes (French)](https://kikecorp.eu/posts/hugo-cloudflare-workers-publication-automatique/). The public Worker operates independently of the editorial dashboard.

## Requirements

- A Git-connected Cloudflare Pages project and a production Deploy Hook.
- Cloudflare Workers, a D1 database and an Email Sending binding.
- A Pages read-only API token scoped to your account.
- A verified email destination and an authorized sender. Workers Free only sends to verified destinations; check current service limits.
- Node.js 22.13+ for local tests (`node:sqlite`).

## Setup in the dashboard

1. Create a production Deploy Hook in the Pages project. Keep its URL secret.
2. Create a D1 database. Execute `schema.sql` in its SQL console (only for a new database; check an existing schema before migration).
3. Set up Email Sending and verify the destination address. Use a sending subdomain if your main domain already handles mail.
4. Create a Worker and deploy `worker.js` as an ES module.
5. Add D1 binding `DB` and Email Sending binding `EMAIL`. Restrict permitted sender/recipient in the email binding if available.
6. Configure the following variables and secrets. Do not commit any actual token, hook URL, account-specific configuration or raw logs.

| Name | Type | Example / purpose |
| --- | --- | --- |
| `CF_ACCOUNT_ID` | Text | Your account ID (32 hexadecimal characters) |
| `CF_PROJECT_NAME` | Text | `example-blog` |
| `ALERT_FROM` | Text | `publisher@notifications.example.com` |
| `ALERT_TO` | Text | `admin@example.com` (verified) |
| `DRY_RUN` | Text | `true` |
| `CF_API_TOKEN` | Secret | Pages read-only token |
| `CLOUDFLARE_DEPLOY_HOOK` | Secret | Production Deploy Hook URL |
| `DIAGNOSTIC_TOKEN` | Secret | A long randomly generated token |

The Worker accepts only simple lowercase Pages project names (letters, digits and hyphens). The sender and recipient are administrator-controlled; HTTP callers cannot supply arbitrary addresses.

## Schedule (Europe/Paris)

`5,20 4,5,10,11 * * *` (UTC)

Eight invocations per day; four useful local-time slots. The remaining four return without API or D1 calls. Paris and the two-attempt cap are fixed in the source.

| Paris time | Operation |
| --- | --- |
| 06:05 | Request daily rebuild if no conflicting or unresolved deployment |
| 06:20 | Check exact deployment ID and notify |
| 12:05 | Retry a confirmed failure or missed morning request, unless already successful or uncertain |
| 12:20 | Follow up if needed |

## Test and activate

```sh
node test-lite.mjs
```

Expected: `36 Lite tests passed`. SQLite may print an experimental feature warning. Tests make no real network calls or send emails.

From PowerShell (set `$WorkerURL` to your own endpoint and `$DiagnosticToken` securely in the session):

```powershell
$Headers = @{ Authorization = "Bearer $DiagnosticToken" }
$Result = Invoke-RestMethod -Uri "$WorkerURL/diagnostic" `
    -Method Post -Headers $Headers -ErrorAction Stop
$Result | ConvertTo-Json -Depth 8
```

The diagnostic is read-only in both modes. A fresh dry-run installation with no blockers returns a response like this one.

```json
{
  "version": "1.3.0",
  "status": "OK",
  "mode": "DRY_RUN",
  "local_date": "2026-12-19",
  "recent_deployments": 2,
  "active_or_unknown": 0,
  "attempts": [],
  "decision": "READY",
  "api_calls": 1,
  "deployment_triggered": false
}
```

Example after the Worker has confirmed a production deployment (selected fields).

```json
{
  "status": "OK",
  "mode": "LIVE",
  "attempts": [{"publication_date":"2026-12-19","attempt_number":1,"status":"verified"}],
  "decision": "ALREADY_PUBLISHED",
  "deployment_triggered": false
}
```

The first matching row wins. This snapshot describes blockers and recorded outcomes. It does not predict the next scheduled slot.

| Decision | Meaning |
| --- | --- |
| `WAIT_PENDING` | An unresolved attempt exists, possibly from an earlier date. |
| `WAIT_EXISTING_BUILD` | A recent production deployment is active or its state is unclear. |
| `ALREADY_PUBLISHED` | D1 confirms today's deployment or a recent successful production deployment was created today at or after 06:05 Paris time. Individual articles are not checked. |
| `RETRY_LIMIT_REACHED` | Both attempts for today have been used without a confirmed success. |
| `PREVIOUS_ATTEMPT_NOT_FAILED` | A closed attempt such as an administrative cancellation does not qualify for retry. |
| `READY` | No blocker was found. This can include one confirmed failure. Only the scheduler decides whether a slot is eligible. |

See [troubleshooting and D1 states](TROUBLESHOOTING.md) for recovery steps.

The authenticated POST `/test-email` is available only in DRY_RUN and can submit one message per 15-minute window. Verify the email is delivered. Never pass the token in the URL or commit it to Git.

Disable the old automatic scheduler (keep the manual workflow), ensure no Pages build is in progress, configure the Cron and set DRY_RUN=false. Check the first real build, the email and CPU logs. To stop automatic submissions, set DRY_RUN=true. Do not run two live schedulers.

## Upgrade from 1.0.0

1. Save the current Worker source and note its bindings, schedule and mode. Keep secrets in the platform.
2. Update any client that assumes `decision` can only be `READY` or `WAIT_EXISTING_BUILD`. The new diagnostic uses the same HTTP route and JSON fields.
3. Run `node test-lite.mjs` from the updated checkout. Deploy only the updated `worker.js` to the existing Worker with its bindings preserved. No D1 migration, new permissions or schedule changes are needed.
4. Check the version and decision with the authenticated diagnostic, then observe the next scheduled cycle. Roll back to the previous Worker source if needed.

## Operational limits

- Only the five most recent production deployments are checked before a new request. External/manual builds can race with the check. The D1 reservation protects this Worker's own concurrent invocations, not all other callers.
- At most two automatic POST attempts per Paris date. A missing deployment ID, timeout or ambiguous response is not retried blindly. Unresolved attempts can block following days; inspect Pages and D1 before repairing records.
- Success means a successful production deployment, not verification of every article. No automatic quota audit; Pages limits still apply. In a 31-day month, up to 62 automatic POST attempts, plus any independent builds.
- Email deduplication is best effort, not guaranteed exactly-once delivery. A missed invocation, CPU interruption, database failure or failed notification may go unreported. The optional PowerShell quota audit counts visible deployment history, not Cloudflare's authoritative usage counter; it has not been executed under Windows PowerShell here.

```sql
SELECT * FROM publication_attempts ORDER BY id DESC LIMIT 10;
SELECT * FROM alerts ORDER BY id DESC LIMIT 10;
```

## Files

- `worker.js`: Worker source.
- `test-lite.mjs`: 36 local regression tests using the distributed schema.
- `schema.sql`: D1 schema for new installations.
- `Get-PagesQuota.ps1`: optional read-only manual audit.
- `.gitignore`: excludes local secrets and diagnostic data.
- `TROUBLESHOOTING.md`: D1 states, incident checks and recovery.
- `CHANGELOG.md`: version history.

## References

- [Cloudflare Pages Deploy Hooks](https://developers.cloudflare.com/pages/configuration/deploy-hooks/)
- [Workers Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)
- [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
- [D1](https://developers.cloudflare.com/d1/)
- [Email Sending bindings](https://developers.cloudflare.com/email-service/configuration/send-bindings/)

## License

MIT — see [LICENSE](LICENSE).
