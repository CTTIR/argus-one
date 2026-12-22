async function runFixture(Zotero, IOUtils, root, checks) {
  const ok = (condition, label) => { if (!condition) throw new Error(label); checks.push(label); };
  const item = async (title, doi) => {
    const value = new Zotero.Item('journalArticle');
    value.libraryID = Zotero.Libraries.userLibraryID;
    value.setField('title', title);
    if (doi) value.setField('DOI', doi);
    await value.saveTx();
    return value;
  };
  const stamp = Date.now();
    const A = Zotero.ArgusOne;
    const doi = '10.1234/merge'+stamp;
    const old = await item('Synthetic old reference',doi);
    old.setField('dateAdded','2020-01-01 00:00:00'); old.setField('volume','7');old.addTag('old-tag');await old.saveTx();
    const recent = await item('Synthetic reviewed reference',doi);
    recent.setField('dateAdded','2021-01-01 00:00:00');recent.addTag('new-tag');await recent.saveTx();
    const note = new Zotero.Item('note');note.libraryID=old.libraryID;note.parentID=old.id;note.setNote('<p>Synthetic child note</p>');await note.saveTx();
    await old.loadAllData();await recent.loadAllData();
    const doc = Zotero.getMainWindow().document;
    const tools = doc.getElementById("menu_ToolsPopup");
    const command = () => tools.querySelector('[data-l10n-id="argus-one-menu-merge"]');
    tools.openPopup(doc.documentElement, "after_start", 10, 10, false, false);
    try {
      for (let i = 0; i < 100 && !command()?.label; i++) await Zotero.Promise.delay(50);
      ok(A.menuRegistrationID && command()?.label.includes("Argus One") && !command().hidden,
        "visible Tools menu command has a localized label");
    } finally {
      tools.hidePopup();
    }
    const conflict = await item("Synthetic conflicting record", doi);
    conflict.setField("extra", "DOI: 10.1234/other");
    await conflict.saveTx();
    const found = await A.findDuplicateGroups(old.libraryID);
    const matches = found.filter(group => group.some(row => row.id === old.id));
    ok(matches.length === 1 && matches[0].length === 2 && matches[0].includes(recent),
      "native search excludes conflicting DOI declarations");
    const plans = A.planGroups(matches);
    ok(plans.plans.length===1 && plans.skipped.length===0, 'native items create one review plan');
    ok(!old.deleted && note.parentID===old.id, 'preview does not mutate');
    const result=await A.mergeGroup(plans.plans[0]);
    ok(result.survivorID===recent.id && result.trashed===1, 'newest native survivor chosen');
    ok(old.deleted && recent.getField('volume')==='7' && recent.getField('title')==='Synthetic reviewed reference', 'native merge trashes older and fills only missing fields');
    ok(note.parentID===recent.id, 'native merge reparents child note');
    ok(recent.getTags().some(x=>x.tag==='old-tag') && recent.getTags().some(x=>x.tag==='new-tag'), 'native merge unions tags');
    ok(!conflict.deleted && conflict.getField("extra") === "DOI: 10.1234/other", "conflicting record untouched");
    if (parseInt(Zotero.version, 10) === 9 && !Zotero.UndoHistory) {
      ok(!A.hasNativeUndo(), "Zotero 9 requires the explicit no-Undo warning");
      await recent.reload(null, true);
      await old.reload(null, true);
      ok(old.deleted && recent.getField("volume") === "7", "Zotero 9 native merge persisted");
      return;
    }
    ok(Zotero.UndoHistory.canUndo(), 'native merge registers undo');
    ok(await Zotero.UndoHistory.undo(), 'native undo executes');
    ok(!old.deleted && note.parentID===old.id && !recent.getField('volume'), 'undo restores deletion child and filled field');
}
function isReady(Zotero) { return Boolean(Zotero.ArgusOne); }
function isStopped(Zotero) { return !Zotero.ArgusOne; }
function checkShutdown(Zotero, checks) { if (!isStopped(Zotero)) throw new Error("Addon namespace survived shutdown"); checks.push("actual addon shutdown removes namespace"); }
