import test from 'node:test';
import assert from 'node:assert/strict';
import {
    listZoteroCollections,
    saveGraphNodesToSubcollection,
    suggestSubcollectionName,
} from '../src/platform/zotero-collection-saver.js';

test('suggestSubcollectionName builds clean author-year summary names', () => {
    assert.equal(
        suggestSubcollectionName({
            seeds: [{ authors: ['Davis, L.'], year: 2026 }],
        }),
        'Davis (2026) — Citation Graph'
    );
    assert.equal(
        suggestSubcollectionName({
            seeds: [
                { authors: ['Davis, L.'], year: 2026 },
                { authors: ['Mark Konczal'], year: 2022 },
            ],
        }),
        'Davis (2026) + Konczal (2022)'
    );
});

test('listZoteroCollections builds indented hierarchy with Library Root', () => {
    const list = listZoteroCollections({
        Collections: {
            getByLibrary: () => [
                { id: 10, key: 'C10', name: 'Economics', parentID: null, libraryID: 1 },
                { id: 11, key: 'C11', name: 'Market Power', parentID: 10, libraryID: 1 },
            ],
        },
    }, 1);
    assert.equal(list[0].pathLabel, 'Library Root');
    assert.equal(list[1].pathLabel, 'Economics');
    assert.equal(list[1].depth, 1);
    assert.equal(list[2].pathLabel, 'Economics / Market Power');
    assert.equal(list[2].depth, 2);
});

test('saveGraphNodesToSubcollection creates subfolder, deduplicates existing, imports external & runs findFullText', async () => {
    const collections = [
        { id: 10, key: 'C10', name: 'Parent', parentID: null, libraryID: 1 },
    ];
    const items = new Map([
        [1, {
            id: 1,
            cols: [],
            getCollections() { return this.cols; },
            addToCollection(cid) { this.cols.push(cid); },
            async saveTx() {},
            getAttachments() { return [99]; },
        }],
        [200, {
            id: 200,
            cols: [],
            getCollections() { return this.cols; },
            addToCollection(cid) { this.cols.push(cid); },
            async saveTx() {},
            getAttachments() { return []; },
        }],
    ]);
    const fullTextCalls = [];
    const mockZotero = {
        Collections: { getByLibrary: () => collections },
        Collection: class {
            constructor({ name, libraryID, parentID = null }) {
                this.id = 999;
                this.key = 'NEW999';
                this.name = name;
                this.libraryID = libraryID;
                this.parentID = parentID;
            }
            async saveTx() { collections.push(this); }
        },
        Items: {
            async getAsync(id) { return items.get(id) || null; },
        },
    };

    const res = await saveGraphNodesToSubcollection({
        zotero: mockZotero,
        libraryID: 1,
        parentCollectionID: 10,
        subcollectionName: 'Davis + Konczal Graph',
        seeds: [{ id: '1:1', itemID: 1, isSeed: true }],
        nodes: [
            { id: '1:1', itemID: 1, isSeed: true },
            { id: 'ext:1', external: true, title: 'External Ref' },
        ],
        importMissing: true,
        runFindFullText: true,
        importPaper: async () => ({ importedItemID: 200, alreadyExisted: false }),
        findFullTextFn: async ({ itemID }) => { fullTextCalls.push(itemID); },
    });

    assert.equal(res.created, true);
    assert.equal(res.parentCollectionID, 10);
    assert.equal(res.collectionID, 999);
    assert.equal(res.addedExisting, 1);
    assert.equal(res.importedNew, 1);
    assert.equal(res.fullTextTriggered, 1);
    assert.deepEqual(fullTextCalls, [200]);
    assert.deepEqual(items.get(1).cols, [999]);
    assert.deepEqual(items.get(200).cols, [999]);
});
