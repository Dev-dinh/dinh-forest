import test from 'node:test';
import assert from 'node:assert/strict';
import {
    CONVERSION_PROVIDER_MINERU,
    CONVERSION_PROVIDER_MISTRAL,
    CONVERSION_PROVIDER_PREF,
    CONVERSION_PREFERENCE_MIGRATION_PREF,
    getConversionProvider,
    getMinerUApiKey,
    getMinerUCacheEnabled,
    getMinerUEndpoint,
    getMinerULocalApiBase,
    getMinerULocalApiKey,
    getMistralApiKey,
    MINERU_API_KEY_PREF,
    MINERU_CACHE_ENABLED_PREF,
    MINERU_ENDPOINT_PREF,
    MINERU_LOCAL_API_BASE_PREF,
    MINERU_LOCAL_API_KEY_PREF,
    MISTRAL_API_KEY_PREF,
    migrateLegacyConversionPreferences,
    normalizeConversionProvider,
    normalizeMinerUEndpoint,
    observeConversionProfile,
} from '../src/config/conversion-preferences.js';

test('normalizes conversion providers to the supported values', () => {
    assert.equal(
        normalizeConversionProvider(CONVERSION_PROVIDER_MINERU),
        CONVERSION_PROVIDER_MINERU
    );
    assert.equal(
        normalizeConversionProvider(` ${CONVERSION_PROVIDER_MISTRAL} `),
        CONVERSION_PROVIDER_MISTRAL
    );
    assert.equal(normalizeConversionProvider('unsupported'), 'mineru');
    assert.equal(normalizeConversionProvider(undefined), 'mineru');
});

test('reads the selected conversion provider from global Zotero preferences', () => {
    const calls = [];
    const zotero = {
        Prefs: {
            get(key, global) {
                calls.push({ key, global });
                return key === CONVERSION_PROVIDER_PREF ? 'mistral' : '';
            },
        },
    };

    assert.equal(getConversionProvider(zotero), 'mistral');
    assert.deepEqual(calls, [{ key: CONVERSION_PROVIDER_PREF, global: true }]);
    assert.equal(
        getConversionProvider({ Prefs: { get: () => 'unsupported' } }),
        'mineru'
    );
    assert.equal(
        getConversionProvider({ Prefs: { get: () => undefined } }),
        'mineru'
    );
});

test('migrates legacy conversion credentials once without deleting them', () => {
    const values = new Map([
        ['extensions.mktero.conversionProvider', 'mistral'],
        ['extensions.mktero.mineruApiKey', 'legacy-mineru'],
        ['extensions.mktero.mineruEndpoint', 'local'],
        ['extensions.mktero.mineruLocalApiBase', 'http://10.0.0.8:8000'],
        ['extensions.mktero.mineruLocalApiKey', 'legacy-local'],
        ['extensions.mktero.mistralApiKey', 'legacy-mistral'],
        ['extensions.mktero.cacheEnabled', false],
        [MINERU_API_KEY_PREF, ''],
        [MINERU_LOCAL_API_KEY_PREF, ''],
        [MISTRAL_API_KEY_PREF, ''],
        [CONVERSION_PREFERENCE_MIGRATION_PREF, 0],
    ]);
    const writes = [];
    const zotero = {
        Prefs: {
            get: key => values.get(key),
            set(key, value, global) {
                values.set(key, value);
                writes.push({ key, value, global });
            },
        },
    };

    assert.equal(migrateLegacyConversionPreferences(zotero), true);
    assert.equal(values.get(MINERU_API_KEY_PREF), 'legacy-mineru');
    assert.equal(values.get(MINERU_ENDPOINT_PREF), 'local');
    assert.equal(
        values.get(MINERU_LOCAL_API_BASE_PREF),
        'http://10.0.0.8:8000'
    );
    assert.equal(values.get(MINERU_LOCAL_API_KEY_PREF), 'legacy-local');
    assert.equal(values.get(MISTRAL_API_KEY_PREF), 'legacy-mistral');
    assert.equal(values.get(MINERU_CACHE_ENABLED_PREF), false);
    assert.equal(values.get(CONVERSION_PROVIDER_PREF), 'mistral');
    assert.equal(values.get(CONVERSION_PREFERENCE_MIGRATION_PREF), 1);
    assert.equal(values.get('extensions.mktero.mineruApiKey'), 'legacy-mineru');
    assert.equal(writes.every(write => write.global === true), true);

    writes.length = 0;
    assert.equal(migrateLegacyConversionPreferences(zotero), false);
    assert.deepEqual(writes, []);
});

test('keeps a dinhtree token and never migrates the hosted provider', () => {
    const values = new Map([
        ['extensions.mktero.conversionProvider', 'mktero'],
        ['extensions.mktero.mineruApiKey', 'legacy-mineru'],
        [MINERU_API_KEY_PREF, 'dinhtree-mineru'],
        [CONVERSION_PROVIDER_PREF, 'mineru'],
        [CONVERSION_PREFERENCE_MIGRATION_PREF, 0],
    ]);
    const zotero = {
        Prefs: {
            get: key => values.get(key),
            set: (key, value) => values.set(key, value),
        },
    };

    migrateLegacyConversionPreferences(zotero);

    assert.equal(values.get(MINERU_API_KEY_PREF), 'dinhtree-mineru');
    assert.equal(values.get(CONVERSION_PROVIDER_PREF), 'mineru');
});

test('refreshes Markdown readiness when the conversion profile changes', () => {
    const observers = [];
    const zotero = {
        Prefs: {
            registerObserver(pref, onChange, global) {
                const observer = { pref, onChange, global };
                observers.push(observer);
                return observer;
            },
            unregisterObserver(observer) {
                observer.removed = true;
            },
        },
    };
    const changes = [];
    const stop = observeConversionProfile(zotero, () => changes.push('changed'));

    assert.deepEqual(observers.map(observer => observer.pref), [
        CONVERSION_PROVIDER_PREF,
        MINERU_ENDPOINT_PREF,
    ]);
    assert.equal(observers.every(observer => observer.global === true), true);
    observers[0].onChange();
    observers[1].onChange('local');
    stop();

    assert.deepEqual(changes, ['changed', 'changed']);
    assert.equal(observers.every(observer => observer.removed === true), true);
    assert.equal(typeof observeConversionProfile({}, () => {}), 'function');
});

test('reads and trims independent MinerU and Mistral API keys', () => {
    const calls = [];
    const zotero = {
        Prefs: {
            get(key, global) {
                calls.push({ key, global });
                return key === MINERU_API_KEY_PREF
                    ? '  mineru-secret  '
                    : '  mistral-secret  ';
            },
        },
    };

    assert.equal(getMinerUApiKey(zotero), 'mineru-secret');
    assert.equal(getMistralApiKey(zotero), 'mistral-secret');
    assert.deepEqual(calls, [
        { key: MINERU_API_KEY_PREF, global: true },
        { key: MISTRAL_API_KEY_PREF, global: true },
    ]);
});

test('defaults cache reuse to enabled unless explicitly disabled', () => {
    const calls = [];
    const zotero = {
        Prefs: {
            get(key, global) {
                calls.push({ key, global });
                return false;
            },
        },
    };

    assert.equal(getMinerUCacheEnabled(zotero), false);
    assert.deepEqual(calls, [{ key: MINERU_CACHE_ENABLED_PREF, global: true }]);
    assert.equal(
        getMinerUCacheEnabled({ Prefs: { get: () => undefined } }),
        true
    );
});

test('keeps the MinerU local endpoint separate from the cloud token', () => {
    assert.equal(normalizeMinerUEndpoint('local'), 'local');
    assert.equal(normalizeMinerUEndpoint('unsupported'), 'cloud');
    const values = new Map([
        [MINERU_ENDPOINT_PREF, 'local'],
        [MINERU_LOCAL_API_BASE_PREF, ' http://10.0.0.8:8000 '],
        [MINERU_LOCAL_API_KEY_PREF, ' local-secret '],
    ]);
    const zotero = {
        Prefs: { get: key => values.get(key) },
    };

    assert.equal(getMinerUEndpoint(zotero), 'local');
    assert.equal(getMinerULocalApiBase(zotero), 'http://10.0.0.8:8000');
    assert.equal(getMinerULocalApiKey(zotero), 'local-secret');
    assert.equal(
        getMinerULocalApiBase({ Prefs: { get: () => '' } }),
        'http://127.0.0.1:8000'
    );
});
