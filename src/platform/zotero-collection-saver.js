function cleanText(value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function surnameFromAuthor(author) {
    if (!author) return '';
    const str = typeof author === 'string'
        ? author
        : (author.lastName || author.name || '');
    const trimmed = cleanText(str);
    if (!trimmed) return '';
    if (trimmed.includes(',')) return trimmed.split(',')[0].trim();
    const parts = trimmed.split(/\s+/u);
    return parts[parts.length - 1] || trimmed;
}

/**
 * Formats a concise human-readable sub-collection name from active graph seeds.
 */
export function suggestSubcollectionName({ seeds = [], fallback = 'Citation Graph' } = {}) {
    const list = (Array.isArray(seeds) ? seeds : []).filter(Boolean);
    if (!list.length) return cleanText(fallback) || 'Citation Graph';
    const labels = list.slice(0, 3).map(seed => {
        const surname = surnameFromAuthor(seed.authors?.[0]);
        const year = seed.year ? `(${seed.year})` : '';
        if (surname && year) return `${surname} ${year}`;
        if (surname) return surname;
        const shortTitle = cleanText(seed.title).split(/\s+/u).slice(0, 3).join(' ');
        return shortTitle || 'Paper';
    });
    const suffix = list.length > 3 ? ` +${list.length - 3}` : '';
    const joined = `${labels.join(' + ')}${suffix}`;
    return list.length === 1 ? `${joined} — Citation Graph` : joined;
}

/**
 * Returns a flattened, indented list of collections in the target Zotero library.
 */
export function listZoteroCollections(zotero, libraryID = null) {
    const raw = typeof zotero?.Collections?.getByLibrary === 'function'
        ? (zotero.Collections.getByLibrary(libraryID) || [])
        : [];
    const byID = new Map();
    const childrenMap = new Map();
    for (const col of raw) {
        if (!col || col.deleted) continue;
        const id = col.id ?? col.key;
        if (id === undefined || id === null) continue;
        const entry = {
            id,
            key: String(col.key || id),
            name: cleanText(col.name) || 'Untitled',
            parentID: col.parentID ?? col.parentKey ?? null,
            libraryID: col.libraryID ?? libraryID,
        };
        byID.set(String(id), entry);
        const parentKey = entry.parentID ? String(entry.parentID) : '__root__';
        if (!childrenMap.has(parentKey)) childrenMap.set(parentKey, []);
        childrenMap.get(parentKey).push(entry);
    }
    const result = [{
        id: null,
        key: '',
        name: 'Library Root',
        parentID: null,
        depth: 0,
        pathLabel: 'Library Root',
        libraryID,
    }];
    const visited = new Set();
    const walk = (parentKey, depth, prefix) => {
        const kids = (childrenMap.get(parentKey) || [])
            .slice()
            .sort((a, b) => a.name.localeCompare(b.name));
        for (const child of kids) {
            const k = String(child.id);
            if (visited.has(k)) continue;
            visited.add(k);
            const pathLabel = prefix ? `${prefix} / ${child.name}` : child.name;
            result.push({
                ...child,
                depth,
                pathLabel,
            });
            walk(k, depth + 1, pathLabel);
        }
    };
    walk('__root__', 1, '');
    return result;
}

async function resolveOrCreateSubcollection({
    zotero,
    libraryID,
    parentCollectionID = null,
    name,
}) {
    const targetName = cleanText(name) || 'Citation Graph';
    const existing = typeof zotero?.Collections?.getByLibrary === 'function'
        ? (zotero.Collections.getByLibrary(libraryID) || [])
        : [];
    const normTarget = targetName.toLowerCase();
    const found = existing.find(col => {
        if (!col || col.deleted) return false;
        const colParent = col.parentID ?? col.parentKey ?? null;
        const sameParent = (parentCollectionID == null && colParent == null)
            || String(colParent) === String(parentCollectionID);
        return sameParent && cleanText(col.name).toLowerCase() === normTarget;
    });
    if (found) {
        return { collection: found, created: false };
    }
    if (typeof zotero?.Collection !== 'function') {
        throw new Error('Zotero Collection constructor is unavailable');
    }
    const col = new zotero.Collection({
        name: targetName,
        libraryID,
        ...(parentCollectionID ? { parentID: parentCollectionID } : {}),
    });
    if (typeof col.saveTx === 'function') {
        await col.saveTx();
    }
    return { collection: col, created: true };
}

async function itemHasPDF(item) {
    if (!item) return false;
    try {
        const attIDs = typeof item.getAttachments === 'function' ? item.getAttachments() : [];
        if (!Array.isArray(attIDs) || !attIDs.length) return false;
        return attIDs.length > 0;
    }
    catch {
        return false;
    }
}

/**
 * Saves selected graph nodes into a Zotero sub-collection under an optional
 * parent collection, deduplicating existing items and optionally importing
 * missing external references plus running native Find Full Text.
 */
export async function saveGraphNodesToSubcollection({
    zotero,
    libraryID,
    parentCollectionID = null,
    subcollectionName = '',
    nodes = [],
    seeds = [],
    includeSeeds = true,
    linkRelated = true,
    importMissing = false,
    runFindFullText = false,
    importPaper = null,
    findFullTextFn = null,
    onProgress = null,
} = {}) {
    if (!zotero) throw new Error('Zotero runtime is unavailable');
    const finalName = cleanText(subcollectionName) || suggestSubcollectionName({ seeds });
    const { collection, created } = await resolveOrCreateSubcollection({
        zotero,
        libraryID,
        parentCollectionID,
        name: finalName,
    });
    const collectionID = collection.id ?? collection.key;
    const primarySeed = (Array.isArray(seeds) ? seeds : []).find(s => !s?.external && s?.itemID) || null;

    const seenNodeIDs = new Set();
    const queue = [];
    for (const node of [...(includeSeeds ? seeds : []), ...(Array.isArray(nodes) ? nodes : [])]) {
        if (!node?.id || seenNodeIDs.has(node.id)) continue;
        if (!includeSeeds && node.isSeed) continue;
        seenNodeIDs.add(node.id);
        queue.push(node);
    }

    let addedExisting = 0;
    let importedNew = 0;
    let skipped = 0;
    let fullTextTriggered = 0;

    for (let idx = 0; idx < queue.length; idx++) {
        const node = queue[idx];
        onProgress?.({ completed: idx, total: queue.length, node });
        if (!node.external && node.itemID) {
            try {
                const item = await zotero.Items?.getAsync?.(node.itemID)
                    || zotero.Items?.get?.(node.itemID);
                if (item && typeof item.addToCollection === 'function') {
                    const cols = item.getCollections?.() || [];
                    if (!cols.some(id => String(id) === String(collectionID))) {
                        item.addToCollection(collectionID);
                        await item.saveTx?.();
                    }
                    addedExisting++;
                }
                else {
                    skipped++;
                }
            }
            catch {
                skipped++;
            }
            continue;
        }

        if (!importMissing || typeof importPaper !== 'function') {
            skipped++;
            continue;
        }

        try {
            const res = await importPaper(node, {
                libraryID,
                sourceItemID: primarySeed?.itemID ?? null,
                focusNode: primarySeed,
                relationKind: node.relation === 'cited-by' ? 'cited-by' : 'reference',
                linkRelated: Boolean(linkRelated),
                addToSubcollection: false,
            });
            const importedItemID = res?.importedItemID ?? res?.itemID ?? null;
            if (!importedItemID) {
                skipped++;
                continue;
            }
            const item = await zotero.Items?.getAsync?.(importedItemID)
                || zotero.Items?.get?.(importedItemID);
            if (item && typeof item.addToCollection === 'function') {
                const cols = item.getCollections?.() || [];
                if (!cols.some(id => String(id) === String(collectionID))) {
                    item.addToCollection(collectionID);
                    await item.saveTx?.();
                }
            }
            if (res?.alreadyExisted) addedExisting++;
            else importedNew++;

            if (runFindFullText && typeof findFullTextFn === 'function') {
                const alreadyAttached = await itemHasPDF(item);
                if (!alreadyAttached) {
                    try {
                        await findFullTextFn({ itemID: importedItemID });
                        fullTextTriggered++;
                    }
                    catch {
                        // Non-fatal: full text resolution continues for other items
                    }
                }
            }
        }
        catch {
            skipped++;
        }
    }

    onProgress?.({ completed: queue.length, total: queue.length, node: null });
    return {
        collectionID,
        collectionName: finalName,
        created,
        parentCollectionID,
        addedExisting,
        importedNew,
        skipped,
        fullTextTriggered,
        totalSaved: addedExisting + importedNew,
    };
}
