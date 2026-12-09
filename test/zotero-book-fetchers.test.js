import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

import {
    detectActionsTagsRules,
    detectBookFetchers,
    triggerActionsTagsRule,
    triggerZoteroFindFullText,
} from '../src/platform/zotero-book-fetchers.js';

test('detectBookFetchers returns inactive state in open-access edition', () => {
    const dom = new JSDOM('<!doctype html><html><body></body></html>');
    assert.deepEqual(detectBookFetchers({ getMainWindow: () => dom.window }), {
        any: false,
    });
    assert.deepEqual(detectBookFetchers({ getMainWindow: () => null }), {
        any: false,
    });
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
