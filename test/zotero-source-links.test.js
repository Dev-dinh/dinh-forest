import test from 'node:test';
import assert from 'node:assert/strict';

import {
    createZoteroOpenPDFURI,
    normalizeSDTRefPath,
    obsidianSDTBlockLink,
    sdtRefBlockID,
} from '../src/markdown/zotero-source-links.js';

test('creates personal and group-library Zotero PDF links', () => {
    assert.equal(createZoteroOpenPDFURI({
        attachmentKey: 'ABCD1234',
        page: 7,
    }), 'zotero://open-pdf/library/items/ABCD1234?page=7');
    assert.equal(createZoteroOpenPDFURI({
        libraryType: 'group',
        groupID: 31415,
        attachmentKey: 'EFGH5678',
        page: 11,
    }), 'zotero://open-pdf/groups/31415/items/EFGH5678?page=11');
});

test('rejects unsafe Zotero PDF link components', () => {
    assert.throws(() => createZoteroOpenPDFURI({
        attachmentKey: 'BAD\nKEY!',
        page: 1,
    }), /attachment key/u);
    assert.throws(() => createZoteroOpenPDFURI({
        libraryType: 'group',
        groupID: '1/../../2',
        attachmentKey: 'ABCD1234',
        page: 1,
    }), /group library/u);
    assert.throws(() => createZoteroOpenPDFURI({
        attachmentKey: 'ABCD1234',
        page: 0,
    }), /source page/u);
});

test('maps SDT ref paths to stable Obsidian block identifiers', () => {
    assert.deepEqual(normalizeSDTRefPath([4, 2, 1]), [4, 2, 1]);
    assert.equal(sdtRefBlockID([4, 2, 1]), 'sdt-4-2-1');
    assert.equal(
        obsidianSDTBlockLink([4, 2, 1], 'Figure [2] | source'),
        '[[#^sdt-4-2-1|Figure \\[2\\] \\| source]]'
    );
});

test('rejects malformed SDT ref paths without throwing', () => {
    for (const value of [null, [], [-1], [1.5], ['1'], [0, Number.NaN]]) {
        assert.equal(normalizeSDTRefPath(value), null);
        assert.equal(sdtRefBlockID(value), '');
        assert.equal(obsidianSDTBlockLink(value, 'bad'), '');
    }
});
