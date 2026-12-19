# HarshGuruJi CDN

GitHub-driven release catalog, validation pipeline and direct downloads for the HarshGuruJi ecosystem (GuruStore).

- CDN website: https://cdn.webguruji.online/
- Store: GuruStore
- Branding: By HarshGuruJi

## What this project does

1. You add an APK, EXE, MSI, ZIP or other package to `packages/` (or a GitHub Release asset for large files).
2. You add or update its manifest in `metadata/`.
3. You commit and push to `main`.
4. GitHub Actions validates the package, its checksum and its manifest.
5. Cloudflare hosts the application pages and serves the package through the CDN domain.
6. You copy the direct-download URL and paste it into the GuruStore listing.

Public application pages and direct-download URLs are kept separate.

## Repository layout

- `apps/` — one folder per application or game
- `packages/` — package files when repository size limits allow (25 MiB per file)
- `metadata/` — application and version manifests
- `src/` — CDN website source
- `public/` — icons, screenshots and public assets
- `scripts/` — validation, checksum, page generation and helper scripts
- `.github/workflows/` — automated validation and deployment
- `cloudflare/worker.js` — Cloudflare Worker that serves downloads with correct headers
- `tests/` — automated tests

## Quick start

```bash
npm ci
npm run validate
npm run build
npm run serve   # http://127.0.0.1:8787
npm test
```

## Publishing a new application

```bash
npm run new-app -- --id my-app --name "My App" --type app --category utility \
  --description "What it does" --developer "HarshGuruJi" --icon /assets/icons/my-app.svg \
  --screenshots /assets/screenshots/my-app-1.svg --tags "tool,utility" --featured
```

Then publish a version:

```bash
npm run new-release -- --app my-app --version 1.0.0 --file ./my-app.apk \
  --platform android --arch universal --minimum-os "Android 8.0" \
  --changelog "First public release"
git add packages metadata && git commit -m "release: my-app 1.0.0" && git push origin main
```

## Publishing a new version

Never overwrite a published version. Always use a new version number. `validate.js` rejects changed checksums, sizes or filenames on an existing version.

## Large files (R2 workflow)

GitHub and Cloudflare Pages have file-size limits. Packages larger than 25 MiB must use R2:

1. Upload the package to a GitHub Release (or any HTTPS URL).
2. Create the manifest with `"storage": "r2"` and a `source` block:

```json
"storage": "r2",
"source": { "type": "github-release", "tag": "v1.0.0", "asset": "my-app.apk" }
```

3. The pipeline downloads the asset into `.cache/packages/`, validates it, uploads it to R2 with Wrangler and serves it through the CDN.

See `docs/SETUP_GUIDE.md` for Cloudflare and R2 setup.

## URL structure

- Application page: `https://cdn.webguruji.online/apps/<app-id>/`
- Version page: `https://cdn.webguruji.online/apps/<app-id>/<version>/`
- Direct download: `https://cdn.webguruji.online/downloads/<app-id>/<version>/<platform-arch>/<filename>`

## GuruStore integration

Paste the direct-download URL into the GuruStore application editor and click **Validate URL**. The public Download button must use the direct-download URL. Keep a separate **Release details** link to the version page.

## Validation rules (rejected by CI)

- Duplicate version paths or download paths
- Missing package files
- Invalid manifests
- Checksum or size mismatch
- Changed files on an already published version
- Suspicious scan results without manual approval

## Manual settings you must configure

See `docs/SETUP_GUIDE.md`. In short: Cloudflare API token + account ID as GitHub secrets, custom domain `cdn.webguruji.online`, R2 bucket and (optional) destination addresses.

## Troubleshooting

- `MAIL`/deploy errors: check GitHub Actions logs.
- A package is flagged by the scanner: add an approval entry to `metadata/scan-reviews.json` only after manual review.
- Broken download link: run `npm run verify:live`.
- Remove an R2 object: `npm run remove-r2 -- <appId> <version>`.
