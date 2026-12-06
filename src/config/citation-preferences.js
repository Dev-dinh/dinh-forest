export const SCOPUS_API_KEY_PREF = 'extensions.dinhtree.scopusApiKey';
export const SCOPUS_INST_TOKEN_PREF = 'extensions.dinhtree.scopusInstToken';
export const OPENALEX_API_KEY_PREF = 'extensions.dinhtree.openalexApiKey';
export const OPENALEX_EMAIL_PREF = 'extensions.dinhtree.openalexEmail';
export const S2_API_KEY_PREF = 'extensions.dinhtree.s2ApiKey';

export const LOCAL_OCR_ENABLED_PREF = 'extensions.mktero.localOcr.enabled';
export const LOCAL_OCR_URL_PREF = 'extensions.mktero.localOcr.url';
export const DEFAULT_LOCAL_OCR_URL = 'http://127.0.0.1:8765';
export const AUTO_FIND_FULL_TEXT_PREF = 'extensions.dinhtree.autoFindFullText';
export const CUSTOM_ACTIONS_TAGS_RULE_PREF = 'extensions.dinhtree.customActionsTagsRule';

const SCOPUS_KEY_SOURCES = Object.freeze([
    { source: 'dinhtree', pref: SCOPUS_API_KEY_PREF },
    { source: 'zotopsi', pref: 'extensions.zotero.zotopsi.scopusApiKey' },
    { source: 'lgfetcher', pref: 'extensions.lgfetcher.scopus.apiKey' },
]);

const OPENALEX_KEY_SOURCES = Object.freeze([
    { source: 'dinhtree', pref: OPENALEX_API_KEY_PREF },
    { source: 'literaturemap', pref: 'extensions.zotero.literaturemap.openalexApiKey' },
]);

const S2_KEY_SOURCES = Object.freeze([
    { source: 'dinhtree', pref: S2_API_KEY_PREF },
    { source: 'literaturemap', pref: 'extensions.zotero.literaturemap.semanticScholarApiKey' },
]);

function readPrefString(zotero, prefName) {
    try {
        const value = zotero?.Prefs?.get?.(prefName, true);
        return typeof value === 'string' ? value.trim() : '';
    }
    catch {
        return '';
    }
}

function readPrefBool(zotero, prefName, fallback = false) {
    try {
        const value = zotero?.Prefs?.get?.(prefName, true);
        return value === undefined || value === null ? fallback : Boolean(value);
    }
    catch {
        return fallback;
    }
}

function writePrefString(zotero, prefName, value) {
    const normalized = String(value ?? '').trim();
    try {
        zotero?.Prefs?.set?.(prefName, normalized, true);
    }
    catch {
        // Ignore unwritable preference errors in restricted test sandboxes.
    }
    return normalized;
}

function readFirstAvailable(zotero, sources) {
    for (const entry of sources) {
        const value = readPrefString(zotero, entry.pref);
        if (value) return { value, source: entry.source };
    }
    return { value: '', source: '' };
}

export function getScopusApiKey(zotero) {
    return readFirstAvailable(zotero, SCOPUS_KEY_SOURCES).value;
}

export function getScopusApiKeySource(zotero) {
    return readFirstAvailable(zotero, SCOPUS_KEY_SOURCES).source;
}

export function setScopusApiKey(zotero, value) {
    return writePrefString(zotero, SCOPUS_API_KEY_PREF, value);
}

export function getScopusInstToken(zotero) {
    return readPrefString(zotero, SCOPUS_INST_TOKEN_PREF);
}

export function setScopusInstToken(zotero, value) {
    return writePrefString(zotero, SCOPUS_INST_TOKEN_PREF, value);
}

export function getOpenAlexApiKey(zotero) {
    return readFirstAvailable(zotero, OPENALEX_KEY_SOURCES).value;
}

export function setOpenAlexApiKey(zotero, value) {
    return writePrefString(zotero, OPENALEX_API_KEY_PREF, value);
}

export function getOpenAlexEmail(zotero) {
    return readPrefString(zotero, OPENALEX_EMAIL_PREF);
}

export function setOpenAlexEmail(zotero, value) {
    return writePrefString(zotero, OPENALEX_EMAIL_PREF, value);
}

export function getS2ApiKey(zotero) {
    return readFirstAvailable(zotero, S2_KEY_SOURCES).value;
}

export function setS2ApiKey(zotero, value) {
    return writePrefString(zotero, S2_API_KEY_PREF, value);
}

export function getLocalOcrEnabled(zotero) {
    return readPrefBool(zotero, LOCAL_OCR_ENABLED_PREF, false);
}

export function setLocalOcrEnabled(zotero, enabled) {
    const normalized = Boolean(enabled);
    try {
        zotero?.Prefs?.set?.(LOCAL_OCR_ENABLED_PREF, normalized, true);
    }
    catch {}
    return normalized;
}

export function getLocalOcrUrl(zotero) {
    return readPrefString(zotero, LOCAL_OCR_URL_PREF) || DEFAULT_LOCAL_OCR_URL;
}

export function setLocalOcrUrl(zotero, value) {
    const cleaned = String(value ?? '').trim().replace(/\/+$/u, '') || DEFAULT_LOCAL_OCR_URL;
    try {
        zotero?.Prefs?.set?.(LOCAL_OCR_URL_PREF, cleaned, true);
    }
    catch {}
    return cleaned;
}

export function getAutoFindFullText(zotero) {
    return readPrefBool(zotero, AUTO_FIND_FULL_TEXT_PREF, true);
}

export function setAutoFindFullText(zotero, enabled) {
    const normalized = Boolean(enabled);
    try {
        zotero?.Prefs?.set?.(AUTO_FIND_FULL_TEXT_PREF, normalized, true);
    }
    catch {}
    return normalized;
}

export function getCustomActionsTagsRule(zotero) {
    return readPrefString(zotero, CUSTOM_ACTIONS_TAGS_RULE_PREF);
}

export function setCustomActionsTagsRule(zotero, ruleID) {
    return writePrefString(zotero, CUSTOM_ACTIONS_TAGS_RULE_PREF, ruleID);
}

export function getCitationProviderSettings(zotero) {
    const scopus = readFirstAvailable(zotero, SCOPUS_KEY_SOURCES);
    const openalex = readFirstAvailable(zotero, OPENALEX_KEY_SOURCES);
    const s2 = readFirstAvailable(zotero, S2_KEY_SOURCES);
    return {
        scopusApiKey: scopus.value,
        scopusKeySource: scopus.source,
        scopusInstToken: getScopusInstToken(zotero),
        openalexApiKey: openalex.value,
        openalexKeySource: openalex.source,
        openalexEmail: getOpenAlexEmail(zotero),
        s2ApiKey: s2.value,
        s2KeySource: s2.source,
        localOcrEnabled: getLocalOcrEnabled(zotero),
        localOcrBaseUrl: getLocalOcrUrl(zotero),
        autoFindFullText: getAutoFindFullText(zotero),
        customActionsTagsRule: getCustomActionsTagsRule(zotero),
    };
}
