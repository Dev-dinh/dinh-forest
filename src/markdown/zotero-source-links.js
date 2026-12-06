const ITEM_KEY = /^[A-Z0-9]{8}$/;
const GROUP_ID = /^[1-9]\d*$/;

export function createZoteroOpenPDFURI({
    libraryType = 'user',
    groupID = '',
    attachmentKey,
    page,
}) {
    const key = normalizeItemKey(attachmentKey);
    const pageNumber = normalizePageNumber(page);
    const scope = libraryType === 'group'
        ? `groups/${normalizeGroupID(groupID)}`
        : 'library';
    return `zotero://open-pdf/${scope}/items/${key}?page=${pageNumber}`;
}

export function normalizeSDTRefPath(value) {
    if (!Array.isArray(value)
        || !value.length
        || value.length > 64
        || value.some(part => !Number.isSafeInteger(part) || part < 0)) {
        return null;
    }
    return [...value];
}

export function sdtRefBlockID(value) {
    const ref = normalizeSDTRefPath(value);
    return ref ? `sdt-${ref.join('-')}` : '';
}

export function obsidianSDTBlockLink(value, label) {
    const blockID = sdtRefBlockID(value);
    if (!blockID) return '';
    const text = escapeWikilinkLabel(label);
    return text ? `[[#^${blockID}|${text}]]` : `[[#^${blockID}]]`;
}

function normalizeItemKey(value) {
    const key = String(value ?? '').trim();
    if (!ITEM_KEY.test(key)) {
        throw new Error('PDF attachment key is invalid');
    }
    return key;
}

function normalizeGroupID(value) {
    const groupID = typeof value === 'string'
        ? value.trim()
        : String(value ?? '');
    if (!GROUP_ID.test(groupID)) {
        throw new Error('Zotero group library is unavailable');
    }
    return groupID;
}

function normalizePageNumber(value) {
    const page = Number(value);
    if (!Number.isSafeInteger(page) || page < 1 || page > 10_000_000) {
        throw new Error('PDF source page is invalid');
    }
    return page;
}

function escapeWikilinkLabel(value) {
    return String(value ?? '')
        .replace(/[\r\n]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/([|\[\]])/g, '\\$1');
}
