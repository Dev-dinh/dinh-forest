import {
    extractCitationIdentifiers,
    normalizeArxivID,
    normalizeDOI,
    normalizeISBN,
    normalizeOpenAlexID,
} from '../citations/citation-identifiers.js';
import { createRuntimeAbortController } from './abort-controller.js';

const MAX_ITEMS = 50_000;
const MAX_ATTACHMENTS = 1_000;
const MAX_TITLE_LENGTH = 512;
const MAX_KEY_LENGTH = 128;
const MAX_FIELD_LENGTH = 4_096;
const MAX_EXTRA_LENGTH = 16 * 1_024;
const MAX_PDF_URL_LENGTH = 2_048;
const MAX_CANDIDATES = 20;
const MAX_METADATA_AUTHORS = 8;

export function createZoteroReferenceLibrary(zotero, options = {}) {
    return new ZoteroReferenceLibrary(zotero, options);
}

export class ZoteroReferenceLibrary {
    constructor(zotero, {
        loadItems = null,
        searchFactory = null,
        translateFactory = null,
        importPDF = null,
        createAbortController = null,
    } = {}) {
        if (!zotero || !['object', 'function'].includes(typeof zotero)) {
            throw new TypeError('A Zotero runtime is required');
        }
        this.zotero = zotero;
        this.loadItems = loadItems;
        this.searchFactory = searchFactory;
        this.translateFactory = translateFactory;
        this.importPDF = importPDF;
        this.createAbortController = createAbortController
            || (() => createRuntimeAbortController({ zotero: this.zotero }));
        this.index = null;
        this.refreshEntry = null;
        this.invalidated = true;
        // Zotero may save a PDF child while an index build is already running.
        this.invalidationRevision = 0;
        this.disposed = false;
    }

    async listLibraries({ sourceItemID = null, signal } = {}) {
        this.#assertActive();
        throwIfAborted(signal);
        await waitForZoteroInitialization(this.zotero, signal);
        throwIfAborted(signal);
        const libraries = discoverLibraries(this.zotero);
        if (sourceItemID === null || sourceItemID === undefined) {
            return libraries;
        }
        const sourceLibrary = await this.#discoverSourceLibrary(
            sourceItemID,
            signal
        );
        if (!sourceLibrary || libraries.some(library => (
            String(library.libraryID) === String(sourceLibrary.libraryID)
        ))) {
            return libraries;
        }
        return dedupeLibraries([...libraries, sourceLibrary]);
    }

    async getDefaultLibraryID(sourceItemID, { signal } = {}) {
        const libraries = await this.listLibraries({ sourceItemID, signal });
        const personal = libraries.find(library => library.type === 'user');
        const source = await this.#getItem(sourceItemID, signal);
        throwIfAborted(signal);
        const sourceLibraryID = source?.libraryID;
        const sourceLibrary = libraries.find(library => (
            String(library.libraryID) === String(sourceLibraryID)
        ));
        if (sourceLibrary?.editable) return sourceLibrary.libraryID;
        return personal?.libraryID ?? libraries[0]?.libraryID ?? null;
    }

    invalidate() {
        if (this.disposed) return;
        this.invalidated = true;
        this.invalidationRevision++;
    }

    async refreshIndex({ signal } = {}) {
        this.#assertActive();
        while (true) {
            throwIfAborted(signal);
            let entry = this.refreshEntry;
            if (!entry) {
                const controller = this.createAbortController();
                const revision = this.invalidationRevision;
                entry = {
                    controller,
                    promise: null,
                    waiters: 0,
                    settled: false,
                };
                entry.promise = this.#buildIndex(
                    controller.signal,
                    revision
                ).finally(() => {
                    entry.settled = true;
                    if (this.refreshEntry === entry) this.refreshEntry = null;
                });
                this.refreshEntry = entry;
            }
            entry.waiters++;
            try {
                const index = await awaitWithAbort(entry.promise, signal);
                if (!this.invalidated) return index;
            }
            finally {
                entry.waiters--;
                if (!entry.waiters && !entry.settled) {
                    entry.controller.abort?.();
                }
            }
        }
    }

    async find(reference, {
        targetLibraryID = null,
        signal,
        promoteHighConfidenceTitleMatches = false,
    } = {}) {
        this.#assertActive();
        await this.#ensureIndex(signal);
        throwIfAborted(signal);
        const identifiers = normalizeReferenceIdentifiers(reference);
        let matches = uniqueMatches(
            identifierMatches(this.index, identifiers)
        );
        if (!matches.length && promoteHighConfidenceTitleMatches) {
            matches = uniqueMatches(
                highConfidenceTitleMatches(this.index, reference)
            );
        }
        const selectedMatches = targetLibraryID === null
            || targetLibraryID === undefined
            ? matches
            : matches.filter(match => (
                String(match.libraryID) === String(targetLibraryID)
            ));
        const otherMatches = targetLibraryID === null
            || targetLibraryID === undefined
            ? []
            : matches.filter(match => (
                String(match.libraryID) !== String(targetLibraryID)
            ));
        let resolvedSelected = selectedMatches;
        let resolvedOther = otherMatches;
        // If duplicate Zotero items share an identifier (common after import/sync)
        // and exactly one copy has an attached PDF, prefer that PDF-backed copy.
        if (resolvedSelected.length > 1) {
            const pdfBacked = resolvedSelected.filter(match => Boolean(match?.hasPDF));
            if (pdfBacked.length === 1) resolvedSelected = pdfBacked;
        }
        else if (resolvedSelected.length === 0 && resolvedOther.length > 1) {
            const pdfBacked = resolvedOther.filter(match => Boolean(match?.hasPDF));
            if (pdfBacked.length === 1) resolvedOther = pdfBacked;
        }
        const ambiguous = resolvedSelected.length > 1
            || (resolvedSelected.length === 0 && resolvedOther.length > 1);
        return {
            identifiers,
            selectedMatches: resolvedSelected,
            otherMatches: resolvedOther,
            ambiguous,
            candidates: titleCandidates(this.index, reference, targetLibraryID),
        };
    }

    async lookupByIdentifier(identifier) {
        this.#assertActive();
        await this.#ensureIndex();
        const normalized = normalizeIdentifier(identifier);
        if (!normalized.value) return [];
        return uniqueMatches(
            this.index.byIdentifier.get(identifierKey(normalized)) || []
        );
    }

    async openItem(itemID) {
        this.#assertActive();
        const item = await this.#getItem(itemID);
        if (!item?.isRegularItem?.()) {
            throw referenceError(
                'REFERENCE_ITEM_UNAVAILABLE',
                'The Zotero reference is unavailable'
            );
        }
        const pane = this.zotero.getMainWindow?.()?.ZoteroPane;
        if (typeof pane?.selectItem !== 'function') {
            throw referenceError(
                'REFERENCE_ITEM_PANE_UNAVAILABLE',
                'The Zotero item pane is unavailable'
            );
        }
        await pane.selectItem(item.id);
        return item.id;
    }

    async copyItem({ itemID, targetLibraryID, signal } = {}) {
        this.#assertActive();
        throwIfAborted(signal);
        const libraries = await this.listLibraries({ signal });
        const library = libraries.find(candidate => (
            String(candidate.libraryID) === String(targetLibraryID)
        ));
        if (!library?.editable) {
            throw referenceError(
                'REFERENCE_LIBRARY_READ_ONLY',
                'The selected Zotero library is read-only'
            );
        }
        const source = await this.#getItem(itemID, signal);
        if (!source?.isRegularItem?.() || typeof source.clone !== 'function') {
            throw referenceError(
                'REFERENCE_COPY_UNAVAILABLE',
                'Zotero cannot copy this reference into the selected library'
            );
        }
        if (String(source.libraryID) === String(library.libraryID)) {
            return { itemID: source.id, hasPDF: await hasPDFAttachment(
                this.zotero,
                safeAttachmentIDs(source),
                signal
            ) };
        }
        const clone = source.clone(library.libraryID);
        const save = clone.saveTx || clone.save;
        if (typeof save !== 'function') {
            throw referenceError(
                'REFERENCE_COPY_UNAVAILABLE',
                'Zotero cannot copy this reference into the selected library'
            );
        }
        throwIfAborted(signal);
        const copiedID = await save.call(clone, { skipSelect: true });
        throwIfAborted(signal);
        const newItemID = copiedID ?? clone.id;
        if (newItemID === null || newItemID === undefined) {
            throw referenceError(
                'REFERENCE_COPY_UNAVAILABLE',
                'Zotero did not return the copied reference'
            );
        }
        let hasPDF = false;
        if (library.filesEditable
            && typeof this.zotero.Attachments?.copyAttachmentToLibrary
                === 'function') {
            const copyPDFs = async () => {
                for (const attachmentID of safeAttachmentIDs(source)) {
                    throwIfAborted(signal);
                    const attachment = await this.#getItem(attachmentID, signal);
                    if (!attachment?.isPDFAttachment?.()) continue;
                    try {
                        await this.zotero.Attachments.copyAttachmentToLibrary(
                            attachment,
                            library.libraryID,
                            newItemID
                        );
                        throwIfAborted(signal);
                        hasPDF = true;
                    }
                    catch (error) {
                        if (error?.name === 'AbortError') throw error;
                        if (signal?.aborted) throwIfAborted(signal);
                        // Keep the successfully copied metadata item. The
                        // import service can still resolve and retry a PDF.
                    }
                }
            };
            if (typeof this.zotero.DB?.executeTransaction === 'function') {
                await this.zotero.DB.executeTransaction(copyPDFs);
            }
            else {
                await copyPDFs();
            }
        }
        throwIfAborted(signal);
        try {
            await clone.addLinkedItem?.(source);
        }
        catch {
            // A cross-library linked-item relation is useful but optional.
        }
        this.invalidate();
        return { itemID: newItemID, hasPDF };
    }

    async translateIdentifier({
        reference,
        libraryID,
        saveAttachments = true,
        signal,
    } = {}) {
        this.#assertActive();
        throwIfAborted(signal);
        const libraries = await this.listLibraries({ signal });
        const library = libraries.find(candidate => (
            String(candidate.libraryID) === String(libraryID)
        ));
        if (!library?.editable) {
            throw referenceError(
                'REFERENCE_LIBRARY_READ_ONLY',
                'The selected Zotero library is read-only'
            );
        }
        const identifiers = normalizeReferenceIdentifiers(reference);
        const identifier = firstIdentifier(identifiers);
        if (!identifier.value) {
            throw referenceError(
                'REFERENCE_IDENTIFIER_UNSUPPORTED',
                'The reference has no supported identifier'
            );
        }
        const translator = this.#createTranslator();
        if (!translator) {
            throw referenceError(
                'REFERENCE_TRANSLATOR_UNAVAILABLE',
                'Zotero identifier lookup is unavailable'
            );
        }
        throwIfAborted(signal);
        setTranslatorIdentifier(translator, identifier);
        const keepAttachments = Boolean(saveAttachments);
        try {
            translator.libraryID = library.libraryID;
            translator.saveAttachments = keepAttachments;
        }
        catch {
            // Older Zotero translators expose these as translate options only.
        }
        const translators = await translator.getTranslators?.();
        throwIfAborted(signal);
        if (Array.isArray(translators) && !translators.length) {
            throw referenceError(
                'REFERENCE_TRANSLATOR_NOT_FOUND',
                'Zotero could not find a translator for this identifier'
            );
        }
        if (Array.isArray(translators) && translators[0]) {
            translator.setTranslator?.(translators[0]);
        }
        throwIfAborted(signal);
        const result = await translator.translate?.({
            libraryID: library.libraryID,
            saveAttachments: keepAttachments,
        });
        throwIfAborted(signal);
        const items = Array.isArray(result) ? result : result?.items;
        if (!Array.isArray(items) || !items.length) {
            throw referenceError(
                'REFERENCE_TRANSLATOR_EMPTY',
                'Zotero did not return bibliographic metadata'
            );
        }
        return {
            items: items.slice(0, 100),
            attachments: [
                ...(await collectTranslatedAttachments(
                    this.zotero,
                    items,
                    signal
                )),
                ...(Array.isArray(result?.attachments)
                    ? result.attachments.filter(isPDFAttachmentProjection)
                    : []),
            ].slice(0, MAX_ATTACHMENTS),
            identifier,
            libraryID: library.libraryID,
        };
    }

    async importMetadata({ reference, metadata, libraryID, signal } = {}) {
        this.#assertActive();
        throwIfAborted(signal);
        const libraries = await this.listLibraries({ signal });
        const library = libraries.find(candidate => (
            String(candidate.libraryID) === String(libraryID)
        ));
        if (!library?.editable) {
            throw referenceError(
                'REFERENCE_LIBRARY_READ_ONLY',
                'The selected Zotero library is read-only'
            );
        }
        const identifiers = normalizeReferenceIdentifiers(reference);
        const normalizedMetadata = normalizeImportedMetadata(metadata);
        if (!normalizedMetadata?.title) {
            throw referenceError(
                'REFERENCE_METADATA_INVALID',
                'The reference metadata is incomplete'
            );
        }
        const Item = this.zotero.Item;
        if (typeof Item !== 'function') {
            throw referenceError(
                'REFERENCE_METADATA_IMPORT_UNAVAILABLE',
                'Zotero metadata import is unavailable'
            );
        }
        const item = new Item(
            normalizedMetadata.itemType === 'document' && identifiers.isbn
                ? 'book'
                : normalizedMetadata.itemType
        );
        item.libraryID = library.libraryID;
        setItemField(item, 'title', normalizedMetadata.title);
        if (normalizedMetadata.year) {
            trySetItemField(item, 'date', String(normalizedMetadata.year));
        }
        if (normalizedMetadata.publisher) {
            trySetItemField(
                item,
                normalizedMetadata.itemType === 'journalArticle'
                    ? 'publicationTitle'
                    : 'publisher',
                normalizedMetadata.publisher
            );
        }
        if (normalizedMetadata.abstract) {
            trySetItemField(item, 'abstractNote', normalizedMetadata.abstract);
        }
        if (normalizedMetadata.url) {
            trySetItemField(item, 'url', normalizedMetadata.url);
        }
        if (identifiers.doi) trySetItemField(item, 'DOI', identifiers.doi);
        if (identifiers.isbn) trySetItemField(item, 'ISBN', identifiers.isbn);
        const extraLines = [];
        if (identifiers.openAlexID) extraLines.push(`OpenAlex ID: ${identifiers.openAlexID}`);
        if (identifiers.arxivID) extraLines.push(`arXiv: ${identifiers.arxivID}`);
        if (identifiers.pmid) extraLines.push(`PMID: ${identifiers.pmid}`);
        if (identifiers.isbn) extraLines.push(`ISBN: ${identifiers.isbn}`);
        if (extraLines.length) {
            setItemField(item, 'extra', extraLines.join('\n'));
        }
        setItemCreators(item, normalizedMetadata.authors);
        throwIfAborted(signal);
        const save = item.saveTx || item.save;
        if (typeof save !== 'function') {
            throw referenceError(
                'REFERENCE_METADATA_IMPORT_UNAVAILABLE',
                'Zotero metadata import is unavailable'
            );
        }
        const savedID = await save.call(item, { skipSelect: true });
        throwIfAborted(signal);
        this.invalidate();
        const identifier = identifiers.openAlexID
            ? { type: 'openAlexID', value: identifiers.openAlexID }
            : identifiers.doi
                ? { type: 'doi', value: identifiers.doi }
                : identifiers.isbn
                    ? { type: 'isbn', value: identifiers.isbn }
                    : { type: 'metadata', value: normalizedMetadata.title.slice(0, 64) };
        return {
            items: [item],
            attachments: [],
            identifier,
            libraryID: library.libraryID,
            itemID: savedID ?? item.id,
        };
    }

    async attachPDF({ itemID, libraryID, url, signal } = {}) {
        this.#assertActive();
        throwIfAborted(signal);
        const normalizedURL = normalizePDFURL(url);
        if (!normalizedURL) {
            throw referenceError(
                'REFERENCE_PDF_URL_INVALID',
                'The PDF URL is invalid'
            );
        }
        const libraries = await this.listLibraries({ signal });
        const library = libraries.find(candidate => (
            String(candidate.libraryID) === String(libraryID)
        ));
        if (!library?.editable || !library.filesEditable) {
            throw referenceError(
                'REFERENCE_FILES_READ_ONLY',
                'The selected Zotero library cannot import PDF files'
            );
        }
        const importPDF = this.importPDF
            || this.zotero.Attachments?.importFromURL;
        if (typeof importPDF !== 'function') {
            throw referenceError(
                'REFERENCE_PDF_IMPORT_UNAVAILABLE',
                'Zotero PDF import is unavailable'
            );
        }
        throwIfAborted(signal);
        const context = {
            libraryID: library.libraryID,
            contentType: 'application/pdf',
            signal,
        };
        const attachment = this.importPDF
            ? await importPDF(normalizedURL, itemID, context)
            : await callNativePDFImport(
                importPDF,
                this.zotero,
                normalizedURL,
                itemID,
                library.libraryID,
                signal
            );
        throwIfAborted(signal);
        return projectAttachment(attachment);
    }

    async linkImportedItemToSource({
        importedItemID,
        sourceItemID,
        relationKind = 'reference',
        linkRelated = true,
        addToSubcollection = false,
        targetLibraryID = null,
        signal,
    } = {}) {
        this.#assertActive();
        throwIfAborted(signal);
        if (!importedItemID || !sourceItemID) {
            return { relatedLinked: false, collectionID: null, collectionName: '' };
        }
        const [rawSource, rawImported] = await Promise.all([
            this.zotero.Items?.getAsync?.(sourceItemID),
            this.zotero.Items?.getAsync?.(importedItemID),
        ]);
        throwIfAborted(signal);
        const resolveRegularParent = async item => {
            if (!item || isDeleted(item)) return null;
            if (item.isAttachment?.() || item.isNote?.()) {
                const parentID = item.parentItemID ?? item.parentID;
                const parent = item.parentItem
                    || (parentID ? await this.zotero.Items?.getAsync?.(parentID) : null);
                return parent && !isDeleted(parent) ? parent : null;
            }
            return item;
        };
        const sourceParent = await resolveRegularParent(rawSource);
        const importedItem = await resolveRegularParent(rawImported);
        if (!sourceParent || !importedItem) {
            return { relatedLinked: false, collectionID: null, collectionName: '' };
        }
        if (String(sourceParent.id) === String(importedItem.id)) {
            return { relatedLinked: false, collectionID: null, collectionName: '' };
        }
        const effectiveLibraryID = targetLibraryID ?? importedItem.libraryID;
        if (String(sourceParent.libraryID) !== String(importedItem.libraryID)
            || String(sourceParent.libraryID) !== String(effectiveLibraryID)) {
            return { relatedLinked: false, collectionID: null, collectionName: '' };
        }

        // 1. Bidirectional Zotero Related item link
        let relatedLinked = false;
        if (linkRelated) {
            try {
                if (typeof sourceParent.addRelatedItem === 'function') {
                    sourceParent.addRelatedItem(importedItem);
                    await sourceParent.saveTx?.();
                    relatedLinked = true;
                }
                if (typeof importedItem.addRelatedItem === 'function') {
                    importedItem.addRelatedItem(sourceParent);
                    await importedItem.saveTx?.();
                    relatedLinked = true;
                }
            }
            catch {
                // Do not abort sub-collection filing if already related or Tx rejected.
            }
        }
        throwIfAborted(signal);

        // 2. Child sub-collection under source item's primary collection (idempotent)
        let collectionID = null;
        let collectionName = '';
        if (addToSubcollection) {
            try {
            const sourceCollections = typeof sourceParent.getCollections === 'function'
                ? sourceParent.getCollections()
                : [];
            const parentCollectionID = Array.isArray(sourceCollections) && sourceCollections.length
                ? sourceCollections[0]
                : null;
            const prefix = relationKind === 'citedBy' ? 'Cited By' : 'References';
            const rawTitle = String(
                sourceParent.getDisplayTitle?.()
                || sourceParent.getField?.('title')
                || 'Paper'
            ).replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
            const maxTitleLen = Math.max(12, 64 - prefix.length - 3);
            const shortTitle = rawTitle.length > maxTitleLen
                ? `${rawTitle.slice(0, maxTitleLen - 1).trim()}…`
                : rawTitle;
            collectionName = `${prefix} — ${shortTitle}`;

            let candidates = [];
            if (parentCollectionID && typeof this.zotero.Collections?.getByParent === 'function') {
                candidates = this.zotero.Collections.getByParent(parentCollectionID) || [];
            }
            else if (typeof this.zotero.Collections?.getByLibrary === 'function') {
                const all = this.zotero.Collections.getByLibrary(sourceParent.libraryID) || [];
                candidates = parentCollectionID
                    ? all.filter(c => String(c.parentID ?? c.parentKey ?? '') === String(parentCollectionID))
                    : all.filter(c => !c.parentID);
            }
            let targetCol = candidates.find(c => (
                String(c?.name || '').trim() === collectionName
                && (!parentCollectionID || String(c.parentID ?? '') === String(parentCollectionID))
            ));
            if (!targetCol && typeof this.zotero.Collection === 'function') {
                targetCol = new this.zotero.Collection({
                    libraryID: sourceParent.libraryID,
                    name: collectionName,
                    ...(parentCollectionID ? { parentID: parentCollectionID } : {}),
                });
                await targetCol.saveTx?.();
            }
            if (targetCol?.id) {
                collectionID = targetCol.id;
                if (typeof importedItem.addToCollection === 'function') {
                    const currentCols = importedItem.getCollections?.() || [];
                    if (!currentCols.some(id => String(id) === String(targetCol.id))) {
                        importedItem.addToCollection(targetCol.id);
                        await importedItem.saveTx?.();
                    }
                }
            }
        }
        catch {
            collectionID = null;
            collectionName = '';
        }
        }

        return { relatedLinked, collectionID, collectionName };
    }

    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        this.refreshEntry?.controller?.abort?.();
        this.refreshEntry = null;
        this.index = null;
        this.invalidated = true;
        this.invalidationRevision++;
    }

    async #buildIndex(signal, revision) {
        const libraries = await this.listLibraries({ signal });
        const byIdentifier = new Map();
        const byTitle = new Map();
        let itemCount = 0;
        for (const library of libraries) {
            throwIfAborted(signal);
            const items = await this.#listLibraryItems(library.libraryID, signal);
            for (const item of items.slice(0, MAX_ITEMS)) {
                throwIfAborted(signal);
                const projected = await projectItem(
                    item,
                    this.zotero,
                    library.name,
                    signal
                );
                if (!projected) continue;
                itemCount++;
                for (const identifier of itemIdentifiers(projected)) {
                    const key = identifierKey(identifier);
                    const values = byIdentifier.get(key) || [];
                    values.push(projected);
                    byIdentifier.set(key, values);
                }
                const titleKey = titleKeyFor(projected.title);
                if (titleKey) {
                    const values = byTitle.get(titleKey) || [];
                    values.push(projected);
                    byTitle.set(titleKey, values);
                }
                if (itemCount >= MAX_ITEMS) break;
            }
            if (itemCount >= MAX_ITEMS) break;
        }
        throwIfAborted(signal);
        this.index = { byIdentifier, byTitle, libraries };
        if (this.invalidationRevision === revision) {
            this.invalidated = false;
        }
        return this.index;
    }

    async #ensureIndex(signal) {
        if (!this.invalidated && this.index) return this.index;
        return this.refreshIndex({ signal });
    }

    async #listLibraryItems(libraryID, signal) {
        if (typeof this.loadItems === 'function') {
            return (await this.loadItems(libraryID, { signal })) || [];
        }
        const search = this.searchFactory
            ? this.searchFactory()
            : typeof this.zotero.Search === 'function'
                ? new this.zotero.Search()
                : null;
        if (search) {
            search.libraryID = libraryID;
            search.addCondition?.('itemType', 'isNot', 'attachment');
            search.addCondition?.('itemType', 'isNot', 'note');
            search.addCondition?.('itemType', 'isNot', 'annotation');
            const ids = await search.search();
            throwIfAborted(signal);
            const items = await loadItems(this.zotero, ids);
            throwIfAborted(signal);
            return items;
        }
        const items = await this.zotero.Items?.getAll?.(libraryID);
        throwIfAborted(signal);
        return Array.isArray(items) ? items : [];
    }

    async #getItem(itemID, signal) {
        if (itemID === null || itemID === undefined) return null;
        throwIfAborted(signal);
        try {
            const item = await this.zotero.Items?.getAsync?.(itemID);
            throwIfAborted(signal);
            return item;
        }
        catch (error) {
            if (error?.name === 'AbortError') throw error;
            if (signal?.aborted) throwIfAborted(signal);
            return null;
        }
    }

    async #discoverSourceLibrary(sourceItemID, signal) {
        const source = await this.#getItem(sourceItemID, signal);
        const libraryID = source?.libraryID;
        if (libraryID === null || libraryID === undefined) return null;
        const userLibraryID = safeUserLibraryID(this.zotero);
        let runtimeLibrary = null;
        try {
            runtimeLibrary = this.zotero.Libraries?.get?.(libraryID) || null;
        }
        catch {
            runtimeLibrary = null;
        }
        if (runtimeLibrary) {
            try {
                const projection = projectLibrary(
                    runtimeLibrary,
                    userLibraryID
                );
                if (projection) return projection;
            }
            catch {
                // Fall through to a bounded source-library projection.
            }
        }
        const isUserLibrary = userLibraryID !== null
            && String(libraryID) === String(userLibraryID);
        return projectLibrary({
            libraryID,
            name: isUserLibrary ? 'My Library' : `Group ${libraryID}`,
            libraryType: isUserLibrary ? 'user' : 'group',
            editable: isUserLibrary,
            filesEditable: isUserLibrary,
        }, userLibraryID);
    }

    #createTranslator() {
        if (typeof this.translateFactory === 'function') {
            return this.translateFactory();
        }
        const Search = this.zotero.Translate?.Search;
        return typeof Search === 'function' ? new Search() : null;
    }

    #assertActive() {
        if (this.disposed) {
            throw referenceError(
                'REFERENCE_LIBRARY_DISPOSED',
                'The Zotero reference library is disposed'
            );
        }
    }
}

export function discoverLibraries(zotero) {
    let source = [];
    try {
        source = typeof zotero?.Libraries?.getAll === 'function'
            ? zotero.Libraries.getAll()
            : [];
    }
    catch {
        // A partially initialized Zotero library manager should not prevent
        // the personal-library fallback from being shown in the popup.
        source = [];
    }
    const libraries = Array.isArray(source)
        ? source
        : Array.isArray(source?.libraries) ? source.libraries : [];
    const userLibraryID = safeUserLibraryID(zotero);
    const projections = libraries.map(library => {
        try {
            return projectLibrary(library, userLibraryID);
        }
        catch {
            return null;
        }
    }).filter(Boolean);
    if (!projections.some(library => library.type === 'user')) {
        let user = null;
        try {
            user = zotero?.Libraries?.get?.(userLibraryID);
        }
        catch {
            user = null;
        }
        let projection = null;
        try {
            projection = projectLibrary(user, userLibraryID);
        }
        catch {
            projection = null;
        }
        if (!projection && userLibraryID !== null
            && userLibraryID !== undefined) {
            projection = projectLibrary({
                libraryID: userLibraryID,
                name: 'My Library',
                libraryType: 'user',
                editable: true,
                filesEditable: true,
            }, userLibraryID);
        }
        if (projection) projections.unshift(projection);
    }
    return dedupeLibraries(projections);
}

function safeUserLibraryID(zotero) {
    try {
        const libraryID = zotero?.Libraries?.userLibraryID;
        return libraryID === null || libraryID === undefined
            ? null
            : libraryID;
    }
    catch {
        return null;
    }
}

function projectLibrary(library, userLibraryID) {
    if (!library) return null;
    const libraryID = library.libraryID ?? library.id;
    if (libraryID === null || libraryID === undefined) return null;
    const declaredType = String(
        library.libraryType || library.type || ''
    ).toLowerCase();
    if (declaredType === 'feed'
        || readBoolean(library, 'isFeed')
        || readBoolean(library, 'feed')) {
        return null;
    }
    const type = declaredType === 'group'
        || readBoolean(library, 'isGroup')
        || String(libraryID) !== String(userLibraryID)
            && library.groupID !== undefined
        ? 'group'
        : 'user';
    const editable = library.editable !== undefined
        ? readBoolean(library, 'editable')
        : type === 'user';
    const filesEditable = library.filesEditable !== undefined
        ? readBoolean(library, 'filesEditable')
        : editable;
    return {
        libraryID,
        name: boundedString(library.name || (
            type === 'user' ? 'My Library' : `Group ${libraryID}`
        ), 256),
        type,
        editable,
        filesEditable,
    };
}

function dedupeLibraries(libraries) {
    const seen = new Set();
    return libraries.filter(library => {
        const key = String(library.libraryID);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    }).sort((left, right) => {
        if (left.type !== right.type) return left.type === 'user' ? -1 : 1;
        return left.name.localeCompare(right.name);
    });
}

async function projectItem(item, zotero, libraryName = '', signal) {
    throwIfAborted(signal);
    if (!item?.isRegularItem?.() || isDeleted(item)) return null;
    const identifiers = normalizeItemIdentifiers(item);
    const attachments = safeAttachmentIDs(item);
    const hasPDF = await hasPDFAttachment(zotero, attachments, signal);
    return {
        itemID: item.id,
        libraryID: item.libraryID,
        libraryName: boundedString(libraryName, 256),
        key: boundedString(item.key, MAX_KEY_LENGTH),
        title: boundedString(safeField(item, 'title'), MAX_TITLE_LENGTH),
        year: itemYear(item),
        authorSearchText: itemAuthorSearchText(item),
        hasPDF,
        identifiers,
    };
}

function normalizeItemIdentifiers(item) {
    const { doi, arxivID, isbn } = extractCitationIdentifiers({
        doi: safeField(item, 'DOI'),
        isbn: safeField(item, 'ISBN'),
        extra: safeField(item, 'extra'),
    });
    const pmid = normalizePMID(
        safeField(item, 'PMID')
            || safeField(item, 'extra').match(/(?:^|\n)\s*(?:PMID|PubMed ID)\s*:\s*(\d{1,12})/iu)?.[1]
            || ''
    );
    const openAlexID = normalizeOpenAlexID(
        safeField(item, 'extra').match(
            /(?:^|\n)\s*OpenAlex(?:\s+ID)?\s*:\s*(\S+)/iu
        )?.[1] || ''
    );
    const identifiers = { doi, arxivID, pmid };
    if (isbn) identifiers.isbn = isbn;
    if (openAlexID) identifiers.openAlexID = openAlexID;
    return identifiers;
}

function normalizeReferenceIdentifiers(reference) {
    const identifiers = {
        doi: normalizeDOI(reference?.identifiers?.doi || reference?.doi),
        arxivID: normalizeArxivID(
            reference?.identifiers?.arxivID || reference?.arxivID
        ),
        pmid: normalizePMID(reference?.identifiers?.pmid || reference?.pmid),
        pdfURL: normalizePDFURL(
            reference?.identifiers?.pdfURL || reference?.pdfURL
        ),
    };
    const isbn = normalizeISBN(reference?.identifiers?.isbn || reference?.isbn);
    if (isbn) identifiers.isbn = isbn;
    const openAlexID = normalizeOpenAlexID(
        reference?.identifiers?.openAlexID || reference?.openAlexID
    );
    if (openAlexID) identifiers.openAlexID = openAlexID;
    return identifiers;
}

function firstIdentifier(identifiers) {
    for (const type of ['doi', 'arxivID', 'pmid', 'isbn', 'openAlexID']) {
        if (identifiers[type]) return { type, value: identifiers[type] };
    }
    return { type: '', value: '' };
}

function itemIdentifiers(projected) {
    return ['doi', 'arxivID', 'pmid', 'isbn', 'openAlexID'].flatMap(type => (
        projected.identifiers[type]
            ? [{ type, value: projected.identifiers[type] }]
            : []
    ));
}

function identifierMatches(index, identifiers) {
    for (const type of ['doi', 'arxivID', 'pmid', 'isbn', 'openAlexID']) {
        if (!identifiers[type]) continue;
        const matches = index.byIdentifier.get(
            identifierKey({ type, value: identifiers[type] })
        );
        if (matches?.length) return matches;
    }
    return [];
}

function titleCandidates(index, reference, targetLibraryID) {
    const referenceText = titleKeyFor(reference?.title || reference?.text || reference?.rawText);
    if (!referenceText) return [];
    const referenceYear = Number.parseInt(reference?.year, 10) || extractYearKey(reference?.text || reference?.rawText);
    const referenceAuthors = authorTokenSet(reference);
    const candidates = [];
    for (const [title, matches] of index.byTitle) {
        if (title.length < 8) continue;
        const contained = ` ${referenceText} `.includes(` ${title} `)
            || (referenceText.length >= 12 && ` ${title} `.includes(` ${referenceText} `));
        const similarity = contained ? 1 : tokenJaccard(referenceText, title);
        if (similarity < 0.72) continue;
        for (const match of matches) {
            if (referenceYear && match.year && Math.abs(referenceYear - match.year) > 1) {
                continue;
            }
            if (referenceAuthors.size && match.authorSearchText
                && !titleKeyFor(match.authorSearchText).split(' ')
                    .some(author => referenceAuthors.has(author))) continue;
            candidates.push(match);
            if (candidates.length >= MAX_CANDIDATES) break;
        }
        if (candidates.length >= MAX_CANDIDATES) break;
    }
    return uniqueMatches(candidates.filter(match => (
        targetLibraryID === null
        || targetLibraryID === undefined
        || String(match.libraryID) === String(targetLibraryID)
    )));
}

function highConfidenceTitleMatches(index, reference) {
    const rawRefTitle = String(reference?.title || reference?.text || reference?.rawText || '');
    const refTitle = titleKeyFor(rawRefTitle);
    const refMainTitle = titleKeyFor(rawRefTitle.split(':')[0] || '');
    if (!refTitle || refTitle.length < 12) return [];
    const refYear = Number.parseInt(reference?.year, 10) || extractYearKey(reference?.text || reference?.rawText);
    const refAuthors = authorTokenSet(reference);
    if (!refYear && !refAuthors.size) return [];
    const matched = [];
    for (const [itemTitle, items] of index.byTitle) {
        if (itemTitle.length < 12) continue;
        const itemMainTitle = titleKeyFor(String(items[0]?.title || '').split(':')[0] || '');
        const exactContainment = itemTitle === refTitle
            || ` ${refTitle} `.includes(` ${itemTitle} `)
            || (itemMainTitle.length >= 18 && refMainTitle.length >= 18 && itemMainTitle === refMainTitle);
        const similarity = exactContainment ? 1 : tokenJaccard(refTitle, itemTitle);
        if (!exactContainment && similarity < 0.85) continue;
        const tokenCount = itemTitle.split(' ').filter(t => t.length >= 3).length;
        if (tokenCount < 3 && itemTitle !== refTitle) continue;
        for (const item of items) {
            const yearOk = !refYear || !item.year || Math.abs(refYear - item.year) <= 1;
            const authorOk = refAuthors.size && item.authorSearchText
                && titleKeyFor(item.authorSearchText).split(' ').some(a => refAuthors.has(a));
            if ((exactContainment && (authorOk || (refYear && item.year && yearOk)))
                || (similarity >= 0.85 && authorOk && refYear && item.year && yearOk)) {
                matched.push(item);
            }
        }
    }
    return matched;
}

function extractYearKey(value) {
    const m = /\b((?:18|19|20)\d{2})\b/u.exec(String(value || ''));
    return m ? Number(m[1]) : 0;
}

function authorTokenSet(reference) {
    const pieces = [];
    if (reference?.authorSearchText) pieces.push(reference.authorSearchText);
    if (Array.isArray(reference?.authors)) pieces.push(reference.authors.join(' '));
    const head = String(reference?.text || reference?.rawText || '').slice(0, 120);
    if (!pieces.length && head) pieces.push(head.split(/\(\d{4}/u)[0] || '');
    return new Set(titleKeyFor(pieces.join(' ')).split(' ').filter(t => t.length >= 2));
}

function tokenJaccard(left, right) {
    const a = new Set(left.split(' ').filter(t => t.length >= 2));
    const b = new Set(right.split(' ').filter(t => t.length >= 2));
    if (!a.size || !b.size) return 0;
    let hits = 0;
    for (const token of a) {
        if (b.has(token)) hits++;
    }
    return hits / (a.size + b.size - hits);
}

function uniqueMatches(matches) {
    return [...new Map((matches || []).map(match => [
        `${match.libraryID}:${match.itemID}`,
        {
            ...match,
            identifiers: match.identifiers
                ? { ...match.identifiers }
                : undefined,
            authorSearchText: undefined,
        },
    ])).values()].map(match => {
        const { authorSearchText, ...publicMatch } = match;
        return publicMatch;
    });
}

function identifierKey(identifier) {
    return `${identifier.type}:${identifier.value}`;
}

function titleKeyFor(value) {
    return boundedString(value, MAX_TITLE_LENGTH)
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .toLocaleLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

async function hasPDFAttachment(zotero, attachmentIDs, signal) {
    for (const attachmentID of attachmentIDs.slice(0, MAX_ATTACHMENTS)) {
        throwIfAborted(signal);
        try {
            const attachment = await zotero.Items?.getAsync?.(attachmentID);
            if (attachment?.isPDFAttachment?.()
                || safeField(attachment, 'contentType').toLowerCase()
                    === 'application/pdf'
                || /\.pdf$/iu.test(safeField(attachment, 'path'))) {
                return true;
            }
        }
        catch (error) {
            // A missing attachment should not hide a bibliographic item.
            if (error?.name === 'AbortError') throw error;
            if (signal?.aborted) throwIfAborted(signal);
        }
    }
    return false;
}

function safeAttachmentIDs(item) {
    try {
        const values = item.getAttachments?.();
        return Array.isArray(values) ? values.slice(0, MAX_ATTACHMENTS) : [];
    }
    catch {
        return [];
    }
}

async function collectTranslatedAttachments(zotero, items, signal) {
    const attachments = [];
    for (const item of items) {
        throwIfAborted(signal);
        for (const id of safeAttachmentIDs(item)) {
            if (!await hasPDFAttachment(zotero, [id], signal)) continue;
            attachments.push({ id, parentItemID: item?.id });
        }
    }
    return attachments;
}

function isPDFAttachmentProjection(value) {
    if (!value || typeof value !== 'object') return false;
    const contentType = boundedString(value.contentType, 128).toLowerCase();
    const path = boundedString(value.path, MAX_FIELD_LENGTH);
    return contentType === 'application/pdf' || /\.pdf$/iu.test(path);
}

function projectAttachment(attachment) {
    if (!attachment) return null;
    return {
        itemID: attachment.id ?? attachment.itemID ?? null,
        libraryID: attachment.libraryID ?? null,
    };
}

async function callNativePDFImport(importPDF, zotero, url, itemID, libraryID, signal) {
    // Zotero 7–10 expose the options-object form. With application/pdf,
    // importFromURL downloads through Zotero's attachment pipeline and
    // rejects files whose sniffed type is not supported. The signal is
    // enforced before and after the accepted download because native import
    // does not expose a stable cancellation parameter across these versions.
    void signal;
    return importPDF.call(zotero.Attachments, {
        url,
        parentItemID: itemID,
        libraryID,
        contentType: 'application/pdf',
        fileBaseName: 'reference',
    });
}

function setTranslatorIdentifier(translator, identifier) {
    if (typeof translator.setIdentifier !== 'function') {
        throw referenceError(
            'REFERENCE_TRANSLATOR_UNAVAILABLE',
            'Zotero identifier lookup is unavailable'
        );
    }
    const field = identifier.type === 'arxivID' ? 'arXiv'
        : identifier.type === 'pmid' ? 'PMID'
        : identifier.type === 'isbn' ? 'ISBN'
        : 'DOI';
    translator.setIdentifier({ [field]: identifier.value });
}

function normalizeIdentifier(identifier) {
    const type = String(identifier?.type || '');
    const value = type === 'doi'
        ? normalizeDOI(identifier.value)
        : type === 'arxivID'
            ? normalizeArxivID(identifier.value)
            : type === 'isbn'
                ? normalizeISBN(identifier.value)
                : type === 'pmid'
                    ? normalizePMID(identifier.value)
                    : type === 'openAlexID'
                        ? normalizeOpenAlexID(identifier.value)
                        : '';
    return { type, value };
}

function normalizePDFURL(value) {
    if (typeof value !== 'string' || value.length > MAX_PDF_URL_LENGTH) {
        return '';
    }
    try {
        const url = new URL(value);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
        if (url.username || url.password || !isPublicHost(url.hostname)) return '';
        url.hash = '';
        return url.toString();
    }
    catch {
        return '';
    }
}

function isPublicHost(hostname) {
    const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/gu, '');
    if (!host || host === 'localhost' || host.endsWith('.localhost')
        || host.endsWith('.local') || host.endsWith('.internal')
        || host.endsWith('.home.arpa')) return false;
    const octets = host.split('.').map(value => Number(value));
    if (octets.length !== 4 || octets.some(value => !Number.isInteger(value)
        || value < 0 || value > 255)) {
        return !host.includes(':') || !isPrivateIPv6(host);
    }
    const [first, second] = octets;
    return first !== 0 && first !== 10 && first !== 127
        && !(first === 100 && second >= 64 && second <= 127)
        && !(first === 169 && second === 254)
        && !(first === 172 && second >= 16 && second <= 31)
        && !(first === 192 && second === 168);
}

function isPrivateIPv6(host) {
    return host === '::1' || host === '::'
        || /^(?:fc|fd|fe8|fe9|fea|feb)/iu.test(host)
        || /^::ffff:(?:0:)?(?:127\.|10\.|192\.168\.)/iu.test(host);
}

function normalizeImportedMetadata(value) {
    if (!value || typeof value !== 'object') return null;
    const title = boundedString(value.title, MAX_FIELD_LENGTH);
    if (!title) return null;
    const itemTypes = new Set([
        'book',
        'bookSection',
        'conferencePaper',
        'document',
        'journalArticle',
        'report',
        'thesis',
    ]);
    const rawYear = Number(value.year);
    return {
        itemType: itemTypes.has(value.itemType) ? value.itemType : 'document',
        title,
        year: Number.isSafeInteger(rawYear) && rawYear >= 0 && rawYear <= 9_999
            ? rawYear
            : 0,
        authors: Array.isArray(value.authors)
            ? value.authors.slice(0, MAX_METADATA_AUTHORS)
                .map(author => boundedString(author, MAX_FIELD_LENGTH))
                .filter(Boolean)
            : [],
        publisher: boundedString(value.publisher, MAX_FIELD_LENGTH),
        abstract: boundedString(value.abstract, MAX_FIELD_LENGTH),
        url: normalizePDFURL(value.url),
    };
}

function setItemField(item, field, value) {
    if (typeof item?.setField === 'function') {
        item.setField(field, value);
        return;
    }
    item[field] = value;
}

function trySetItemField(item, field, value) {
    try {
        setItemField(item, field, value);
    }
    catch {
        // OpenAlex type mappings are advisory; unsupported optional fields
        // must not prevent importing the confirmed bibliographic record.
    }
}

function setItemCreators(item, authors) {
    if (!authors.length) return;
    if (typeof item?.setCreator === 'function') {
        authors.forEach((author, index) => {
            item.setCreator(index, creatorFromDisplayName(author));
        });
        return;
    }
    if (typeof item?.setCreators === 'function') {
        item.setCreators(authors.map(creatorFromDisplayName));
    }
}

function creatorFromDisplayName(value) {
    const normalized = boundedString(value, MAX_FIELD_LENGTH).trim();
    if (normalized.includes(',')) {
        const [lastName, ...firstNames] = normalized.split(',');
        return {
            firstName: firstNames.join(',').trim(),
            lastName: lastName.trim(),
            creatorType: 'author',
        };
    }
    const parts = normalized.split(/\s+/u).filter(Boolean);
    return {
        firstName: parts.slice(0, -1).join(' '),
        lastName: parts.at(-1) || normalized,
        creatorType: 'author',
    };
}

function normalizePMID(value) {
    const normalized = boundedString(value, MAX_FIELD_LENGTH).trim();
    return /^\d{1,12}$/.test(normalized) ? normalized : '';
}

function itemYear(item) {
    const year = Number(safeField(item, 'year'));
    if (Number.isSafeInteger(year) && year >= 0 && year <= 9_999) return year;
    const match = /(?:^|\D)((?:18|19|20)\d{2})(?:\D|$)/u
        .exec(safeField(item, 'date'));
    return match ? Number(match[1]) : 0;
}

function itemAuthorSearchText(item) {
    try {
        const creators = item.getCreators?.();
        if (!Array.isArray(creators)) return '';
        return boundedString(creators.slice(0, 100).map(creator => (
            creator?.lastName || creator?.name || ''
        )).filter(Boolean).join(' '), MAX_FIELD_LENGTH).toLocaleLowerCase();
    }
    catch {
        return '';
    }
}

function safeField(item, field) {
    try {
        return boundedString(item?.getField?.(field), field === 'extra'
            ? MAX_EXTRA_LENGTH
            : MAX_FIELD_LENGTH);
    }
    catch {
        return '';
    }
}

function isDeleted(item) {
    try {
        const inTrash = typeof item.inTrash === 'function'
            ? item.inTrash()
            : item.inTrash;
        return Boolean(item.deleted || inTrash);
    }
    catch {
        return true;
    }
}

async function loadItems(zotero, itemIDs) {
    if (!Array.isArray(itemIDs) || !itemIDs.length) return [];
    const loaded = await zotero.Items?.getAsync?.(itemIDs);
    if (Array.isArray(loaded)) return loaded.filter(Boolean);
    return Promise.all(itemIDs.slice(0, MAX_ITEMS).map(id => (
        zotero.Items?.getAsync?.(id)
    ))).then(items => items.filter(Boolean));
}

function readBoolean(value, property) {
    try {
        return typeof value[property] === 'function'
            ? Boolean(value[property]())
            : Boolean(value[property]);
    }
    catch {
        return false;
    }
}

function boundedString(value, maximum) {
    return typeof value === 'string' ? value.slice(0, maximum).trim() : '';
}

function referenceError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
}

function throwIfAborted(signal) {
    if (signal?.aborted) {
        const error = signal.reason instanceof Error
            ? signal.reason
            : new Error('The operation was aborted');
        if (!error.name) error.name = 'AbortError';
        throw error;
    }
}

function awaitWithAbort(promise, signal) {
    if (!signal) return promise;
    throwIfAborted(signal);
    return new Promise((resolve, reject) => {
        let settled = false;
        const cleanup = () => signal.removeEventListener?.('abort', onAbort);
        const finish = (callback, value) => {
            if (settled) return;
            settled = true;
            cleanup();
            callback(value);
        };
        const onAbort = () => {
            try {
                throwIfAborted(signal);
            }
            catch (error) {
                finish(reject, error);
            }
        };
        signal.addEventListener?.('abort', onAbort, { once: true });
        Promise.resolve(promise).then(
            value => finish(resolve, value),
            error => finish(reject, error)
        );
    });
}

async function waitForZoteroInitialization(zotero, signal) {
    let initializationPromise = null;
    try {
        initializationPromise = zotero?.initializationPromise;
    }
    catch {
        return;
    }
    if (!initializationPromise
        || typeof initializationPromise.then !== 'function') return;
    await awaitWithAbort(initializationPromise, signal);
}
