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
    // Cocoa owns the macOS menubar. XUL openPopup() stays closed there, so
    // exercise Zotero's own popup handler and menu manager via their events.
    const menuEvent = name => tools.dispatchEvent(new doc.defaultView.Event(name, {
      bubbles: true, cancelable: name === "popupshowing"
    }));
    if (Zotero.isMac) menuEvent("popupshowing");
    else tools.openPopup(doc.documentElement, "after_start", 10, 10, false, false);
    try {
      for (let i = 0; i < 100 && !command()?.label; i++) await Zotero.Promise.delay(50);
      ok(A.menuRegistrationID && command()?.label.includes("Argus One") && !command().hidden
        && !command().disabled && tools.querySelectorAll('[data-l10n-id="argus-one-menu-merge"]').length === 1,
        "Tools menu has one enabled, localized Argus One command");
    } finally {
      if (Zotero.isMac) {
        menuEvent("popuphiding");
        menuEvent("popuphidden");
      } else tools.hidePopup();
    }
    const conflict = await item("Synthetic conflicting record", doi);
    conflict.setField("extra", "DOI: 10.1234/other");
    await conflict.saveTx();
    const editing = await item("Synthetic uncommitted changes", doi + "pending");
    editing.setField("title", "Pending edit");
    const found = await A.findDuplicateGroups(old.libraryID);
    ok(editing.hasChanged() && editing.getField("title") === "Pending edit",
      "duplicate discovery leaves unsaved edits intact");
    await editing.saveTx();
    const matches = found.filter(group => group.some(row => row.id === old.id));
    ok(matches.length === 1 && matches[0].length === 2 && matches[0].includes(recent),
      "native search excludes conflicting DOI declarations");
    const pair = [await item("First PMID", doi + "p"), await item("Second PMID", doi + "p")];
    for (const [index, row] of pair.entries()) {
      row.setField("extra", "PMID: " + (1234 + index));
      await row.saveTx();
      await row.loadAllData();
    }
    const blocked = A.planGroups([pair]);
    ok(!blocked.plans.length && blocked.skipped[0]?.reason.includes("PMID")
      && pair.every(row => !row.deleted), "conflicting PubMed IDs prevent a native merge");
    const related = await item("Synthetic incoming relation");
    related.addRelatedItem(old);
    await related.saveTx();
    const plans = A.planGroups(matches);
    ok(plans.plans.length===1 && plans.skipped.length===0, 'native items create one review plan');
    ok(!old.deleted && note.parentID===old.id, 'preview does not mutate');
    const expectPending = async (row, field, label) => {
      let error;
      try { await A.mergeGroup(plans.plans[0]); } catch (e) { error = e; }
      ok(error?.message.includes("unsaved edits") && row.hasChanged() && field().includes("Pending")
        && !old.deleted && note.parentID === old.id && !recent.getField("volume"), label);
      await row.saveTx();
    };
    note.setNote("<p>Pending child edit</p>");
    await expectPending(note, () => note.getNote(), "merge preflight preserves unsaved child note text");
    related.setField("title", "Pending related edit");
    await expectPending(related, () => related.getField("title"), "merge preflight preserves unsaved incoming relation edits");
    const result=await A.mergeGroup(plans.plans[0]);
    ok(result.survivorID===recent.id && result.trashed===1, 'newest native survivor chosen');
    ok(old.deleted && recent.getField('volume')==='7' && recent.getField('title')==='Synthetic reviewed reference', 'native merge trashes older and fills only missing fields');
    ok(note.parentID === recent.id && note.getNote().includes("Pending child edit"),
      "native merge reparents the saved child note with its edited content");
    ok(related.relatedItems.includes(recent.key) && !related.relatedItems.includes(old.key)
      && related.getField("title") === "Pending related edit", "native merge redirects incoming links and retains saved edits");
    ok(recent.getRelationsByPredicate(Zotero.Relations.replacedItemPredicate).includes(Zotero.URI.getItemURI(old)),
      "native merge records the replaced citation identity");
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
    ok(related.relatedItems.includes(old.key) && !related.relatedItems.includes(recent.key), "undo restores incoming links");
    ok(!old.deleted && note.parentID===old.id && !recent.getField('volume'), 'undo restores deletion child and filled field');
}
function isReady(Zotero) { return Boolean(Zotero.ArgusOne); }
function isStopped(Zotero) { return !Zotero.ArgusOne; }
function checkShutdown(Zotero, checks) { if (!isStopped(Zotero)) throw new Error("Addon namespace survived shutdown"); checks.push("actual addon shutdown removes namespace"); }
