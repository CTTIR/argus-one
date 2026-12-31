# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

## 1.0.0 · 2026-12-31

Published on [Zenodo](https://doi.org/10.5281/zenodo.21889976) with the installable XPI, source archive and SHA-256 checksums.

- Align the plugin version, archive names and software citation for 1.0.0.
  Installation remains manual.
- Remove obsolete root archives from the source tree. Previous revisions
  retain those files. Check each file in both new archives against source.

### Earlier development builds

- Candidate 0.1.3 preserves pending child, annotation and related-item edits
  during merge checks. Missing or reparented children and changes to the
  annotation list stop the group. Incomplete recovery requires a restart.
- Resolve cached and uncached items by ID. Keep the host's child display order
  intact. Show titles for all reviewed records and reasons for skipped groups.
- Extend the desktop fixture to cover unsaved notes and incoming links,
  replacement identity, and restoration of incoming links on Undo.

- Candidate 0.1.2 checks PMID and PMCID consistency across each DOI group.
  Scan in batches using Zotero's cache to preserve pending edits and avoid
  repeated reads. The macOS desktop test exercises the Tools menu via popup events.

- Reject conflicts between the DOI field and Extra. Stop discovery on disable.
- Verify the displayed Tools menu label and require backup confirmation on hosts
  without native merge Undo. Check SHA-256 receipts alongside both archives.
- Support Zotero 11, check the active second library tab in desktop tests, and
  reject incomplete or unexpected XPI members before temporary installation.

- Integrate the maintenance audit with the newer native Zotero merge safeguards.
  Preserve numeric zero fields, reject partial or malformed Extra DOI lines and
  impossible timestamps, and exclude foreign-library discovery results.
- Include the MIT licence in both reproducible archives; protect source and
  historical archive directories, and publish complete new artifacts without
  replacing an existing destination. Consolidate CI on Node.js 24.

### 0.1.1 local candidate — 2026-10-30

- Delegate merges to Zotero's native API to preserve replacement identity,
  incoming relations, notes, annotations, tags and collection behavior.
- Keep newest field selection and explicit blank filling, with strict DOI,
  item-type, personal-library, pending-edit, and stale-preview guards.
- Preview record identities before applying; report per-group transaction
  results and stop on failure instead of implying whole-run rollback.
- Declare compatibility through 10.0.*; retain 9.0 minimum without claiming
  every declared version has been exercised. Remove the nonexistent update feed.
- Add regression tests, reproducible non-overwriting builds and check CI.
- Preserve the historical 0.1.0 archives and citation metadata in the earlier revision.


## Development build 0.1.0 · 2026-05-28

### Added

- Initial implementation.
- Tools menu entry: **Argus One: merge DOI duplicates…**
- DOI-only duplicate detection with normalization
  (case-insensitive, strips `https://doi.org/`, `https://dx.doi.org/`, `doi:`;
  scans the `Extra` field as a fallback).
- Newest record (by `dateAdded`, tie-broken by `itemID`) wins on field conflicts;
  empty fields are filled from older copies.
- Union of tags, related items, and collection memberships across duplicates.
- Re-parents attachments and child notes from older copies to the survivor.
- Single-transaction execution: any error rolls the entire merge back.
- Compatibility with Zotero 9 and later.
