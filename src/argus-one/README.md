# Argus One 1.0.0

This version is in preparation. Installation is manual.

A DOI duplicate merger for Zotero 9 through 11. On hosts without native
merge Undo, including 9.0.6, an additional confirmation requires a full backup.

Install this build first in a disposable Zotero profile through Tools →
Plugins → Install Plugin From File. Keep a full library backup before real use.

Tools → Argus One: merge DOI duplicates… shows keys and titles for each DOI group.
Only personal-library regular items of one type with valid exact DOI identity
are eligible. Malformed or conflicting PMID or PMCID values block the whole group.
The newest record's field values win; empty fields and absent
creators are filled from older copies. Zotero's native merge handles collections,
tags, children, replacement/citation identity, related links and Undo where available.
It can consolidate attachments by PDF text or web title, even when files differ,
and keeps the earliest dateAdded.

Each group has its own transaction. A failure stops the run. Earlier completed
groups remain merged. Stale previews, pending edits and active database work are
refused. Save pending changes to child items or related records and rescan.
If recovery is incomplete, restart Zotero. Review all results before emptying
trash and rerun external Workbench extraction/audit after merges. Reversing trash alone is not a complete merge undo.

From the repository root, run `python3 tools/build.py` and
`python3 tools/build.py --check`. The plugin is built as
`dist/argus-one-1.0.0.xpi`. The update manifest lists no releases.

## Citation

> Raban Heller. *Argus One: DOI-based duplicate merger for Zotero* (Version 1.0.0) [Computer software]. <https://github.com/CTTIR/argus-one>
