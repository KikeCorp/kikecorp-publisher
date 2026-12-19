# Troubleshooting Publisher Lite

Start with the authenticated [diagnostic](README.md#test-and-activate). It reads the five newest production deployments and the current Paris day's attempts plus any unresolved older attempts. It never submits a hook, reconciles D1 or sends mail. An OK response means the diagnostic ran successfully. Check `decision` and `attempts` before taking any action.

## A rebuild appears stuck

1. Set `DRY_RUN=true` before any manual repair. Pause other schedulers and wait for any active Worker invocation to finish. Dry run stops automatic checks that would normally reconcile a tracked deployment.
2. Check the correct Pages account, project, production branch and deployment history, including older entries. Compare deployment IDs and UTC times with the Worker logs. The date used for the daily limit is in Europe/Paris.
3. Inspect D1 with the read-only queries below. Save the original rows and a database backup before editing anything. Keep logs and exports private.

```sql
SELECT id, publication_date, attempt_number, status, deployment_id,
       started_at, finished_at, error_message
FROM publication_attempts
WHERE status NOT IN ('failed', 'verified', 'cancelled')
ORDER BY id;

SELECT * FROM publication_days ORDER BY publication_date DESC LIMIT 10;
SELECT period, alert_type, status, created_at, sent_at
FROM alerts ORDER BY id DESC LIMIT 10;
```

| Attempt state | Meaning and next step |
| --- | --- |
| `reserved` | D1 recorded a reservation. The Worker may have stopped before or after sending the hook. Check Pages before considering another request. |
| `requested` | A deployment ID was recorded. Check that exact production deployment. Once API access works and LIVE mode resumes, the next useful slot can reconcile it automatically. |
| `unknown` | The hook response was ambiguous. A timeout does not establish failure. Look for an authoritative deployment ID in private logs and Pages. |
| `verified` | Pages confirmed a successful production deployment. Check the public article separately if necessary. |
| `failed` | A confirmed failure can allow the noon retry if it was the first attempt of the day and other checks pass. |
| `cancelled` | An administratively closed attempt. The Worker does not turn it into an automatic retry. |

### Recovering a reservation or an uncertain outcome

A single unresolved attempt can block later dates. If the deployment cannot be identified and the outcome is uncertain, keep the record intact and investigate with Cloudflare. Do not delete attempts, clear alerts to force a resend or send another hook to test the first one.

If you can positively identify the production deployment, a database administrator can reconnect the original attempt to its ID. Check the project and environment first. The following **write** example requires replacing all placeholders with the verified values. Use it only with scheduling paused and exactly one unresolved attempt. Never use a preview ID or infer a match solely from its timestamp.

```sql
UPDATE publication_attempts
SET status = 'requested', deployment_id = '<confirmed-deployment-id>',
    finished_at = NULL, error_message = NULL
WHERE id = <attempt-id> AND publication_date = '<YYYY-MM-DD>'
  AND attempt_number = <attempt-number>
  AND status IN ('reserved', 'unknown') AND deployment_id IS NULL;
```

Check that exactly one row changed. Otherwise stop and re-read the records. The daily summary may still show the previous status until reconciliation. The next LIVE cycle checks the ID and updates both tables when the deployment reaches a terminal state.

If you have conclusive evidence that no request was accepted and there is no ID to recover, an administrator can close that specific unresolved attempt as `cancelled` and align its latest `publication_days` summary. Record the evidence in the error fields and the completion time in `finished_at`. This preserves the attempt count and skips automatic recovery for that date. If multiple attempts are unresolved, investigate their history separately before changing any rows.

## API or Deploy Hook errors

- **Pages HTTP 401 or 403** — Check the read token's expiration, account scope, Pages read permission, account ID and project name. Replace an expired token in the Worker secret, then run the diagnostic again. Never print the token.
- **Invalid Deploy Hook** — Check that the secret contains the complete production hook URL. If it has been revoked, replace it in Pages and the Worker. The diagnostic validates the URL format only. It cannot confirm hook acceptance without triggering a build.
- **WAIT_EXISTING_BUILD** — Inspect the five recent production entries for an active or unfamiliar stage. Wait for a terminal state before investigating a manual rebuild.
- **RETRY_LIMIT_REACHED** — Inspect both attempts. Fix the underlying issue and preserve the daily limit. No automatic third attempt is scheduled.

## Missing email

Check the EMAIL binding, allowed sender, recipient verification and delivery logs. A `sent` row records provider acceptance, not inbox delivery. A `sending` or `unknown` row can mean the outcome is uncertain. Deduplication prevents another send for that period and alert type.

To send a separate test, enable dry run and use the same authenticated headers as the diagnostic.

```powershell
Invoke-RestMethod -Uri "$WorkerURL/test-email" -Method Post -Headers $Headers -ErrorAction Stop
```

Only one test is accepted per 15-minute window. Do not paste credentials or full diagnostic output into public issues.

## Resume

Run the diagnostic again. A repaired `requested` attempt still reports `WAIT_PENDING` until the LIVE cycle reconciles it. Confirm the deployment ID before resuming. For an older attempt, the same LIVE cycle can also submit today's rebuild if eligible. Restore one scheduler, check the next Worker log, then verify the Pages result, D1 rows and notification.
