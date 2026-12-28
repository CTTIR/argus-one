const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync('src/argus-one/argus.js', 'utf8');

function fixture(options = {}) {
  const items = new Map(), calls = [], alerts = [], relationIndex = new Set();
  let busy = false;
  function item(id, changes = {}) {
    const fields = {DOI: '10.1234/example', title: 'Existing title', extra: '', ...changes.fields};
    const value = {
      id, key: 'ITEM000' + id, libraryID: 1, itemTypeID: 2, deleted: false,
      dateAdded: `2026-01-0${id} 00:00:00`, dateModified: '2026-01-10 00:00:00', version: 1,
      creators: [], tags: [], collections: [], relations: {}, attachments: [], notes: [], fields,
      dirty: false, saved: 0, reloaded: 0,
      isRegularItem: () => true, isTopLevelItem: () => true, isEditable: () => true,
      isFileAttachment: () => false, isAttachment: () => false,
      hasChanged() { return this.dirty; },
      getField(name) { return this.fields[name] ?? ''; },
      getUsedFields() { return Object.keys(this.fields); },
      setField(name, value) { if (name === options.failField) throw Error('field failed'); this.fields[name] = value; this.dirty = true; },
      getCreators() { return this.creators; }, setCreators(value) { this.creators = value; this.dirty = true; },
      getTags() { return [...this.tags]; }, getCollections() { return [...this.collections]; },
      getRelations() { return this.relations; },
      getAttachments(includeTrashed) { assert.equal(includeTrashed, true); return [...this.attachments]; },
      getNotes(includeTrashed) { assert.equal(includeTrashed, true); return [...this.notes]; },
      async loadAllData() {},
      async save() { this.saved++; },
      async reload(types, unchanged) { assert.equal(types, null); assert.equal(unchanged, true); this.reloaded++; this.dirty = false; },
      ...changes,
    };
    items.set(id, value);
    return value;
  }
  const nativeMerge = async (survivor, losers) => {
    assert.equal(busy, false, 'native merge must not be nested in another transaction');
    calls.push({survivor, losers, fields: {...survivor.fields}, creators: [...survivor.creators]});
    assert.equal(survivor.saved, 0, 'prepared blank fields remain unsaved until native merge');
    if (options.beforeNativeFailure) await options.beforeNativeFailure();
    if (options.failGroup === calls.length) throw Error('native merge failed');
    for (const loser of losers) loser.deleted = true;
    survivor.dirty = false;
  };
  const Zotero = {
    UndoHistory: { canUndo() {}, undo() {} }, debug() {}, Libraries: {userLibraryID: 1, get: () => ({editable: true, waitForDataLoad: async () => {}})},
    Search: class { addCondition() {} async search() { return [...items.keys()]; } },
    ItemFields: {getID: name => name, isValidForType: () => true},
    Items: {getAsync: async ids => ids.map(id => items.get(id)), async loadDataTypes() {}, merge: nativeMerge},
    URI: {getItemURI: item => `item:${item.id}`},
    Relations: {
      getByObject: async (type, uri) => [...items.values()]
        .flatMap(subject => Object.entries(subject.relations)
          .filter(([, targets]) => targets.includes(uri)).map(([predicate]) => ({subject, predicate}))),
      register(type, id, predicate, target) { relationIndex.add(JSON.stringify([id, predicate, target])); },
      unregister(type, id, predicate, target) { relationIndex.delete(JSON.stringify([id, predicate, target])); },
    },
    DB: {transactionInProgress: () => busy, executeTransaction() { throw Error('plugin must not open an outer transaction'); }},
  };
  const Services = {prompt: {confirm(window, title, message) { calls.preview = message; return options.confirm !== false; }}};
  const ChromeUtils = {importESModule(uri) {
    assert.equal(uri, 'chrome://zotero/content/mergeItems.mjs');
    if (options.compatibility) throw Error('module absent');
    return {mergeItems: nativeMerge};
  }};
  vm.runInNewContext(source, {Zotero, Services, ChromeUtils});
  return {argus: Zotero.ArgusOne, item, calls, alerts, setBusy: value => busy = value,
    window: {alert: value => alerts.push(value)}, Zotero, Services, relationIndex};
}

test('DOI normalization preserves suffix identity and rejects malformed keys', () => {
  const {argus} = fixture();
  assert.equal(argus.normalizeDOI('https://DX.DOI.org/10.1234/Example.'), '10.1234/example.');
  assert.equal(argus.normalizeDOI(' DOI: 10.1234/A;B '), '10.1234/a;b');
  for (const value of ['10.x/a', '10.12/a', '10.1234/a trailing', 'https://example.org/10.1234/a']) {
    assert.equal(argus.normalizeDOI(value), null);
  }
});

test('ambiguous Extra identifiers and invalid dedicated DOI are not guessed', () => {
  const f = fixture();
  assert.equal(f.argus.getItemDOI(f.item(1, {fields: {DOI: '', extra: 'DOI: 10.1234/a\nDOI: 10.1234/b'}})), null);
  assert.equal(f.argus.getItemDOI(f.item(2, {fields: {DOI: 'bad', extra: 'DOI: 10.1234/a'}})), null);
});

test('Extra DOI lines must be complete and every declared identifier must be valid', () => {
  const f = fixture();
  for (const extra of ['DOI: 10.1234/a trailing text', 'DOI: 10.1234/a\nDOI: invalid',
                       'DOI:\nDOI: 10.1234/a']) {
    assert.equal(f.argus.getItemDOI(f.item(1, {fields: {DOI: '', extra}})), null);
  }
  assert.equal(f.argus.getItemDOI(f.item(1, {fields: {DOI: '', extra: 'DOI: 10.1234/a\nDOI: 10.1234/A'}})), '10.1234/a');
});

test('discovery excludes other libraries, child items and deleted records', async () => {
  const f = fixture();
  f.item(1); f.item(2);
  f.item(3, {libraryID: 2}); f.item(4, {deleted: true});
  f.item(5, {isTopLevelItem: () => false}); f.item(6, {isRegularItem: () => false});
  const groups = await f.argus.findDuplicateGroups(1);
  assert.deepEqual(Array.from(groups[0], item => item.id), [1, 2]);
});

test('impossible calendar timestamps cannot determine the survivor', () => {
  const f = fixture(), old = f.item(1);
  for (const dateAdded of ['2026-02-30 00:00:00', '2026-13-01 00:00:00', '2026-01-01 24:00:00']) {
    assert.throws(() => f.argus.validateGroup([old, f.item(2, {dateAdded})]), /invalid dateAdded/);
  }
  assert.equal(f.argus.validateGroup([old, f.item(2, {dateAdded: '2024-02-29 00:00:00'})]), '10.1234/example');
});

test('plan is read-only, selects newest with ID tie-break, and excludes incompatible groups', () => {
  const f = fixture();
  const old = f.item(1), newest = f.item(2), tied = f.item(3, {dateAdded: newest.dateAdded});
  const {plans} = f.argus.planGroups([[old, newest, tied]]);
  assert.equal(plans[0].survivorKey, tied.key);
  assert.equal(old.deleted, false);
  assert.equal(f.calls.length, 0);
  const otherType = f.item(4, {itemTypeID: 4});
  assert.equal(f.argus.planGroups([[old, otherType]]).skipped.length, 1);
  assert.throws(() => f.argus.validateGroup([old, f.item(5, {libraryID: 2})]), /incompatible/);
});

test('native merge receives newest values, filled blanks and creators without pre-saving', async () => {
  const f = fixture();
  const older = f.item(1, {fields: {DOI: '10.1234/example', title: 'Older title', publicationTitle: 'Journal'}, creators: [{lastName: 'Author'}]});
  const newest = f.item(2, {fields: {DOI: '10.1234/example', title: 'Newest title', publicationTitle: ''}});
  const plan = f.argus.planGroups([[older, newest]]).plans[0];
  const result = await f.argus.mergeGroup(plan);
  assert.equal(result.survivorID, newest.id);
  assert.equal(f.calls[0].fields.title, 'Newest title');
  assert.equal(f.calls[0].fields.publicationTitle, 'Journal');
  assert.equal(f.calls[0].creators[0].lastName, 'Author');
  assert.equal(f.calls[0].losers[0], older);
  assert.equal(older.deleted, true);
});

test('numeric zero values are preserved and can fill an empty field', async () => {
  const f = fixture();
  const older = f.item(1, {fields: {DOI: '10.1234/example', volume: 10, issue: 0}});
  const newer = f.item(2, {fields: {DOI: '10.1234/example', volume: 0, issue: ''}});
  await f.argus.mergeGroup(f.argus.planGroups([[older, newer]]).plans[0]);
  assert.equal(f.calls[0].fields.volume, 0);
  assert.equal(f.calls[0].fields.issue, 0);
});

test('creator failure stops mutation and recovers prepared fields', async () => {
  const f = fixture();
  const older = f.item(1, {creators: [{lastName: 'Author'}]});
  const newer = f.item(2, {setCreators() { throw Error('creator rejected'); }});
  await assert.rejects(f.argus.mergeGroup(f.argus.planGroups([[older, newer]]).plans[0]), /creator rejected/);
  assert.equal(f.calls.length, 0);
  assert.equal(newer.reloaded, 1);
  assert.equal(older.deleted, false);
});

test('stale metadata, child membership and pending edits block a reviewed plan', async () => {
  for (const change of [item => item.fields.title = 'Changed', item => item.attachments.push(99), item => item.dirty = true]) {
    const f = fixture(), older = f.item(1), newer = f.item(2);
    const plan = f.argus.planGroups([[older, newer]]).plans[0];
    change(older);
    await assert.rejects(f.argus.mergeGroup(plan), /changed|unsaved/i);
    assert.equal(f.calls.length, 0);
    assert.equal(older.deleted, false);
  }
});

test('active transactions are refused instead of nesting native merge', async () => {
  const f = fixture(), items = [f.item(1), f.item(2)];
  const plan = f.argus.planGroups([items]).plans[0];
  f.setBusy(true);
  await assert.rejects(f.argus.mergeGroup(plan), /busy/);
  assert.equal(f.calls.length, 0);
});

test('field-copy failure is not swallowed or followed by a merge', async () => {
  const f = fixture({failField: 'publicationTitle'});
  const older = f.item(1, {fields: {DOI: '10.1234/example', publicationTitle: 'Journal'}}), newer = f.item(2);
  const plan = f.argus.planGroups([[older, newer]]).plans[0];
  await assert.rejects(f.argus.mergeGroup(plan), /field failed/);
  assert.equal(f.calls.length, 0);
  assert.equal(older.deleted, false);
  assert.equal(newer.reloaded, 1);
});

test('native failure reloads group objects and leaves successful previous groups disclosed', async () => {
  const f = fixture({failGroup: 2});
  f.item(1); f.item(2);
  const third = f.item(3, {fields: {DOI: '10.1234/second'}});
  const fourth = f.item(4, {fields: {DOI: '10.1234/second'}});
  await f.argus.runInteractive(f.window);
  assert.equal(f.calls.length, 2);
  assert.equal(third.deleted, false);
  assert.equal(fourth.reloaded, 1);
  assert.match(f.alerts.at(-1), /1 groups completed/);
  assert.match(f.alerts.at(-1), /Completed groups remain merged/);
  assert.equal(f.argus.running, false);
});

test('cancelling preview makes no changes and concurrent entry is rejected', async () => {
  const f = fixture({confirm: false}); f.item(1); f.item(2);
  await f.argus.runInteractive(f.window);
  assert.equal(f.calls.length, 0);
  assert.match(f.calls.preview, /Keep ITEM0002/);
  f.argus.running = true;
  await f.argus.runInteractive(f.window);
  assert.match(f.alerts.at(-1), /already running/);
});

test('compatibility API fallback still delegates to Zotero native merge', async () => {
  const f = fixture({compatibility: true});
  await f.argus.mergeGroup(f.argus.planGroups([[f.item(1), f.item(2)]]).plans[0]);
  assert.equal(f.calls.length, 1);
});

test('native failure restores child objects and the incoming relation index after partial saves', async () => {
  let attachment, annotation, note, related;
  const f = fixture({failGroup: 1, beforeNativeFailure() {
    attachment.parentID = 2;
    annotation.parentID = 21;
    note.parentID = 2;
    related.relations = {'dc:relation': ['item:2']};
    f.Zotero.Relations.unregister('item', related.id, 'dc:relation', 'item:1');
    f.Zotero.Relations.register('item', related.id, 'dc:relation', 'item:2');
  }});
  const older = f.item(1, {attachments: [20], notes: [22]}), newer = f.item(2);
  const restore = function () { this.parentID = this.originalParent; this.reloaded++; this.dirty = false; };
  annotation = f.item(23, {parentID: 20, originalParent: 20, reload: restore});
  attachment = f.item(20, {parentID: 1, originalParent: 1, reload: restore,
    isAttachment: () => true, isFileAttachment: () => true, getAnnotations: (_, asIDs) => asIDs ? [annotation.id] : [annotation]});
  note = f.item(22, {parentID: 1, originalParent: 1, reload: restore});
  related = f.item(30, {relations: {'dc:relation': ['item:1']},
    async reload() { this.relations = {'dc:relation': ['item:1']}; this.reloaded++; }});
  f.Zotero.Relations.register('item', 30, 'dc:relation', 'item:1');
  await assert.rejects(f.argus.mergeGroup(f.argus.planGroups([[older, newer]]).plans[0]), /native merge failed/);
  assert.equal(attachment.parentID, 1);
  assert.equal(annotation.parentID, 20);
  assert.equal(note.parentID, 1);
  assert.equal(related.reloaded, 1);
  assert.deepEqual([...f.relationIndex], [JSON.stringify([30, 'dc:relation', 'item:1'])]);
});

test('pending child edits are preserved and failed recovery blocks another merge', async () => {
  const f = fixture({failGroup: 1});
  const older = f.item(1, {notes: [20]}), newer = f.item(2);
  const note = f.item(20, {parentID: 1, dirty: true});
  const plan = f.argus.planGroups([[older, newer]]).plans[0];
  await assert.rejects(f.argus.mergeGroup(plan), /child or related item has unsaved/);
  assert.equal(f.calls.length, 0);
  assert.equal(note.dirty, true);
  note.dirty = false;
  note.reload = async () => { throw Error('read failed'); };
  await assert.rejects(f.argus.mergeGroup(plan), /Restart Zotero/);
  await assert.rejects(f.argus.mergeGroup(plan), /Restart Zotero/);
  assert.equal(f.calls.length, 1);
});

test('shutdown during loading cancels writes, including after the same object is reinitialized', async () => {
  for (const restart of [false, true]) {
    const f = fixture();
    const older = f.item(1), newer = f.item(2);
    const plan = f.argus.planGroups([[older, newer]]).plans[0];
    f.Zotero.Items.loadDataTypes = async () => {
      f.argus.shutdown();
      if (restart) f.argus.init({id: 'test', version: '1.0.0', rootURI: ''});
    };
    await assert.rejects(f.argus.mergeGroup(plan), /disabled/);
    assert.equal(f.calls.length, 0);
    assert.equal(newer.dirty, false);
    assert.equal(older.deleted, false);
  }
});

test('shutdown permits an in-flight native merge to finish but stops the next group', async () => {
  const f = fixture({beforeNativeFailure() { f.argus.shutdown(); }});
  const older = f.item(1); f.item(2);
  const nextOlder = f.item(3, {fields: {DOI: '10.1234/next'}});
  f.item(4, {fields: {DOI: '10.1234/next'}});
  await f.argus.runInteractive(f.window);
  assert.equal(f.calls.length, 1);
  assert.equal(older.deleted, true);
  assert.equal(nextOlder.deleted, false);
  assert.match(f.alerts.at(-1), /disabled/);
  assert.match(f.alerts.at(-1), /1 groups completed/);
});

test('reviewed plans are frozen and caller-owned arrays cannot change an awaited merge', async () => {
  const f = fixture(), older = f.item(1), newer = f.item(2);
  const result = f.argus.planGroups([[older, newer]]);
  assert.equal(Object.isFrozen(result.plans), true);
  assert.equal(Object.isFrozen(result.plans[0].ids), true);
  const mutable = JSON.parse(JSON.stringify(result.plans[0]));
  const getAsync = f.Zotero.Items.getAsync;
  f.Zotero.Items.getAsync = async ids => {
    mutable.ids.reverse();
    mutable.snapshots.reverse();
    return getAsync(ids);
  };
  await f.argus.mergeGroup(mutable);
  assert.equal(f.calls[0].survivor.id, newer.id);
  assert.equal(f.calls[0].losers[0].id, older.id);
});


test('current transaction API is preferred and preserves receiver binding', async () => {
  const f = fixture();
  const older = f.item(1), newer = f.item(2);
  let checks = 0;
  f.Zotero.DB.inTransaction = function () { assert.equal(this, f.Zotero.DB); checks++; return false; };
  f.Zotero.DB.transactionInProgress = () => { throw Error('legacy check must not override current API'); };
  await f.argus.mergeGroup(f.argus.planGroups([[older,newer]]).plans[0]);
  assert.equal(checks, 2);
  assert.equal(f.calls.length, 1);
});

test('both transaction APIs refuse busy state before mutation', async () => {
  for (const api of ['inTransaction', 'transactionInProgress']) {
    const f = fixture();
    const older = f.item(1), newer = f.item(2);
    f.Zotero.DB[api] = () => true;
    await assert.rejects(f.argus.mergeGroup(f.argus.planGroups([[older,newer]]).plans[0]), /Zotero is busy/);
    assert.equal(f.calls.length, 0);
    assert.equal(newer.dirty, false);
    assert.equal(older.deleted, false);
  }
});

test('unknown or malformed transaction APIs fail closed', async () => {
  for (const value of [undefined, false, () => undefined, () => 0]) {
    const f = fixture();
    const older = f.item(1), newer = f.item(2);
    f.Zotero.DB.transactionInProgress = value;
    await assert.rejects(f.argus.mergeGroup(f.argus.planGroups([[older,newer]]).plans[0]), /transaction.state|transaction state/);
    assert.equal(f.calls.length, 0);
    assert.equal(newer.dirty, false);
    assert.equal(older.deleted, false);
  }
});

test('dedicated DOI must agree with every Extra declaration, across line endings', async () => {
  const { argus, item, calls } = fixture();
  const first = item(1), other = item(2);
  other.fields.extra = 'DOI : https://doi.org/10.1234/EXAMPLE';
  assert.equal(argus.getItemDOI(other), first.fields.DOI);
  const plan = argus.planGroups([[first, other]]).plans[0];
  for (const extra of ['a\rDOI : 10.1234/other', 'DOI:\nReview', 'DOI: broken',
      'DOI: 10.1234/example\u2028DOI: 10.1234/different']) {
    other.fields.extra = extra;
    assert.equal(argus.getItemDOI(other), null);
    assert.deepEqual(Array.from(await argus.findDuplicateGroups(1)), []);
    assert.equal(argus.planGroups([[first, other]]).plans.length, 0);
    await assert.rejects(argus.mergeGroup(plan));
  }
  assert.equal(calls.length, 0);
});

test('manual stop during discovery stops loading further records', async () => {
  const f = fixture();
  for (let i = 1; i <= 501; i++) f.item(i);
  let loads = 0;
  f.Zotero.Items.loadDataTypes = async () => { loads++; f.argus.shutdown(); };
  await f.argus.runInteractive(f.window);
  assert.equal(loads, 1);
  assert.equal(f.calls.length, 0);
});

test('hosts without native undo require a separate backup confirmation', async () => {
  const f = fixture();
  f.item(1); f.item(2);
  delete f.Zotero.UndoHistory;
  const prompts = [];
  f.Services.prompt.confirm = (_, title, message) => { prompts.push(message); return prompts.length === 1; };
  await f.argus.runInteractive(f.window);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /no native merge Undo.*backup/);
  assert.equal(f.calls.length, 0);
});

test('conflicting or malformed PubMed identifiers block the entire DOI group', async () => {
  for (const extra of ['PMID: 456', 'PMID: 123\rPMID: 456', 'PMID: 0', 'PMID:', 'PMCID: PMC987']) {
    const f = fixture();
    const a = f.item(1), b = f.item(2), c = f.item(3);
    a.fields.PMID = '123';
    a.fields.extra = 'PMCID: PMC321';
    const plan = f.argus.planGroups([[a, b, c]]).plans[0];
    c.fields.extra = extra;
    const review = f.argus.planGroups(await f.argus.findDuplicateGroups(1));
    assert.equal(review.plans.length, 0);
    assert.equal(review.skipped.length, 1);
    assert.match(review.skipped[0].reason, /PMID|PMCID/);
    await assert.rejects(f.argus.mergeGroup(plan), /PMID|PMCID/);
    assert.equal(f.calls.length, 0);
  }
});

test('agreeing native and Extra PubMed identifiers permit incomplete siblings', () => {
  const f = fixture(), a = f.item(1), b = f.item(2), c = f.item(3);
  a.fields.PMID = '123';
  a.fields.PMCID = 'PMC321';
  b.fields.extra = 'pmid: 123\u2028PMCID: pmc321';
  assert.equal(f.argus.planGroups([[a, b, c]]).plans.length, 1);
  f.Zotero.ItemFields.getID = name => name === 'DOI' ? name : false;
  f.Zotero.ItemFields.isValidForType = id => { assert.ok(id); return true; };
  c.fields.extra = 'PMID: 456';
  assert.equal(f.argus.planGroups([[a, b, c]]).plans.length, 0);
});

test('discovery groups across batch boundaries without reloading cached objects', async () => {
  const f = fixture();
  for (let i = 1; i <= 1001; i++) {
    const row = f.item(i);
    row.fields.DOI = '10.1234/record' + (i === 1001 ? 1 : i);
    row.loadAllData = async () => assert.fail('discovery must not reload an item');
  }
  const sizes = [];
  f.Zotero.Items.loadDataTypes = async rows => sizes.push(rows.length);
  const groups = await f.argus.findDuplicateGroups(1);
  assert.deepEqual(sizes, [500, 500, 1]);
  assert.equal(groups.length, 1);
  assert.deepEqual(Array.from(groups[0], row => row.id), [1, 1001]);
});

test('pending edits invalidate the plan before any merge reload', async () => {
  const f = fixture(), a = f.item(1), b = f.item(2);
  const plan = f.argus.planGroups([[a,b]]).plans[0];
  a.dirty = true;
  b.loadAllData = async () => assert.fail('unexpected reload');
  await assert.rejects(f.argus.mergeGroup(plan), /unsaved/);
  assert.equal(f.calls.length, 0);
});

test('preview never sorts host-owned attachment or note arrays in place', () => {
  const f = fixture(), ids = [8, 3], notes = [7, 4];
  f.argus.planGroups([[f.item(1, {getAttachments: () => ids, getNotes: () => notes}), f.item(2)]]);
  assert.deepEqual(ids, [8, 3]);
  assert.deepEqual(notes, [7, 4]);
});

test('mixed cache hits cannot change the reviewed survivor', async () => {
  const f = fixture(), older = f.item(1), newer = f.item(2);
  const plan = f.argus.planGroups([[older, newer]]).plans[0];
  f.Zotero.Items.getAsync = async () => [older, newer];
  await f.argus.mergeGroup(plan);
  assert.equal(f.calls[0].survivor, newer);
});

test('dirty child, annotation or incoming relation is refused before any reload', async () => {
  for (const id of [3, 4, 5]) {
    const f = fixture(), older = f.item(1, {attachments: [3]}), newer = f.item(2);
    const rows = [
      f.item(3, {parentID: 1, isAttachment: () => true, isFileAttachment: () => true, getAnnotations: () => [4]}),
      f.item(4, {parentID: 3}),
      f.item(5, {relations: {'dc:relation': ['item:3']}}),
    ];
    const pending = rows.find(row => row.id === id);
    pending.dirty = true;
    pending.loadAllData = async () => { pending.dirty = false; };
    f.Zotero.Items.loadDataTypes = async items => assert.ok(!items.includes(pending));
    await assert.rejects(f.argus.mergeGroup(f.argus.planGroups([[older, newer]]).plans[0]), /unsaved/);
    assert.equal(pending.dirty, true);
    assert.equal(f.calls.length, 0);
  }
});

test('missing, foreign, reparented and newly added children stop a merge', async () => {
  for (const change of ['missing', 'foreign', 'moved', 'annotation']) {
    const f = fixture(), older = f.item(1, {attachments: [3]}), newer = f.item(2);
    const annotationIDs = [4];
    f.item(3, {parentID: 1, isAttachment: () => true, isFileAttachment: () => true, getAnnotations: () => annotationIDs});
    f.item(4, {parentID: change === 'moved' ? 99 : 3, libraryID: change === 'foreign' ? 2 : 1});
    if (change === 'missing') {
      const get = f.Zotero.Items.getAsync;
      f.Zotero.Items.getAsync = async ids => (await get(ids)).filter(row => row.id !== 3);
    }
    if (change === 'annotation') f.Zotero.Relations.getByObject = async () => { annotationIDs.push(7); return []; };
    await assert.rejects(f.argus.mergeGroup(f.argus.planGroups([[older, newer]]).plans[0]), /missing|changed/);
    assert.equal(f.calls.length, 0);
  }
});

test('a successful reload with staged changes still requires restarting', async () => {
  const f = fixture({failGroup: 1});
  const older = f.item(1, {async reload() { this.dirty = true; }}), newer = f.item(2);
  const plan = f.argus.planGroups([[older, newer]]).plans[0];
  await assert.rejects(f.argus.mergeGroup(plan), /Restart Zotero/);
  await assert.rejects(f.argus.mergeGroup(plan), /Restart Zotero/);
  assert.equal(f.calls.length, 1);
});

test('mixed review shows older titles on distinct rows and discloses skipped conflicts', async () => {
  const f = fixture({confirm: false});
  f.item(1, {fields: {DOI: '10.1234/example', title: 'Prior work\nKeep spoofed row'}});
  f.item(2);
  f.item(3, {fields: {DOI: '10.1234/other', PMID: '123'}});
  f.item(4, {fields: {DOI: '10.1234/other', PMID: '456'}});
  await f.argus.runInteractive(f.window);
  assert.match(f.calls.preview, /Trash ITEM0001: Prior work Keep spoofed row/);
  assert.match(f.calls.preview, /Needs review:\nITEM0003, ITEM0004: PMID/);
  assert.equal(f.calls.length, 0);
});
