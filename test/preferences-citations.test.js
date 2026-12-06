import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { createPreferencesController } from '../src/ui/preferences.js';
import { getCitationProviderSettings } from '../src/config/citation-preferences.js';

function createPrefsMock(initial = {}) {
    const store = new Map(Object.entries(initial));
    return {
        get(key) {
            return store.get(key);
        },
        set(key, value) {
            store.set(key, value);
        },
    };
}

test('citation preferences read ZotOpsi fallback Scopus key and save updates', async () => {
    const xhtml = await fs.readFile(new URL('../ui/preferences.xhtml', import.meta.url), 'utf8');
    const html = xhtml
        .replace(/<vbox\b/g, '<div')
        .replace(/<\/vbox>/g, '</div>')
        .replace(/<\/?html:/g, m => (m.startsWith('</') ? '</' : '<'));
    const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url: 'https://localhost/' });
    const zotero = {
        Prefs: createPrefsMock({
            'extensions.zotero.zotopsi.scopusApiKey': 'zotopsi-secret-key',
        }),
        logError: assert.fail,
    };

    const requests = [];
    const controller = createPreferencesController({
        document: dom.window.document,
        zotero,
        cache: {
            getStats: async () => ({ entries: 0, sizeBytes: 0 }),
            clear: async () => {},
        },
        accountFetch: async (url, init) => {
            requests.push({ url, headers: init?.headers || {} });
            return { ok: true, status: 200 };
        },
    });

    await controller.init();

    const doc = dom.window.document;
    const scopusInput = doc.getElementById('mktero-scopus-api-key');
    const scopusHint = doc.getElementById('mktero-scopus-detected');
    assert.equal(scopusInput.value, 'zotopsi-secret-key');
    assert.equal(scopusHint.hidden, false);
    assert.match(scopusHint.textContent, /ZotOpsi/);

    // Edit OpenAlex + S2 + Local OCR fields
    const oaKey = doc.getElementById('mktero-openalex-api-key');
    oaKey.value = 'oa-key-123';
    oaKey.dispatchEvent(new dom.window.Event('change'));

    const oaEmail = doc.getElementById('mktero-openalex-email');
    oaEmail.value = 'researcher@example.edu';
    oaEmail.dispatchEvent(new dom.window.Event('change'));

    const s2Key = doc.getElementById('mktero-s2-api-key');
    s2Key.value = 's2-key-456';
    s2Key.dispatchEvent(new dom.window.Event('change'));

    const settings = getCitationProviderSettings(zotero);
    assert.equal(settings.scopusApiKey, 'zotopsi-secret-key');
    assert.equal(settings.scopusKeySource, 'zotopsi');
    assert.equal(settings.openalexApiKey, 'oa-key-123');
    assert.equal(settings.openalexEmail, 'researcher@example.edu');
    assert.equal(settings.s2ApiKey, 's2-key-456');

    // Click Scopus Test button
    doc.getElementById('mktero-scopus-test').click();
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(requests.length, 1);
    assert.equal(requests[0].headers['X-ELS-APIKey'], 'zotopsi-secret-key');
    assert.match(doc.getElementById('mktero-scopus-status').textContent, /Connected \(200\)/);

    // Click OpenAlex Test button
    doc.getElementById('mktero-openalex-test').click();
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.match(requests[1].url, /api_key=oa-key-123/);
    assert.match(requests[1].url, /mailto=researcher%40example\.edu/);

    controller.destroy();
});
