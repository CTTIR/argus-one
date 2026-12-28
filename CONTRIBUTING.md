# Contributing to Argus One

Thanks for taking the time to contribute. Argus One is a small, focused Zotero plugin — keeping its scope tight is part of the design.

## Reporting bugs and requesting features

- Search [open issues](https://github.com/CTTIR/argus-one/issues) before filing a new one.
- For bugs, include your Zotero version, OS, plugin version, and a minimal reproduction (a small library export is ideal).
- For features, please describe the use case before the implementation — Argus One deliberately limits itself to DOI-keyed merging.

## Development setup

1. Clone the repo.
2. The plugin source lives in `src/argus-one/`.
3. Run `node --test tests/*.test.cjs` (Node.js 18+) and
   `python3 -m unittest discover -s tests -p 'test_*.py' -v`.
4. Run `python3 tools/build.py`, then `python3 tools/build.py --check`.
5. Test `dist/argus-one-1.0.0.xpi` in a disposable Zotero profile. Use
   a fresh `--output PATH` for a revised build and check that same directory.
6. Enable Zotero debug output when testing. Each native merge opens its own
   transaction. Avoid wrapping the merge API in an outer transaction.

## Pull requests

- Branch from `main`.
- Keep changes focused. One logical change per PR.
- Update `CHANGELOG.md` under `## [Unreleased]`.
- Coordinate version changes with the maintainer.
- Match the existing plain JavaScript style.

## Preparing version 1.0.0

1. Check that the plugin manifest, `CITATION.cff`, `.zenodo.json`, changelog
   and current documentation agree on the version and software identity.
2. Run the tests and verify the XPI, source ZIP and SHA-256 receipt. Keep
   generated archives out of the source tree. Historical builds remain in Git
   history.
3. Qualify the exact XPI using the disposable desktop checks below. Record the
   tested host versions and review any limitations.
4. Keep the update list in `updates.json` empty during preparation. Tagging, publishing a GitHub
   release and depositing the software on Zenodo are separate release steps.
   Record a release date and version DOI only once verified.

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
