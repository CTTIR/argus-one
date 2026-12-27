/* Argus One — argus.js
 *
 * Strategy:
 *   1. Build a map: normalized DOI -> array of items.
 *   2. For each group with >1 item, pick the "newest" item by dateAdded.
 *   3. Newest's fields are authoritative; fields it doesn't have are filled
 *      from older siblings (so we don't lose data, but conflicts go to newest).
 *   4. Union the set of collections across all siblings; ensure the surviving
 *      item ends up in every one of those collections.
 *   5. Re-parent children (attachments, notes) of older siblings to the survivor.
 *   6. Merge tags, relations, and "related" links.
 *   7. Move older siblings to trash.
 */

Zotero.ArgusOne = {
  id: null,
  version: null,
  rootURI: null,
  menuRegistrationID: null,
  stopped: false,
  lifecycle: 0,

  init({ id, version, rootURI }) {
    this.id = id;
    this.version = version;
    this.rootURI = rootURI;
    this.stopped = false;
    this.lifecycle++;
  },

  shutdown() {
    this.stopped = true;
    this.lifecycle++;
    this.unregisterMenu();
  },

  assertActive(lifecycle) {
    if (this.stopped || lifecycle !== this.lifecycle) {
      throw new Error("Argus One was disabled; no further merge groups will start");
    }
  },

  log(msg) {
    Zotero.debug("[Argus One] " + msg);
  },

  // ───────────────────────────────────────── UI (Zotero 8/9 MenuManager)

  registerMenu() {
    this.menuRegistrationID = Zotero.MenuManager.registerMenu({
      menuID: "argus-one-tools-menu",
      pluginID: this.id,
      target: "main/menubar/tools",
      menus: [
        {
          menuType: "menuitem",
          l10nID: "argus-one-menu-merge",
          onCommand: (event) => {
            const win = event?.target?.ownerGlobal || Zotero.getMainWindow();
            this.runInteractive(win).catch((e) => {
              this.log("ERROR " + e + "\n" + (e.stack || ""));
              win.alert("Argus One error:\n" + e);
            });
          },
        },
      ],
    });
  },

  unregisterMenu() {
    if (this.menuRegistrationID && Zotero.MenuManager?.unregisterMenu) {
      try { Zotero.MenuManager.unregisterMenu(this.menuRegistrationID); } catch (e) {}
    }
    this.menuRegistrationID = null;
  },

  // DOI wrappers are removed; punctuation within an identifier is preserved.
  normalizeDOI(doi) {
    if (typeof doi !== "string") return null;
    const value = doi.trim().toLowerCase()
      .replace(/^https?:\/\/(dx\.)?doi\.org\//, "")
      .replace(/^doi:\s*/, "").trim();
    return /^10\.\d{4,9}\/\S+$/.test(value) ? value : null;
  },

  getItemDOI(item) {
    const values = [];
    const fieldID = Zotero.ItemFields.getID("DOI");
    if (Zotero.ItemFields.isValidForType(fieldID, item.itemTypeID)) {
      const dedicated = item.getField("DOI");
      if (dedicated) values.push(this.normalizeDOI(dedicated));
    }
    // A native field never overrides contradictory or incomplete review data.
    for (const line of String(item.getField("extra") || "").split(/[\r\n\u2028\u2029]/)) {
      const match = /^\s*DOI\s*:\s*(.*)$/i.exec(line);
      if (match) values.push(this.normalizeDOI(match[1]));
    }
    if (values.some(value => value === null)) return null;
    const identifiers = new Set(values);
    return identifiers.size === 1 ? [...identifiers][0] : null;
  },

  snapshot(item) {
    return JSON.stringify({
      id: item.id, key: item.key, libraryID: item.libraryID, itemTypeID: item.itemTypeID,
      dateAdded: item.dateAdded, dateModified: item.dateModified, version: item.version,
      deleted: item.deleted,
      fields: item.getUsedFields(true).sort().map(name => [name, item.getField(name)]),
      creators: item.getCreators(), tags: item.getTags(), collections: item.getCollections().sort((a, b) => a - b),
      relations: Object.entries(item.getRelations()).sort(([a], [b]) => a.localeCompare(b)),
      attachments: [...item.getAttachments(true)].sort((a, b) => a - b),
      notes: [...item.getNotes(true)].sort((a, b) => a - b),
    });
  },

  // Check the whole DOI group. Dropping one conflicting record could still
  // leave a misleading pair of siblings eligible for an automatic merge.
  validatePubMedIDs(items) {
    for (const [field, valid] of [["PMID", /^[1-9]\d*$/], ["PMCID", /^PMC[1-9]\d*$/]]) {
      const fieldID = Zotero.ItemFields.getID(field);
      const marker = new RegExp("^\\s*" + field + "\\s*:\\s*(.*)$", "i");
      const values = new Set();
      for (const item of items) {
        if (fieldID && Zotero.ItemFields.isValidForType(fieldID, item.itemTypeID)) {
          const value = item.getField(field);
          if (value) values.add(String(value).trim().toUpperCase());
        }
        for (const line of String(item.getField("extra") || "").split(/[\r\n\u2028\u2029]/)) {
          const match = marker.exec(line);
          if (match) values.add(match[1].trim().toUpperCase());
        }
      }
      if (values.size > 1 || [...values].some(value => !valid.test(value))) {
        throw new Error(field + " values are invalid or disagree within this DOI group");
      }
    }
  },

  validateGroup(items) {
    if (!Array.isArray(items) || items.length < 2) throw new Error("A merge needs at least two items");
    const ids = new Set(items.map(item => item.id));
    const doi = this.getItemDOI(items[0]);
    const typeID = items[0].itemTypeID;
    if (ids.size !== items.length || !doi) throw new Error("Invalid duplicate group");
    for (const item of items) {
      if (item.libraryID !== Zotero.Libraries.userLibraryID || !item.isRegularItem()
          || !item.isTopLevelItem() || item.deleted || !item.isEditable()
          || item.itemTypeID !== typeID || this.getItemDOI(item) !== doi) {
        throw new Error("Group has changed or contains incompatible items; rescan before merging");
      }
      if (item.hasChanged()) throw new Error("An item has unsaved edits; save them and rescan");
      if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(item.dateAdded)) {
        throw new Error("An item has an unsupported dateAdded value; review it before merging");
      }
      const timestamp = Date.parse(item.dateAdded.replace(" ", "T") + "Z");
      if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 19).replace("T", " ") !== item.dateAdded) {
        throw new Error("An item has an invalid dateAdded value; review it before merging");
      }
    }
    this.validatePubMedIDs(items);
    return doi;
  },

  async findDuplicateGroups(libraryID) {
    const lifecycle = this.lifecycle;
    this.assertActive(lifecycle);
    if (libraryID !== Zotero.Libraries.userLibraryID) throw new Error("Only the personal library is supported");
    const library = Zotero.Libraries.get(libraryID);
    if (!library?.editable) throw new Error("The personal library is not editable");
    await library.waitForDataLoad("item");
    const search = new Zotero.Search();
    search.libraryID = libraryID;
    search.addCondition("itemType", "isNot", "attachment");
    search.addCondition("itemType", "isNot", "note");
    search.addCondition("deleted", "false");
    const ids = await search.search();
    const byDOI = new Map();
    // Load only missing data, in Zotero's own dependency order. A full reload
    // per item repeats database reads and can disturb the user's pending edits.
    const batchSize = 500;
    for (let start = 0; start < ids.length; start += batchSize) {
      this.assertActive(lifecycle);
      const batch = await Zotero.Items.getAsync(ids.slice(start, start + batchSize));
      const items = batch.filter(item => item?.isRegularItem() && item.isTopLevelItem()
        && !item.deleted && item.libraryID === libraryID);
      this.assertActive(lifecycle);
      await Zotero.Items.loadDataTypes(items);
      this.assertActive(lifecycle);
      for (const item of items) {
        const doi = this.getItemDOI(item);
        if (!doi) continue;
        if (!byDOI.has(doi)) byDOI.set(doi, []);
        byDOI.get(doi).push(item);
      }
    }
    return [...byDOI.values()].filter(items => items.length > 1);
  },

  planGroups(groups) {
    const plans = [], skipped = [];
    for (const items of groups) {
      try {
        const doi = this.validateGroup(items);
        const ordered = [...items].sort((a, b) => b.dateAdded.localeCompare(a.dateAdded) || b.id - a.id);
        plans.push(this.freezePlan({ doi, ids: ordered.map(item => item.id),
          snapshots: ordered.map(item => this.snapshot(item)),
          survivorKey: ordered[0].key, title: ordered[0].getField("title"),
          loserKeys: ordered.slice(1).map(item => item.key),
          loserTitles: ordered.slice(1).map(item => item.getField("title")) }));
      } catch (error) {
        skipped.push({ keys: items.map(item => item.key), reason: error.message });
      }
    }
    return { plans: Object.freeze(plans), skipped };
  },

  freezePlan(plan) {
    return Object.freeze({ ...plan, ids: Object.freeze([...plan.ids]),
      snapshots: Object.freeze([...plan.snapshots]), loserKeys: Object.freeze([...plan.loserKeys]),
      loserTitles: Object.freeze([...plan.loserTitles]) });
  },

  nativeMerge() {
    if (typeof ChromeUtils !== "undefined" && ChromeUtils.importESModule) {
      try {
        const module = ChromeUtils.importESModule("chrome://zotero/content/mergeItems.mjs");
        if (typeof module.mergeItems === "function") return module.mergeItems;
      } catch (error) {
        this.log("Native merge module unavailable; checking supported compatibility API");
      }
    }
    if (typeof Zotero.Items.merge === "function") return Zotero.Items.merge.bind(Zotero.Items);
    throw new Error("This Zotero version does not provide a supported native merge operation");
  },

  async resolveItems(ids, label) {
    // getAsync returns cache hits first and silently omits missing IDs.
    const rows = await Zotero.Items.getAsync(ids);
    const byID = new Map(rows.filter(Boolean).map(row => [row.id, row]));
    if (rows.length !== ids.length || new Set(ids).size !== ids.length || ids.some(id => !byID.has(id))) {
      throw new Error("A " + label + " item is missing or ambiguous; rescan");
    }
    return ids.map(id => byID.get(id));
  },

  async loadForMerge(items, label) {
    const check = () => {
      if (items.some(item => item.hasChanged())) {
        throw new Error("A " + label + " item has unsaved edits; save them and rescan");
      }
    };
    check();
    // loadAllData() overwrites even loaded fields, including pending notes.
    await Zotero.Items.loadDataTypes(items);
    check();
  },

  async recoveryScope(items) {
    // A DB rollback does not reset already-saved Zotero objects or its relation
    // index. Record the native merge's existing object scope before it writes.
    const records = new Map(items.map(item => [item.id, item]));
    const relationTargets = [...items];
    const parents = new Map();
    const annotations = new Map();
    const loadChildren = async (parent, ids) => {
      if (!ids.length) return [];
      const children = await this.resolveItems(ids, "child");
      for (const child of children) {
        if (child.libraryID !== parent.libraryID || records.has(child.id)) {
          throw new Error("A child changed library or occurs more than once; rescan");
        }
        records.set(child.id, child);
        parents.set(child, parent);
      }
      await this.loadForMerge(children, "child or related");
      return children;
    };
    for (const item of items) {
      const children = await loadChildren(item, [...item.getAttachments(true), ...item.getNotes(true)]);
      for (const child of children) {
        if (child.isFileAttachment()) {
          const ids = [...child.getAnnotations(true, true)];
          annotations.set(child, ids);
          await loadChildren(child, ids);
        }
        if (child.isAttachment()) relationTargets.push(child);
      }
    }
    const related = new Map();
    for (const target of relationTargets) {
      for (const { subject } of await Zotero.Relations.getByObject("item", Zotero.URI.getItemURI(target))) {
        if (subject.libraryID === target.libraryID && !records.has(subject.id)) related.set(subject.id, subject);
      }
    }
    if (related.size) await this.loadForMerge([...related.values()], "child or related");
    for (const [id, subject] of related) records.set(id, subject);
    for (const [child, parent] of parents) {
      if (child.libraryID !== parent.libraryID || child.parentID !== parent.id) {
        throw new Error("A child changed parent or library; rescan");
      }
    }
    for (const [attachment, ids] of annotations) {
      const current = attachment.getAnnotations(true, true);
      if (ids.length !== current.length || ids.some((id, i) => id !== current[i])) {
        throw new Error("Annotations changed during review; rescan");
      }
    }
    return [...records.values()].map(item => ({ item, relations: item.getRelations() }));
  },

  async recoverObjects(scope) {
    for (const { item, relations } of scope) {
      try {
        // Remove both original and possibly saved tuples before rebuilding this
        // subject's relation index from the rolled-back database.
        for (const data of [relations, item.getRelations()]) {
          for (const [predicate, targets] of Object.entries(data)) {
            for (const target of targets) Zotero.Relations.unregister("item", item.id, predicate, target);
          }
        }
        await item.reload(null, true);
        for (const [predicate, targets] of Object.entries(item.getRelations())) {
          for (const target of targets) Zotero.Relations.register("item", item.id, predicate, target);
        }
        // reload() can leave unsaved state, e.g. Zotero's staged deletion flag.
        if (item.hasChanged()) throw new Error("Pending changes remain after reload");
      } catch (error) {
        this.log("Object recovery failed: " + error);
        this.needsRestart = true;
      }
    }
  },

  transactionActive() {
    const check = typeof Zotero.DB.inTransaction === "function"
      ? Zotero.DB.inTransaction : Zotero.DB.transactionInProgress;
    if (typeof check !== "function") {
      throw new Error("This Zotero version does not expose a supported transaction-state check; no merge was started");
    }
    const active = check.call(Zotero.DB);
    if (typeof active !== "boolean") {
      throw new Error("Zotero returned an invalid transaction state; no merge was started");
    }
    return active;
  },

  async mergeGroup(plan) {
    const lifecycle = this.lifecycle;
    this.assertActive(lifecycle);
    // Keep the reviewed identity and ordering stable while item loads await.
    plan = this.freezePlan(plan);
    if (this.needsRestart) throw new Error("Restart Zotero to reload library state before another merge");
    const items = await this.resolveItems(plan.ids, "reviewed");
    await this.loadForMerge(items, "reviewed");
    this.assertActive(lifecycle);
    const merge = this.nativeMerge();
    // The native operation starts its own transaction. Never nest it: the
    // installed Zotero API waits for an existing transaction instead of nesting.
    if (this.transactionActive()) throw new Error("Zotero is busy; wait and rescan before merging");
    this.validateGroup(items);
    if (items.some((item, i) => this.snapshot(item) !== plan.snapshots[i])) {
      throw new Error("Items changed after preview; rescan before merging");
    }
    const scope = await this.recoveryScope(items);
    if (this.transactionActive()) throw new Error("Zotero is busy; wait and rescan before merging");
    this.validateGroup(items);
    if (items.some((item, i) => this.snapshot(item) !== plan.snapshots[i])) {
      throw new Error("Items changed after preview; rescan before merging");
    }
    if (scope.some(({ item }) => item.hasChanged())) {
      throw new Error("A child or related item has unsaved edits; save them and rescan");
    }
    this.assertActive(lifecycle);
    const [survivor, ...losers] = items;
    try {
      // Keep newest field values; fill only supported empty fields. These edits
      // remain in memory until the native operation saves them in its transaction.
      for (const loser of losers) {
        for (const name of loser.getUsedFields(true)) {
          const id = Zotero.ItemFields.getID(name);
          if (!id || !Zotero.ItemFields.isValidForType(id, survivor.itemTypeID)) continue;
          const value = loser.getField(name);
          const current = survivor.getField(name);
          const blank = value => value === false || value == null || String(value).trim() === "";
          if (blank(current) && !blank(value)) {
            survivor.setField(name, value);
          }
        }
        if (!survivor.getCreators().length && loser.getCreators().length) survivor.setCreators(loser.getCreators());
      }
      // Zotero handles replacement identity, incoming relations, collection/tag
      // union, child/annotation remapping, trash, and undo tracking.
      await merge(survivor, losers);
      return { survivorID: survivor.id, trashed: losers.length };
    } catch (error) {
      // Clear unsaved field filling and failed native-operation object changes.
      // The native transaction rolls back this group; earlier groups may be done.
      await this.recoverObjects(scope);
      if (this.needsRestart) throw new Error(`${error.message}. Restart Zotero before using the library; object recovery was incomplete`);
      throw error;
    }
  },

  hasNativeUndo() {
    return typeof Zotero.UndoHistory?.canUndo === "function" && typeof Zotero.UndoHistory?.undo === "function";
  },

  async runInteractive(window) {
    if (this.needsRestart) { window.alert("Restart Zotero to reload library state before another merge."); return; }
    if (this.running) { window.alert("Argus One is already running."); return; }
    this.running = true;
    const lifecycle = this.lifecycle;
    let completed = 0, trashed = 0;
    try {
      this.assertActive(lifecycle);
      const { plans, skipped } = this.planGroups(await this.findDuplicateGroups(Zotero.Libraries.userLibraryID));
      this.assertActive(lifecycle);
      const review = skipped.length ? "\n\nNeeds review:\n" +
        skipped.map(row => row.keys.join(", ") + ": " + row.reason).join("\n") : "";
      if (!plans.length) {
        window.alert("Argus One: no eligible DOI duplicate groups." + review);
        return;
      }
      // A pasted multiline title must not be mistaken for another review row.
      const title = value => String(value || "").replace(/[\s\u0000-\u001f\u202a-\u202e\u2066-\u2069]+/g, " ").trim() || "(untitled)";
      const preview = plans.map(plan => [
        plan.doi, "Keep " + plan.survivorKey + ": " + title(plan.title),
        ...plan.loserKeys.map((key, i) => "Trash " + key + ": " + title(plan.loserTitles[i])),
      ].join("\n")).join("\n\n") + review;
      const ok = Services.prompt.confirm(window, "Argus One — review DOI merge plan",
        preview + `\n\n${plans.length} groups eligible; ${skipped.length} groups skipped for review.\n\n` +
        "Newest record values win; empty fields are filled. Zotero performs each group as its own native merge, " +
        "which may consolidate files with different bytes. Citation links and the earliest dateAdded are retained.\n\n" +
        "If a group fails, earlier successful groups remain merged. Keep a full library backup. Proceed?");
      if (!ok) return;
      this.assertActive(lifecycle);
      if (!this.hasNativeUndo() && !Services.prompt.confirm(window, "Argus One — no native Undo",
          "This Zotero version has no native merge Undo. Restoring from Trash cannot reverse a merge. "
          + "Do you have a complete backup and want to proceed?")) return;
      for (const plan of plans) {
        this.assertActive(lifecycle);
        const result = await this.mergeGroup(plan);
        completed++;
        trashed += result.trashed;
      }
      window.alert(`Argus One: merged ${completed} groups; ${trashed} older records moved to trash. ` +
        `${skipped.length} groups were skipped. Review the results before emptying trash.`);
    } catch (error) {
      this.log("Merge stopped: " + error);
      window.alert(`Argus One stopped: ${error.message}\n${completed} groups completed; ${trashed} older records moved to trash. ` +
        "Completed groups remain merged. Rescan and review before continuing.");
    } finally {
      this.running = false;
    }
  },
};
