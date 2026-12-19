# Guru Study (`guru-study`)

Sample application folder for the HarshGuruJi CDN repository.

- Application manifest: `metadata/apps/guru-study.json`
- Version manifests: `metadata/versions/guru-study/1.0.0.json`, `metadata/versions/guru-study/1.1.0.json`
- Packages (repo storage): `packages/guru-study/<version>/<platform-key>/<filename>`
- Source icons and screenshots: `public/assets/icons/`, `public/assets/screenshots/`

The sample packages are tiny demo archives used to test the validation, scanning and deployment pipeline. They are not real installable apps. Replace them with your real APK/EXE files or use the R2 release-asset workflow for large packages.

Publish an update with:

```bash
npm run new-release -- --app guru-study --version 1.2.0 --file ./path/to/guru-study.apk --platform android --arch universal --changelog "What changed"
```
