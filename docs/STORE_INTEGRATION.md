# GuruStore Integration Points

This document maps where the existing GuruStore (SQLite/Supabase-backed app at `C:\Users\harsh\OneDrive\Desktop\HarshGuruJi\store`) must be connected to the CDN project in `C:\Users\harsh\OneDrive\Desktop\HarshGuruJi\cdn`.

## Existing backend

- The store is a frontend app backed by **Supabase**. Supabase client config lives in `js/supabase.js` and `js/supabase-head.js`.
- Markdown clue: the Supabase URL and anon key are in `js/supabase.js` as `SUPABASE_URL` and `SUPABASE_ANON_KEY`. The DB is `wumdbpyhpblvgjttsbpv`.
- Several migration SQL files exist in `store/`, for example `supabase_store_v5_downloads.sql`. They describe the download/mirror schema. Read them before writing new tables.

## Existing fields you should reuse

- `store_apps.download_url` — the direct-download URL already in the app record.
- `store_apps.apk_storage_path` — legacy local file path (not for CDN use).
- `store_apps.sha256_hash` — existing checksum on the app record.
- `store_apps.file_size` — existing size.
- `app_versions` — version records. The store already tracks `version`, `download_url`, `sha256_hash`, `apk_storage_path`, `signing_fingerprint`, `signature_scheme`, `changelog`/`whats_new`, `file_size`.
- `app_downloads` — download events, with `event_type` (click/request/delivered/failed), `version`, `mirror_used`, `http_status`, `error_message`.
- `download_mirrors` and `download_delivery_logs` already exist per the v5 migration SQL.

## New fields to add to the GuruStore app editor (Prompt 03 + Prompt 05 integration)

Add these fields to the upload/application editor (and persist them to the app record or a new linked `cdn_packages` table):

- `cdn_app_id` — matches the CDN manifest application ID (for example `guru-study`).
- `release_version` — the version this package row refers to.
- `platform` — `android` | `windows` | `macos` | `linux` | `ios` | `web`.
- `architecture` — `universal` | `x64` | `arm64` | etc.
- `direct_download_url` — the canonical CDN download URL (for example `https://cdn.webguruji.online/downloads/...`).
- `cdn_page_url` — the public application page URL (`https://cdn.webguruji.online/apps/...`).
- `file_size` — bytes.
- `sha256` — 64 lowercase hex.
- `storage_provider` — `repo` | `github-release` | `r2`.
- `storage_key` — repo relative path, release asset name, or R2 key.
- `source_commit_sha` — GitHub commit SHA for the manifest.
- `cdn_published` — boolean, set once CDN verification passes.
- `cdn_verified_at` — timestamp.

Prefer a new table `cdn_packages` linked to `store_apps` via `app_id`, so you do not have to alter the core `store_apps` table for every platform package. Keep `store_apps.download_url` as the default primary package URL used by the Download button.

## Validate URL button

Add a **Validate URL** button on the editor (Prompt 03 Section 7, Prompt 05 Section 5). Implementation:

- `GET https://cdn.webguruji.online/catalog.json` to check the app/version/package exists and read `filename`, `size`, `sha256`.
- Or `HEAD` the direct-download URL and inspect `Content-Disposition`, `Content-Length`, `Content-Type`, `200/206`, `x-cdn-sha256`, and ensure `Content-Type` is not `text/html`.
- Display: filename, size, version, sha256, status.
- Do not mark the package as CDN-published until validation succeeds.

## Public download flow

- The public **Download** button must use the stored `direct_download_url` (Prompt 04 Section 4, Prompt 05 Section 6).
- If multiple platform packages exist, show a platform/architecture selector on the details page first (Prompt 04 Section 3), then download.
- Record download events in `app_downloads` (Prompt 04 Section 5). Count only accepted deliveries, not page views.
- Keep the application details page reachable via a separate **Release details** link; do not redirect the details page to the CDN.

## Catalog import

The CDN emits `dist/catalog.json` and `https://cdn.webguruji.online/catalog.json`. The store can poll it to import releases automatically later (Prompt 05 Section 1). Keep manual URL entry working as the primary path now.

## Security rules

- Never store GitHub tokens or R2 secrets in store frontend JS or HTML.
- Persist integration credentials only on the backend/Secure storage, masked in the admin UI.
- Validate file extension, MIME type, and magic bytes in the upload flow; compute SHA-256.
- Do not claim a file is virus-free just because the extension is valid.

## Suggested next implementation order

1. Add `cdn_packages` table (or columns) to a new migration SQL under `store/`. Preserve existing `store_apps` and `app_versions` records.
2. Add Validate URL + the new editor fields to the admin upload form (`js/admin-upload.js`, the upload page HTML).
3. Wire the public Download button to use the new `direct_download_url` and platform selection (Prompt 04).
4. Add CDN catalog import and broken-link checks (Prompt 05 Section 8).
5. Connect the CDN Worker `cdn/cloudflare/worker.js` as the origin for `cdn.webguruji.online` once Cloudflare is configured.

## Notes

- Do not delete old files or old records until the new CDN URL is verified (Prompt 05 Section 1).
- The CDN and store are currently separate repositories (`cdn.git` and `store.git`). Keep them in sync via the catalog.json contract, not by duplicating binaries.
