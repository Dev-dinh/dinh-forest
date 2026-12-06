export const CONVERSION_PROVIDER_MINERU = 'mineru';
export const CONVERSION_PROVIDER_MISTRAL = 'mistral';
export const CONVERSION_PROVIDER_MKTERO = 'mktero';
export const MINERU_ENDPOINT_CLOUD = 'cloud';
export const MINERU_ENDPOINT_LOCAL = 'local';
export const DEFAULT_MINERU_LOCAL_API_BASE = 'http://127.0.0.1:8000';

export const CONVERSION_PROVIDER_PREF =
    'extensions.dinhtree.conversionProvider';
export const MINERU_API_KEY_PREF = 'extensions.dinhtree.mineruApiKey';
export const MINERU_ENDPOINT_PREF = 'extensions.dinhtree.mineruEndpoint';
export const MINERU_LOCAL_API_BASE_PREF =
    'extensions.dinhtree.mineruLocalApiBase';
export const MINERU_LOCAL_API_KEY_PREF =
    'extensions.dinhtree.mineruLocalApiKey';
export const MISTRAL_API_KEY_PREF = 'extensions.dinhtree.mistralApiKey';
export const MINERU_CACHE_ENABLED_PREF = 'extensions.dinhtree.cacheEnabled';
export const CONVERSION_PREFERENCE_MIGRATION_PREF =
    'extensions.dinhtree.conversionPreferenceMigration';

const CONVERSION_PREFERENCE_MIGRATION_VERSION = 1;
const LEGACY_CONVERSION_PREFERENCES = Object.freeze({
    provider: 'extensions.mktero.conversionProvider',
    mineruApiKey: 'extensions.mktero.mineruApiKey',
    mineruEndpoint: 'extensions.mktero.mineruEndpoint',
    mineruLocalApiBase: 'extensions.mktero.mineruLocalApiBase',
    mineruLocalApiKey: 'extensions.mktero.mineruLocalApiKey',
    mistralApiKey: 'extensions.mktero.mistralApiKey',
    cacheEnabled: 'extensions.mktero.cacheEnabled',
});

const SUPPORTED_MINERU_ENDPOINTS = new Set([
    MINERU_ENDPOINT_CLOUD,
    MINERU_ENDPOINT_LOCAL,
]);

const SUPPORTED_CONVERSION_PROVIDERS = new Set([
    CONVERSION_PROVIDER_MINERU,
    CONVERSION_PROVIDER_MISTRAL,
    CONVERSION_PROVIDER_MKTERO,
]);

export function normalizeConversionProvider(value) {
    const provider = String(value || '').trim();
    return SUPPORTED_CONVERSION_PROVIDERS.has(provider)
        ? provider
        : CONVERSION_PROVIDER_MINERU;
}

export function getConversionProvider(zotero) {
    return normalizeConversionProvider(
        zotero?.Prefs?.get?.(CONVERSION_PROVIDER_PREF, true)
    );
}

export function normalizeMinerUEndpoint(value) {
    const endpoint = String(value || '').trim();
    return SUPPORTED_MINERU_ENDPOINTS.has(endpoint)
        ? endpoint
        : MINERU_ENDPOINT_CLOUD;
}

export function getMinerUEndpoint(zotero) {
    return normalizeMinerUEndpoint(
        zotero?.Prefs?.get?.(MINERU_ENDPOINT_PREF, true)
    );
}

export function getMinerUApiKey(zotero) {
    return readPreferenceString(zotero, MINERU_API_KEY_PREF);
}

export function getMinerULocalApiKey(zotero) {
    return readPreferenceString(zotero, MINERU_LOCAL_API_KEY_PREF);
}

export function getMinerULocalApiBase(zotero) {
    const value = readPreferenceString(zotero, MINERU_LOCAL_API_BASE_PREF);
    return value || DEFAULT_MINERU_LOCAL_API_BASE;
}

export function getMistralApiKey(zotero) {
    return readPreferenceString(zotero, MISTRAL_API_KEY_PREF);
}

export function getMinerUCacheEnabled(zotero) {
    return zotero?.Prefs?.get?.(MINERU_CACHE_ENABLED_PREF, true) !== false;
}

export function migrateLegacyConversionPreferences(zotero) {
    const prefs = zotero?.Prefs;
    if (typeof prefs?.get !== 'function' || typeof prefs?.set !== 'function') {
        return false;
    }
    const migrated = Number(prefs.get(
        CONVERSION_PREFERENCE_MIGRATION_PREF,
        true
    ));
    if (Number.isFinite(migrated)
        && migrated >= CONVERSION_PREFERENCE_MIGRATION_VERSION) {
        return false;
    }

    copyStringPreference(prefs, {
        target: MINERU_API_KEY_PREF,
        legacy: LEGACY_CONVERSION_PREFERENCES.mineruApiKey,
    });
    copyStringPreference(prefs, {
        target: MINERU_LOCAL_API_KEY_PREF,
        legacy: LEGACY_CONVERSION_PREFERENCES.mineruLocalApiKey,
    });
    copyStringPreference(prefs, {
        target: MISTRAL_API_KEY_PREF,
        legacy: LEGACY_CONVERSION_PREFERENCES.mistralApiKey,
    });

    const legacyEndpoint = normalizeMinerUEndpoint(prefs.get(
        LEGACY_CONVERSION_PREFERENCES.mineruEndpoint,
        true
    ));
    if (legacyEndpoint !== MINERU_ENDPOINT_CLOUD) {
        prefs.set(MINERU_ENDPOINT_PREF, legacyEndpoint, true);
    }
    const legacyBase = String(prefs.get(
        LEGACY_CONVERSION_PREFERENCES.mineruLocalApiBase,
        true
    ) || '').trim();
    if (legacyBase && legacyBase !== DEFAULT_MINERU_LOCAL_API_BASE) {
        prefs.set(MINERU_LOCAL_API_BASE_PREF, legacyBase, true);
    }
    if (prefs.get(LEGACY_CONVERSION_PREFERENCES.cacheEnabled, true) === false) {
        prefs.set(MINERU_CACHE_ENABLED_PREF, false, true);
    }

    const legacyProvider = normalizeConversionProvider(prefs.get(
        LEGACY_CONVERSION_PREFERENCES.provider,
        true
    ));
    if (legacyProvider === CONVERSION_PROVIDER_MISTRAL) {
        prefs.set(CONVERSION_PROVIDER_PREF, legacyProvider, true);
    }
    prefs.set(
        CONVERSION_PREFERENCE_MIGRATION_PREF,
        CONVERSION_PREFERENCE_MIGRATION_VERSION,
        true
    );
    return true;
}

export function observeConversionProfile(zotero, onChange) {
    if (typeof onChange !== 'function') return () => {};
    const stops = [
        observePreference(zotero, CONVERSION_PROVIDER_PREF, onChange),
        observePreference(zotero, MINERU_ENDPOINT_PREF, onChange),
    ];
    return () => {
        for (const stop of stops) stop();
    };
}

function observePreference(zotero, pref, onChange) {
    if (typeof zotero?.Prefs?.registerObserver !== 'function') return () => {};
    const observer = zotero.Prefs.registerObserver(pref, onChange, true);
    return () => zotero.Prefs.unregisterObserver?.(observer);
}

function readPreferenceString(zotero, key) {
    return String(zotero?.Prefs?.get?.(key, true) || '').trim();
}

function copyStringPreference(prefs, { target, legacy }) {
    const current = String(prefs.get(target, true) || '').trim();
    if (current) return;
    const value = String(prefs.get(legacy, true) || '').trim();
    if (value) prefs.set(target, value, true);
}
