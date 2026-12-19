# Setup Guide — HarshGuruJi CDN

## 1. Connect GitHub to Cloudflare

1. Create a Cloudflare account and add the `webguruji.online` zone.
2. Create an R2 bucket named `guru-cdn-packages` (or set `R2_BUCKET` variable).
3. Create an API token with **Workers Scripts:Edit**, **Workers R2 Storage:Edit** and **Account Settings:Read**.
4. In the GitHub repository settings, add secrets:
   - `CLOUDFLARE_API_TOKEN`
   - `CLOUDFLARE_ACCOUNT_ID`
5. Add variables:
   - `CDN_BASE_URL` = `https://cdn.webguruji.online`
   - `R2_BUCKET` = `guru-cdn-packages`

## 2. Custom domain and HTTPS

1. In Cloudflare Pages/Workers, add the custom domain `cdn.webguruji.online`.
2. Cloudflare provisions HTTPS automatically.
3. Add a DNS record for `cdn` pointing to the Pages/Worker target (CNAME or the provided target).
4. Keep the `CNAME` file in the repo root containing `cdn.webguruji.online`.

## 3. Publish the first package

1. Put the package in `packages/<app>/<version>/<platform-arch>/<file>`.
2. Create manifests with `npm run new-app` and `npm run new-release`.
3. Run `npm run validate` and `npm test`.
4. Commit and push to `main`.
5. Wait for the GitHub Actions workflow to finish.
6. Run `npm run verify:live` (or check the Actions summary).

## 4. Add the direct-download URL to GuruStore

1. Open the GuruStore application editor.
2. Paste the direct-download URL.
3. Click **Validate URL** and confirm filename, size and version.
4. Save the listing.

## 5. Manual settings checklist

- [ ] Cloudflare API token and account ID stored as GitHub secrets
- [ ] Custom domain `cdn.webguruji.online` verified
- [ ] HTTPS enabled
- [ ] R2 bucket created
- [ ] First package published and verified live
- [ ] GuruStore listing updated with the direct-download URL

## Troubleshooting

- **403 / permission errors on deploy**: the API token is missing a scope. Recreate it with the scopes above.
- **Scanner flagged a file**: review it manually, then add an approval entry to `metadata/scan-reviews.json`.
- **Immutability error**: do not change a published version. Publish a new version number.
- **Large file rejected**: switch to `"storage": "r2"` with a GitHub Release asset source.
- **Broken download link**: run `npm run verify:live` and check the Actions summary.
