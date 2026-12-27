# Contributing to Argus One

Thanks for taking the time to contribute. Argus One is a small, focused Zotero plugin — keeping its scope tight is part of the design.

## Reporting bugs and requesting features

- Search [open issues](https://github.com/CTTIR/argus-one/issues) before filing a new one.
- For bugs, include your Zotero version, OS, plugin version, and a minimal reproduction (a small library export is ideal).
- For features, please describe the use case before the implementation — Argus One deliberately limits itself to DOI-keyed merging.

## Development setup

1. Clone the repo.
2. The plugin source lives in `src/argus-one/`.
3. Run `node --test tests/*.test.cjs` (Node.js 18+).
4. Run `python3 tools/build.py`, then `python3 tools/build.py --check`.
5. Use the resulting `dist/argus-one-<version>.xpi` only in a disposable Zotero
   profile until live validation succeeds. Preserve historical root archives.
6. Enable Zotero debug output when testing. Native merges are per-group
   transactions; do not add an outer transaction around the merge API.

## Pull requests

- Branch from `main`.
- Keep changes focused. One logical change per PR.
- Update `CHANGELOG.md` under `## [Unreleased]`.
- Bump `version` in `src/argus-one/manifest.json` and `CITATION.cff` only when cutting a release — usually a maintainer task.
- Match the existing code style (plain, no build step, no transpilation).

## Releases

Maintainer checklist:

1. Update version in `src/argus-one/manifest.json`, `CITATION.cff`, and `CHANGELOG.md`.
2. Tag the release: `git tag v<version> && git push --tags`.
3. Build the `.xpi` and attach it to a GitHub Release.
4. If a DOI is desired, ensure the Zenodo–GitHub integration is enabled before publishing the release; copy the minted DOI into `CITATION.cff` and the README BibTeX entry.

## License

By contributing you agree that your contributions will be licensed under the [MIT License](LICENSE).

## Native desktop checks

On macOS or Linux, run the packaged plugin in a new disposable profile.
On macOS, close Zotero before testing and keep it closed during the run.
Zotero shares a temporary directory across profiles. The runner checks for a
running instance and locks out concurrent native tests across these plugins.
Use a fresh output directory for each run. Omit `--locale` for the default
language or choose `en-US` or `de-DE` to verify the selected host language.

```sh
python3 tools/test_zotero.py --zotero /path/to/zotero --xpi /path/to/plugin.xpi --output /tmp/new-evidence --locale de-DE
```

The runner verifies the plugin version, waits for Zotero to exit normally,
then checks the disposable SQLite database for structural errors and broken
foreign keys. A passing fixture alone cannot override a failed shutdown.
Inspect `receipt.json`, `result.json` and `host.log` in the output directory.
