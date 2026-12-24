# Changelog

## 1.3.0 — Unreleased

- Support opt-in Hugo editorial hashes with sitemap validation, gradual D1 migration and unchanged-page request suppression.
- Preserve the local receipt protocol, deployment guards, live checks for changed pages and deletion checks.

## 1.2.2

- Reject a local continuation on another Pages deployment or an already submitted URL before issuing a ticket. Requires the updated local client for these safeguards.

## 1.2.1

- Exclude the KikeCorp related-posts panel from IndexNow comparisons while keeping the title, description and article body.
- Upgrade matching 1.2.0 fingerprints in existing D1 batches without resubmitting unchanged articles. No schema change.

## 1.2.0

- Add opt-in local delivery with a dedicated token, exclusive reservations and idempotent D1 receipts.
- Keep scheduled builds, existing live/preview modes and dashboard history compatible.

## 1.1.1

- Keep bounded admin-only IndexNow request diagnostics in existing state and distinguish local pauses from Retry-After values.
- Measure the global pause from response receipt and preserve per-URL retries.

## 1.1.0

- Add optional IndexNow reporting, protected manual controls, a separate cron and an additive D1 migration.
- Keep the publication schedule and the read-only diagnostics unchanged. IndexNow defaults to off.

## 1.0.1

- Expand the read-only diagnostic decisions to report unresolved attempts, production success, exhausted attempts and administrative closure. Clients matching decision strings should review the README before upgrading.
- Run the SQLite fixtures against the shipped `schema.sql` and add ten diagnostic regression cases (36 total).
- Document the upgrade, diagnostic examples and recovery steps. Show the current main-branch test result in the README.
- No changes to the scheduler, deployment submission, D1 schema or notification logic.

## 1.0.0 — 2026-12-13

Initial public Lite version.

- Daily Pages rebuild at 06:05 Europe/Paris, with conditional recovery at 12:05.
- Deployment status checks at 06:20 and 12:20.
- D1-backed attempt tracking, duplicate prevention and email deduplication.
- Success, failure and uncertainty notifications through Email Sending.
- Read-only authenticated diagnostic, dry-run mode and email test.
- Portable project and email configuration; no site-specific credentials or notification URLs.
- SQL schema, optional read-only PowerShell quota inventory and 26 passing local regression tests.

The public edition is an adaptation of the original Lite Worker validated in production on 13 December 2026. Its tests use simulated services; the portable edition has not been independently deployed to Cloudflare. Quota inventory is an estimate, not the authoritative Cloudflare usage counter.

Earlier experimental versions are not distributed. Calendar analysis, individual article verification, GitHub API calls and automatic quota auditing were intentionally removed to simplify the architecture.
