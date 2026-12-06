import {
    extractCitationIdentifiers,
    normalizeDOI,
} from '../citations/citation-identifiers.js';
import { citationPaperNodeID } from '../citations/citation-graph-builder.js';

const MAX_TITLE_LENGTH = 512;
const MAX_ATTACHMENTS = 1_000;

export function createZoteroCitationLibrary(zotero, { hasMarkdownForItem = null } = {}) {
    if (!zotero?.Items || typeof zotero.Search !== 'function') {
        throw new TypeError('A Zotero library runtime is required');
    }
    const checkHasMarkdown = typeof hasMarkdownForItem === 'function'
        ? hasMarkdownForItem
        : () => false;
    return {
        async listPapers(libraryID) {
            const search = new zotero.Search();
            search.libraryID = libraryID;
            search.addCondition?.('itemType', 'isNot', 'attachment');
            search.addCondition?.('itemType', 'isNot', 'note');
            search.addCondition?.('itemType', 'isNot', 'annotation');
            const itemIDs = await search.search();
            const items = await loadItems(zotero, itemIDs);
            return items.filter(item => (
                item?.isRegularItem?.()
                && !isDeleted(item)
                && String(item.libraryID) === String(libraryID)
            )).map(item => projectPaper(item, { zotero, hasMarkdown: safeCheckMarkdown(checkHasMarkdown, item) }))
                .sort((left, right) => left.key.localeCompare(right.key));
        },

        async resolveGraphOrigin(itemID) {
            const item = await zotero.Items.getAsync(itemID);
            const parent = await resolveBibliographicItem(zotero, item);
            if (!parent?.isRegularItem?.()) throw parentRequiredError();
            return {
                libraryID: parent.libraryID,
                itemID: parent.id,
            };
        },

        async openPaper(node) {
            const item = await zotero.Items.getAsync(node?.itemID);
            if (!item?.isRegularItem?.()) {
                throw new Error('The Zotero paper is unavailable');
            }
            const attachment = await findCitationPaperPDFAttachment(zotero, {
                ...node,
                attachmentIDs: Array.isArray(node?.attachmentIDs)
                    && node.attachmentIDs.length
                    ? node.attachmentIDs
                    : safeAttachments(item),
            });
            if (attachment) {
                if (typeof zotero.Reader?.open === 'function') {
                    await zotero.Reader.open(attachment.id);
                    return { kind: 'pdf', itemID: attachment.id };
                }
            }
            const pane = zotero.getMainWindow?.()?.ZoteroPane;
            if (typeof pane?.selectItem !== 'function') {
                throw new Error('The Zotero item pane is unavailable');
            }
            await pane.selectItem(item.id);
            return { kind: 'item', itemID: item.id };
        },
    };
}

function isPDFItem(attachment) {
    if (!attachment) return false;
    try {
        if (attachment.isPDFAttachment?.()) return true;
        if (String(attachment.attachmentContentType || '').toLowerCase() === 'application/pdf') return true;
        const path = String(attachment.attachmentPath || '');
        if (/\.pdf$/iu.test(path)) return true;
    }
    catch {}
    return false;
}

export async function findCitationPaperPDFAttachment(zotero, paper) {
    const attachmentIDs = Array.isArray(paper?.attachmentIDs)
        ? paper.attachmentIDs
        : [];
    for (const attachmentID of attachmentIDs.slice(0, MAX_ATTACHMENTS)) {
        const attachment = await zotero?.Items?.getAsync?.(attachmentID);
        if (isPDFItem(attachment)) return attachment;
    }
    // Check direct attachments on the paper's itemID if attachmentIDs was omitted or empty
    let resolvedItem = null;
    if (paper?.itemID && typeof zotero?.Items?.getAsync === 'function') {
        resolvedItem = await zotero.Items.getAsync(paper.itemID).catch(() => null);
        if (resolvedItem?.isRegularItem?.()) {
            for (const attID of safeAttachments(resolvedItem).slice(0, MAX_ATTACHMENTS)) {
                if (attachmentIDs.includes(attID)) continue;
                const attachment = await zotero.Items.getAsync(attID).catch(() => null);
                if (isPDFItem(attachment)) return attachment;
            }
        }
    }
    // Fallback for duplicate Zotero items: if this copy lacks a PDF, check sibling items
    // in the same library that share the exact same DOI or normalized title.
    const rawDOI = String(paper?.doi || safeField(resolvedItem, 'DOI') || '').trim();
    const normDOI = normalizeDOI(rawDOI);
    const libraryID = paper?.libraryID ?? resolvedItem?.libraryID;
    if ((normDOI || rawDOI) && typeof zotero?.Search === 'function' && typeof zotero?.Items?.getAsync === 'function') {
        try {
            const search = new zotero.Search();
            if (libraryID !== undefined && libraryID !== null) search.libraryID = libraryID;
            search.addCondition?.('DOI', 'contains', normDOI || rawDOI);
            let siblingIDs = await search.search();
            if ((!Array.isArray(siblingIDs) || !siblingIDs.length) && rawDOI !== (normDOI || rawDOI)) {
                const exactSearch = new zotero.Search();
                if (libraryID !== undefined && libraryID !== null) exactSearch.libraryID = libraryID;
                exactSearch.addCondition?.('DOI', 'is', rawDOI);
                siblingIDs = await exactSearch.search();
            }
            for (const siblingID of (Array.isArray(siblingIDs) ? siblingIDs : []).slice(0, 20)) {
                if (resolvedItem && String(siblingID) === String(resolvedItem.id)) continue;
                const sibling = await zotero.Items.getAsync(siblingID).catch(() => null);
                if (!sibling?.isRegularItem?.() || isDeleted(sibling)) continue;
                if (normDOI) {
                    const sibDOI = normalizeDOI(safeField(sibling, 'DOI'));
                    if (sibDOI && sibDOI !== normDOI) continue;
                }
                for (const attID of safeAttachments(sibling).slice(0, MAX_ATTACHMENTS)) {
                    const attachment = await zotero.Items.getAsync(attID).catch(() => null);
                    if (isPDFItem(attachment)) return attachment;
                }
            }
        }
        catch {}
    }
    const rawTitle = String(paper?.title || safeField(resolvedItem, 'title') || '').trim();
    const normPaperTitle = normalizeTitleText(rawTitle);
    if (normPaperTitle.length >= 16 && typeof zotero?.Search === 'function' && typeof zotero?.Items?.getAsync === 'function') {
        try {
            const snippet = String(rawTitle.split(/[:—–]/u)[0] || rawTitle).replace(/<[^>]+>/gu, ' ').trim().slice(0, 60);
            if (snippet.length >= 8) {
                const search = new zotero.Search();
                if (libraryID !== undefined && libraryID !== null) search.libraryID = libraryID;
                search.addCondition?.('title', 'contains', snippet);
                const siblingIDs = await search.search();
                const refTokens = titleTokens(normPaperTitle);
                for (const siblingID of (Array.isArray(siblingIDs) ? siblingIDs : []).slice(0, 25)) {
                    if (resolvedItem && String(siblingID) === String(resolvedItem.id)) continue;
                    const sibling = await zotero.Items.getAsync(siblingID).catch(() => null);
                    if (!sibling?.isRegularItem?.() || isDeleted(sibling)) continue;
                    const sibNorm = normalizeTitleText(paperTitle(sibling));
                    if (!sibNorm) continue;
                    const exactMatch = sibNorm === normPaperTitle;
                    const sim = exactMatch ? 1 : tokenJaccard(refTokens, titleTokens(sibNorm));
                    if (!exactMatch && sim < 0.85) continue;
                    for (const attID of safeAttachments(sibling).slice(0, MAX_ATTACHMENTS)) {
                        const attachment = await zotero.Items.getAsync(attID).catch(() => null);
                        if (isPDFItem(attachment)) return attachment;
                    }
                }
            }
        }
        catch {}
    }
    return null;
}

function normalizeTitleText(value) {
    return String(value || '')
        .replace(/<[^>]+>/gu, ' ')
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

function titleTokens(normTitle) {
    return new Set(String(normTitle || '').split(/\s+/u).filter(t => t.length >= 3));
}

function tokenJaccard(left, right) {
    if (!left.size || !right.size) return 0;
    let hits = 0;
    for (const tok of left) if (right.has(tok)) hits++;
    return hits ? hits / (left.size + right.size - hits) : 0;
}

function projectPaper(item, { zotero = null, hasMarkdown = false } = {}) {
    const { doi, arxivID, isbn } = extractCitationIdentifiers({
        doi: safeField(item, 'DOI'),
        isbn: safeField(item, 'ISBN'),
        extra: safeField(item, 'extra'),
    });
    const authors = safeAuthors(item);
    const venue = safeVenue(item);
    const abstract = safeField(item, 'abstractNote');
    const itemType = safeItemType(item, zotero);
    const attachmentIDs = safeAttachments(item);
    const paper = {
        itemID: item.id,
        key: boundedString(item.key, 128),
        libraryID: item.libraryID,
        title: paperTitle(item),
        year: paperYear(item),
        doi,
        arxivID,
        ...(isbn ? { isbn } : {}),
        ...(itemType ? { itemType } : {}),
        ...(hasMarkdown ? { hasMarkdown: true } : {}),
        ...(hasMarkdown || attachmentIDs.length > 0 ? { hasPDF: true } : {}),
        attachmentIDs,
        ...(authors.length ? { authors } : {}),
        ...(venue ? { venue } : {}),
        ...(abstract ? { abstract } : {}),
    };
    return { id: citationPaperNodeID(paper), ...paper };
}

function safeItemType(item, zotero) {
    try {
        if (typeof item?.itemType === 'string' && item.itemType) return item.itemType;
        if (item?.itemTypeID && typeof zotero?.ItemTypes?.getName === 'function') {
            return String(zotero.ItemTypes.getName(item.itemTypeID) || '');
        }
    }
    catch {}
    return '';
}

function safeCheckMarkdown(fn, item) {
    try {
        return Boolean(fn(item));
    }
    catch {
        return false;
    }
}

function safeAuthors(item) {
    try {
        const creators = item?.getCreators?.();
        if (!Array.isArray(creators)) return [];
        const authors = [];
        for (const creator of creators.slice(0, 12)) {
            const first = boundedString(creator?.firstName, 128);
            const last = boundedString(creator?.lastName, 128);
            const combined = [first, last].filter(Boolean).join(' ').trim()
                || boundedString(creator?.name, 160);
            if (combined) authors.push(combined);
        }
        return authors;
    }
    catch {
        return [];
    }
}

function safeVenue(item) {
    for (const field of [
        'publicationTitle',
        'bookTitle',
        'proceedingsTitle',
        'journalAbbreviation',
        'publisher',
    ]) {
        const value = safeField(item, field);
        if (value) return boundedString(value, MAX_TITLE_LENGTH);
    }
    return '';
}

async function resolveBibliographicItem(zotero, item) {
    if (item?.isRegularItem?.()) return item;
    if (!item?.isPDFAttachment?.()) throw parentRequiredError();
    try {
        if (item.parentItem) return item.parentItem;
    }
    catch {
        // Fall through to the numeric parent ID.
    }
    const parentItemID = item.parentItemID ?? item.parentID;
    if (parentItemID === null || parentItemID === undefined) {
        throw parentRequiredError();
    }
    return zotero.Items.getAsync(parentItemID);
}

async function loadItems(zotero, itemIDs) {
    if (!Array.isArray(itemIDs) || !itemIDs.length) return [];
    const loaded = await zotero.Items.getAsync(itemIDs);
    if (Array.isArray(loaded)) return loaded.filter(Boolean);
    return Promise.all(itemIDs.map(itemID => zotero.Items.getAsync(itemID)))
        .then(items => items.filter(Boolean));
}

function paperTitle(item) {
    const field = safeField(item, 'title');
    if (field) return boundedString(field, MAX_TITLE_LENGTH);
    try {
        return boundedString(item.getDisplayTitle?.(), MAX_TITLE_LENGTH)
            || '';
    }
    catch {
        return '';
    }
}

function paperYear(item) {
    const explicitField = safeField(item, 'year');
    const explicit = Number(explicitField);
    if (explicitField
        && Number.isSafeInteger(explicit)
        && explicit >= 0
        && explicit <= 9_999) {
        return explicit;
    }
    const match = /(?:^|\D)((?:18|19|20)\d{2})(?:\D|$)/
        .exec(safeField(item, 'date'));
    return match ? Number(match[1]) : 0;
}

function safeField(item, name) {
    try {
        return boundedString(item?.getField?.(name), name === 'extra'
            ? 16 * 1_024
            : 4_096);
    }
    catch {
        return '';
    }
}

function safeAttachments(item) {
    try {
        const values = item?.getAttachments?.();
        return Array.isArray(values)
            ? values.slice(0, MAX_ATTACHMENTS).filter(value => (
                Number.isSafeInteger(value) || typeof value === 'string'
            ))
            : [];
    }
    catch {
        return [];
    }
}

function boundedString(value, maximum) {
    return typeof value === 'string' ? value.slice(0, maximum).trim() : '';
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

function parentRequiredError() {
    const error = new Error(
        'A parent bibliographic item is required for the citation graph'
    );
    error.code = 'CITATION_PARENT_REQUIRED';
    return error;
}
