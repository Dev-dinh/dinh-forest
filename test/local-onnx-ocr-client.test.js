import test from 'node:test';
import assert from 'node:assert/strict';

import {
    DEFAULT_LOCAL_OCR_URL,
    createLocalOnnxOcrClient,
    readLocalOcrSettings,
    sanitizeRecognizedLatex,
    sanitizeRecognizedTableHTML,
} from '../src/pdf/local-onnx-ocr-client.js';

test('readLocalOcrSettings defaults disabled and validates loopback endpoints', () => {
    assert.deepEqual(readLocalOcrSettings({}), {
        enabled: false,
        endpoint: DEFAULT_LOCAL_OCR_URL,
    });
    const enabled = readLocalOcrSettings({
        Prefs: {
            get(key) {
                if (key === 'extensions.mktero.localOcr.enabled') return true;
                if (key === 'extensions.mktero.localOcr.url') return 'http://localhost:9999/';
                return undefined;
            },
        },
    });
    assert.deepEqual(enabled, {
        enabled: true,
        endpoint: 'http://localhost:9999',
    });

    const remoteRejected = readLocalOcrSettings({
        Prefs: {
            get(key) {
                if (key === 'extensions.mktero.localOcr.enabled') return true;
                if (key === 'extensions.mktero.localOcr.url') return 'https://evil.example.com';
                return undefined;
            },
        },
    });
    assert.equal(remoteRejected.endpoint, DEFAULT_LOCAL_OCR_URL);
});

test('disabled client performs zero network calls and returns null immediately', async () => {
    let called = 0;
    const client = createLocalOnnxOcrClient({
        enabled: false,
        fetchImpl: async () => {
            called += 1;
            return new Response('{}', { status: 200 });
        },
    });
    assert.equal(await client.checkHealth(), false);
    assert.equal(await client.recognizeEquationPNG(new Uint8Array([1, 2, 3])), null);
    assert.equal(await client.recognizeTablePNG(new Uint8Array([1, 2, 3])), null);
    assert.equal(called, 0);
});

test('caches health probe failure and recovers on forced recheck', async () => {
    let nowMs = 1_000;
    let healthCalls = 0;
    let online = false;
    const client = createLocalOnnxOcrClient({
        enabled: true,
        now: () => nowMs,
        fetchImpl: async url => {
            if (url.endsWith('/health')) {
                healthCalls += 1;
                if (!online) throw new Error('ECONNREFUSED');
                return new Response(JSON.stringify({ ok: true }), { status: 200 });
            }
            return new Response(JSON.stringify({ latex: 'x^2 + y^2' }), { status: 200 });
        },
    });

    assert.equal(await client.checkHealth(), false);
    assert.equal(await client.recognizeEquationPNG(new Uint8Array([1, 2, 3])), null);
    assert.equal(healthCalls, 1);

    online = true;
    nowMs += 31_000;
    assert.equal(
        await client.recognizeEquationPNG(new Uint8Array([1, 2, 3])),
        'x^2 + y^2'
    );
    assert.equal(healthCalls, 2);
});

test('recognizes equation LaTeX and sanitized table HTML while blocking XSS payloads', async () => {
    let mode = 'table-ok';
    const client = createLocalOnnxOcrClient({
        enabled: true,
        fetchImpl: async url => {
            if (url.endsWith('/health')) {
                return new Response(JSON.stringify({ ok: true }), { status: 200 });
            }
            if (url.endsWith('/ocr/equation')) {
                return new Response(JSON.stringify({ latex: '$$ \\alpha + \\beta $$' }), { status: 200 });
            }
            if (url.endsWith('/ocr/table')) {
                const html = mode === 'table-ok'
                    ? '<table><tr><th>A</th></tr><tr><td>1</td></tr></table>'
                    : '<table><tr><td onclick="alert(1)">bad</td></tr></table><script>x()</script>';
                return new Response(JSON.stringify({ html }), { status: 200 });
            }
            return new Response('{}', { status: 404 });
        },
    });

    assert.equal(
        await client.recognizeEquationPNG(new Uint8Array([1, 2, 3])),
        '\\alpha + \\beta'
    );
    assert.equal(
        await client.recognizeTablePNG(new Uint8Array([1, 2, 3])),
        '<table><tr><th>A</th></tr><tr><td>1</td></tr></table>'
    );
    mode = 'table-xss';
    assert.equal(await client.recognizeTablePNG(new Uint8Array([1, 2, 3])), null);
});

test('sanitizers strip delimiters and reject unsafe markup', () => {
    assert.equal(sanitizeRecognizedLatex('\\[ E = mc^2 \\]'), 'E = mc^2');
    assert.equal(sanitizeRecognizedLatex('   '), null);
    assert.equal(sanitizeRecognizedTableHTML('<div>not a table</div>'), null);
    assert.equal(
        sanitizeRecognizedTableHTML('<table><tr><td><a href="javascript:alert(1)">x</a></td></tr></table>'),
        null
    );
});
