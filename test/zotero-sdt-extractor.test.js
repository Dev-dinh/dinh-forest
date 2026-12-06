import test from 'node:test';
import assert from 'node:assert/strict';

import {
    ZOTERO_SDT_PARSER_PROFILE_ID,
    ZoteroSDTExtractor,
} from '../src/extractors/zotero-extractor.js';

function structure() {
    return {
        schemaVersion: '1.2.0',
        metadata: { processor: { type: 'pdf' } },
        catalog: {
            outline: [],
            pages: [{ label: '1', viewRect: [0, 0, 100, 200] }],
        },
        content: [{
            type: 'paragraph',
            content: [{ text: 'Mapped SDT paragraph.' }],
            anchor: { pageRects: [[0, 10, 20, 90, 40]] },
        }],
    };
}

function runtime({ reader = { materialize: async () => structure() } } = {}) {
    const parent = {
        libraryID: 1,
        getDisplayTitle: () => 'SDT Paper',
    };
    return {
        Items: {
            getAsync: async () => ({
                key: 'ABCD1234',
                parentItem: parent,
                isPDFAttachment: () => true,
            }),
        },
        Libraries: { get: () => ({ libraryType: 'user' }) },
        SDT: { getReader: async () => reader },
    };
}

test('extracts a ready Markdown document with exact SDT PDF source regions', async () => {
    const result = await new ZoteroSDTExtractor(runtime()).extract(42);

    assert.equal(result.kind, 'markdown');
    assert.equal(result.title, 'SDT Paper');
    assert.equal(result.provider, 'zotero-sdt');
    assert.equal(result.parserProfile, ZOTERO_SDT_PARSER_PROFILE_ID);
    assert.equal(result.totalPages, 1);
    assert.match(result.markdown, /Mapped SDT paragraph/u);
    assert.deepEqual(result.sourceMap[0].locations, [{
        pageIndex: 0,
        bbox: [100, 800, 900, 900],
    }]);
});

test('reports an unavailable SDT pack without calling a conversion provider', async () => {
    await assert.rejects(
        new ZoteroSDTExtractor(runtime({ reader: null })).extract(42),
        error => error.code === 'SDT_CONTENT_UNAVAILABLE'
    );
});

test('stops an SDT reader request when its tab is cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
        new ZoteroSDTExtractor(runtime()).extract(42, {
            signal: controller.signal,
        }),
        error => error.name === 'AbortError'
    );
});

test('renders SDT figureRequests into PNG assets and restores fallback when missing', async () => {
    const customStructure = {
        schemaVersion: '1.0.0',
        metadata: { processor: { type: 'pdf', version: 1 } },
        catalog: {
            outline: [],
            pages: [{ viewRect: [0, 0, 100, 100], rotation: 0, label: '1' }],
        },
        content: [
            { type: 'image', content: [], anchor: { pageRects: [[0, 10, 20, 90, 80]] } },
            { type: 'math', content: [{ text: 'E = mc^2' }], anchor: { pageRects: [[0, 10, 10, 50, 20]] } },
        ],
    };
    const extractor = new ZoteroSDTExtractor(runtime({
        reader: { materialize: async () => customStructure },
    }), {
        renderFigures: async (_item, requests) => {
            assert.equal(requests.length, 2);
            return [{
                path: requests[0].path,
                mimeType: 'image/png',
                data: new Uint8Array([137, 80, 78, 71]),
            }];
        },
    });
    const doc = await extractor.extract(42);
    assert.equal(doc.assets.length, 1);
    assert.equal(doc.assets[0].path, 'images/sdt-0.png');
    assert.match(doc.markdown, /!\[Figure\]\(images\/sdt-0\.png\)/u);
    assert.doesNotMatch(doc.markdown, /images\/sdt-1\.png/u);
    assert.match(doc.markdown, /\$\$\nE = mc\^2\n\$\$/u);
});
