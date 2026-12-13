# KikeCorp Publisher — Lite

[![Version](https://img.shields.io/badge/version-1.0.0-blue)](CHANGELOG.md)
[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![Tests](https://img.shields.io/badge/local%20tests-26%20passed-green)](test-lite.mjs)

A small Cloudflare Worker that schedules daily Cloudflare Pages rebuilds. Hugo decides which articles are eligible for publication. The Worker tracks the deployment and sends a success, failure or uncertainty email to an administrator.

## Status

This distribution is a portable adaptation of the KikeCorp Publisher 1.0.0 Lite Worker deployed on 12 December 2026. Project name and sender/recipient are now configuration variables rather than hard-coded values. Site-specific notification links have been removed. The production Worker itself has not been changed. The portable adaptation has passed 26 local tests using SQLite and simulated services; it has not been deployed to Cloudflare. The original implementation completed its first real deployment on 13 December 2026, with 5 ms CPU for submission and 6 ms for follow-up. Those measurements apply to the original, not this adaptation.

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

Expected: `26 Lite tests passed`. SQLite may print an experimental feature warning. Tests make no real network calls or send emails.

From PowerShell (set `$WorkerURL` to your own endpoint and `$DiagnosticToken` securely in the session):

```powershell
$Headers = @{ Authorization = "Bearer $DiagnosticToken" }
$Result = Invoke-RestMethod -Uri "$WorkerURL/diagnostic" `
    -Method Post -Headers $Headers -ErrorAction Stop
$Result | ConvertTo-Json -Depth 8
```

The diagnostic is read-only even in LIVE mode. Expect version 1.0.0, status OK, mode DRY_RUN, decision READY if nothing blocks the next build, and deployment_triggered false. The authenticated POST `/test-email` is available only in DRY_RUN and can submit one message per 15-minute window. Verify the email is delivered. Never pass the token in the URL or commit it to Git.

Disable the old automatic scheduler (keep the manual workflow), ensure no Pages build is in progress, configure the Cron and set DRY_RUN=false. Check the first real build, the email and CPU logs. To stop automatic submissions, set DRY_RUN=true. Do not run two live schedulers.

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
- `test-lite.mjs`: 26 local regression tests.
- `schema.sql`: D1 schema for new installations.
- `Get-PagesQuota.ps1`: optional read-only manual audit.
- `.gitignore`: excludes local secrets and diagnostic data.
- `CHANGELOG.md`: version history.

## References

- [Cloudflare Pages Deploy Hooks](https://developers.cloudflare.com/pages/configuration/deploy-hooks/)
- [Workers Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)
- [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
- [D1](https://developers.cloudflare.com/d1/)
- [Email Sending bindings](https://developers.cloudflare.com/email-service/configuration/send-bindings/)

## License

MIT — see [LICENSE](LICENSE).
