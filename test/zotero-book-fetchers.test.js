import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

import {
    buildZLibrarySearchQuery,
    detectActionsTagsRules,
    detectBookFetchers,
    triggerActionsTagsRule,
    triggerLGFetcher,
    triggerZLibrary,
    triggerZoteroFindFullText,
} from '../src/platform/zotero-book-fetchers.js';

test('detectBookFetchers detects loaded Z-Library and LGFetcher plugins safely', () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="zlibrary-open-sidebar"></div><div id="lgfetcher-context-menu-item"></div></body></html>');
    const detected = detectBookFetchers({
        getMainWindow: () => dom.window,
    });
    assert.deepEqual(detected, { zlibrary: true, lgfetcher: true, any: true });
    assert.deepEqual(detectBookFetchers({ getMainWindow: () => null }), {
        zlibrary: false,
        lgfetcher: false,
        any: false,
    });
});

test('triggerLGFetcher selects item and dispatches command event on LGFetcher menuitem', async () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="lgfetcher-context-menu-item"></div></body></html>');
    let selectedID = null;
    let commanded = false;
    const menu = dom.window.document.getElementById('lgfetcher-context-menu-item');
    menu.addEventListener('command', () => { commanded = true; });

    dom.window.ZoteroPane = {
        async selectItem(id) { selectedID = id; },
    };
    const item = { id: 42 };
    const res = await triggerLGFetcher({
        zotero: {
            getMainWindow: () => dom.window,
            Items: { async getAsync(id) { return id === 42 ? item : null; } },
        },
        itemID: 42,
    });
    assert.equal(selectedID, 42);
    assert.equal(dom.window._lgFetcherContextSelection[0], item);
    assert.equal(commanded, true);
    assert.equal(res.provider, 'lgfetcher');
});

test('triggerZLibrary opens sidebar and prefers ISBN search query', async () => {
    assert.equal(buildZLibrarySearchQuery({
        isbn: '978-0-674-43000-6',
        title: 'Capital',
        authors: ['Thomas Piketty'],
    }), '9780674430006');
    assert.equal(buildZLibrarySearchQuery({
        title: 'The Great Transformation',
        authors: ['Karl Polanyi'],
    }), 'The Great Transformation Polanyi');

    const dom = new JSDOM('<!doctype html><html><body><div id="zlibrary-open-sidebar"></div><div id="zlibrary-search"><input type="text" /></div></body></html>');
    let opened = false;
    dom.window.document.getElementById('zlibrary-open-sidebar').addEventListener('command', () => {
        opened = true;
    });
    dom.window.ZoteroPane = { async selectItem() {} };
    const res = await triggerZLibrary({
        zotero: {
            getMainWindow: () => dom.window,
            ZLibraryZotero: {},
        },
        itemID: 77,
        isbn: '978-0-674-43000-6',
    });
    assert.equal(opened, true);
    assert.equal(res.query, '9780674430006');
});

test('triggerZoteroFindFullText triggers ZoteroPane.findFilesForSelectedItems when item lacks PDF', async () => {
    let foundCalled = false;
    let selected = null;
    const dom = new JSDOM('<!doctype html><html><body></body></html>');
    dom.window.ZoteroPane = {
        async selectItem(id) { selected = id; },
        async findFilesForSelectedItems() { foundCalled = true; },
    };
    const res = await triggerZoteroFindFullText({
        zotero: {
            getMainWindow: () => dom.window,
            Items: { async getAsync() { return { id: 91, getAttachments: () => [] }; } },
        },
        itemID: 91,
    });
    assert.equal(selected, 91);
    assert.equal(foundCalled, true);
    assert.equal(res.triggered, true);
});

test('detectActionsTagsRules reads user prefs and triggerActionsTagsRule fires item menu command', async () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="zotero-itemmenu"><menuitem label="Download via Custom Rule"></menuitem></div></body></html>');
    let executed = false;
    dom.window.document.querySelector('menuitem').addEventListener('command', () => { executed = true; });
    dom.window.ZoteroPane = { async selectItem() {} };

    const mockServices = {
        prefs: {
            getBranch() {
                return {
                    getChildList: () => ['rule_1'],
                    getStringPref: () => JSON.stringify({
                        name: 'Custom Sci PDF',
                        menu: 'Download via Custom Rule',
                        event: 0,
                        enabled: true,
                    }),
                };
            },
        },
    };

    const rules = detectActionsTagsRules({ getMainWindow: () => dom.window }, mockServices);
    assert.equal(rules.length, 1);
    assert.equal(rules[0].name, 'Custom Sci PDF');

    const res = await triggerActionsTagsRule({
        zotero: { getMainWindow: () => dom.window },
        ruleID: 'rule_1',
        itemID: 12,
        services: mockServices,
    });
    assert.equal(executed, true);
    assert.equal(res.ruleName, 'Custom Sci PDF');
});
