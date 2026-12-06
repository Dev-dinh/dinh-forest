import test from 'node:test';
import assert from 'node:assert/strict';

import {
    createZoteroSDTSource,
    isPDFSDTStructure,
} from '../src/platform/zotero-sdt-source.js';

function structure() {
    return {
        schemaVersion: '1.2.0',
        metadata: { processor: { type: 'pdf' } },
        catalog: { outline: [], pages: [] },
        content: [],
    };
}

test('loads the semantic SDT model and exposes crop and DOM enrichment', async () => {
    const model = structure();
    const cloned = { querySelectorAll: () => [] };
    const crop = { render: async () => 'blob:test' };
    const source = createZoteroSDTSource({ zoteroVersion: '10.0.9' });
    const result = await source.load({
        type: 'pdf',
        _internalReader: {
            getSDTReader: async () => ({ materialize: async () => model }),
            _primaryView: {
                createSDTBlockCropProvider: value => {
                    assert.equal(value, model);
                    return ref => ref[0] === 3 ? [crop] : [];
                },
            },
            _primarySDTView: {
                _iframeDocument: {
                    getElementById: id => id === 'sdt-content'
                        ? { cloneNode: () => cloned }
                        : null,
                },
            },
        },
    });
    assert.equal(result.mode, 'model');
    assert.equal(result.structure, model);
    assert.equal(result.dom, cloned);
    assert.deepEqual(result.getBlockCrops([3]), [crop]);
});

test('uses a cloned DOM fallback only for compatible Zotero 10.0 builds', async () => {
    let cloneCount = 0;
    const content = {
        cloneNode() {
            cloneCount++;
            return { querySelectorAll: () => [] };
        },
    };
    const reader = {
        type: 'pdf',
        _internalReader: {
            getSDTReader: async () => null,
            _primarySDTView: {
                _iframeDocument: { getElementById: () => content },
            },
        },
    };
    const result = await createZoteroSDTSource({
        zoteroVersion: '10.0.9',
    }).load(reader);
    assert.equal(result.mode, 'dom');
    assert.equal(cloneCount, 1);
    await assert.rejects(
        createZoteroSDTSource({ zoteroVersion: '11.0' }).load(reader),
        error => error.code === 'SDT_CONTENT_UNAVAILABLE'
    );
});

test('aborts before or during SDT loading', async () => {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(createZoteroSDTSource().load({
        type: 'pdf',
        _internalReader: {},
    }, { signal: controller.signal }), error => error.name === 'AbortError');
});

test('validates semantic PDF SDT structures', () => {
    assert.equal(isPDFSDTStructure(structure()), true);
    assert.equal(isPDFSDTStructure({ ...structure(), schemaVersion: '2.0.0' }), false);
    assert.equal(isPDFSDTStructure({
        ...structure(),
        metadata: { processor: { type: 'epub' } },
    }), false);
});
