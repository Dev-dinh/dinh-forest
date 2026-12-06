import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import {
    MINERU_PREFERENCE_PANE_ID,
    registerMinerUPreferencesPane,
} from '../src/config/mineru-preferences.js';
import { registerItemContextMenu } from '../src/ui/item-context-menu.js';

test('uses a preference pane id that cannot collide with Mktero', async () => {
    let registered = null;
    const paneID = await registerMinerUPreferencesPane({
        zotero: {
            PreferencePanes: {
                register(options) {
                    registered = options;
                    return options.id;
                },
            },
        },
        pluginID: 'dinhtree@dev-dinh.local',
        rootURI: 'resource://dinhtree/',
    });

    assert.equal(MINERU_PREFERENCE_PANE_ID, 'dinhtree-preferences');
    assert.equal(paneID, 'dinhtree-preferences');
    assert.equal(registered.id, 'dinhtree-preferences');
    assert.equal(registered.pluginID, 'dinhtree@dev-dinh.local');
});

test('keeps Mktero context-menu entries while registering dinhtree entries', () => {
    const { document } = parseHTML([
        '<html><body>',
        '<div id="zotero-itemmenu">',
        '<menuitem id="mktero-read-as-markdown"></menuitem>',
        '<menuitem id="mktero-export-obsidian"></menuitem>',
        '<menuitem id="mktero-open-citation-graph"></menuitem>',
        '</div>',
        '</body></html>',
    ].join(''));
    document.createXULElement = tagName => document.createElement(tagName);
    const attachment = {
        id: 42,
        isPDFAttachment: () => true,
    };
    const window = {
        document,
        AbortController,
        ZoteroPane: { getSelectedItems: () => [attachment] },
    };

    const dispose = registerItemContextMenu({
        zotero: { Items: { get: () => null } },
        window,
        onOpen() {},
        onExport() {},
        hasMarkdown: () => true,
        onError: assert.fail,
    });
    document.getElementById('zotero-itemmenu').dispatchEvent(
        new document.defaultView.Event('popupshowing', { bubbles: true })
    );

    assert.ok(document.getElementById('mktero-read-as-markdown'));
    assert.ok(document.getElementById('mktero-export-obsidian'));
    assert.ok(document.getElementById('mktero-open-citation-graph'));
    assert.equal(document.getElementById('dinhtree-read-as-markdown').hidden, false);
    assert.equal(document.getElementById('dinhtree-export-selected').hidden, false);

    dispose();
    assert.equal(document.getElementById('dinhtree-read-as-markdown'), null);
    assert.equal(document.getElementById('dinhtree-export-selected'), null);
    assert.ok(document.getElementById('mktero-read-as-markdown'));
    assert.ok(document.getElementById('mktero-export-obsidian'));
});
