import assert from 'node:assert/strict';
import test from 'node:test';

import {
    CitationGraphTabPresenter,
    GRAPH_TAB_SELECTED_ATTRIBUTE,
} from '../src/ui/citation-graph-tab-presenter.js';

function createFakeDomWindow() {
    const elements = [];
    const makeEl = tag => {
        const attrs = new Map();
        const children = [];
        return {
            tagName: tag,
            style: {},
            children,
            classList: {
                _set: new Set(),
                add(c) { this._set.add(c); },
                remove(c) { this._set.delete(c); },
                toggle(c, f) { if (f) this._set.add(c); else this._set.delete(c); },
            },
            setAttribute(k, v) { attrs.set(k, String(v)); },
            removeAttribute(k) { attrs.delete(k); },
            getAttribute(k) { return attrs.get(k) || null; },
            appendChild(c) { children.push(c); return c; },
            replaceChildren(...c) { children.length = 0; children.push(...c); },
        };
    };
    const rootEl = makeEl('html');
    const headEl = makeEl('head');
    const bodyEl = makeEl('body');
    const listeners = new Map();
    const document = {
        documentElement: rootEl,
        head: headEl,
        body: bodyEl,
        createElementNS: (_ns, tag) => {
            const el = makeEl(tag);
            elements.push(el);
            return el;
        },
        getElementById: () => null,
    };
    const tabMap = new Map();
    let selectedID = null;
    let nextTab = 1;
    const Zotero_Tabs = {
        get selectedID() { return selectedID; },
        add({ type, title, data, select, onClose }) {
            const id = `tab-${nextTab++}`;
            const container = makeEl('vbox');
            tabMap.set(id, { id, type, title, data, container, onClose });
            if (select) selectedID = id;
            return { id, container };
        },
        select(id) {
            selectedID = id;
            tabMap.get(id)?.container?.onTabSelectionChanged?.(true);
        },
        rename(id, title) {
            const tab = tabMap.get(id);
            if (tab) tab.title = title;
        },
        close(id) {
            const tab = tabMap.get(id);
            tabMap.delete(id);
            tab?.onClose?.();
        },
        _tabs: tabMap,
    };
    return {
        document,
        Zotero_Tabs,
        closed: false,
        focus() {},
        close() { this.closed = true; },
        addEventListener(type, fn) {
            listeners.set(type, fn);
        },
        _trigger(type) {
            listeners.get(type)?.();
        },
    };
}

test('CitationGraphTabPresenter opens a persistent Zotero tab that stays open on openPaper and closeForItem', async () => {
    const mainWin = createFakeDomWindow();
    const popWin = createFakeDomWindow();
    const createdViews = [];
    let openedPaper = null;

    const zotero = {
        getMainWindow: () => mainWin,
        logError: () => {},
    };
    const snapshot = {
        nodes: [{ id: '1:A', itemID: 1, title: 'Seed Paper', isSeed: true }],
        edges: [],
        status: 'complete',
    };
    const presenter = new CitationGraphTabPresenter({
        zotero,
        graph: {
            getLibraryGraph: async () => ({
                snapshot,
                completion: Promise.resolve(snapshot),
            }),
        },
        library: { openPaper: () => {} },
        onOpenPaper: node => { openedPaper = node; },
        createPopOutWindow: () => popWin,
        createView: opts => {
            const view = {
                opts,
                root: mainWin.document.createElementNS('', 'div'),
                rendered: [],
                destroyed: false,
                render(s) { this.rendered.push(s); },
                resize() {},
                captureUIState() { return { layoutMode: 'columns', campsMode: true }; },
                restoreUIState(st) { this.restored = st; },
                destroy() { this.destroyed = true; },
            };
            createdViews.push(view);
            return view;
        },
    });

    const session = presenter.open({ libraryID: 1, focusItemID: 1 });
    await session.refreshPromise;

    assert.equal(mainWin.Zotero_Tabs._tabs.size, 1);
    assert.equal(mainWin.document.documentElement.getAttribute(GRAPH_TAB_SELECTED_ATTRIBUTE), 'true');

    // Opening a paper or closing an item must NOT close the persistent graph tab
    createdViews[0].opts.onOpenPaper({ id: '1:A', itemID: 1 });
    assert.equal(openedPaper?.itemID, 1);
    presenter.closeForItem(1);
    assert.equal(session.closed, false);
    assert.equal(mainWin.Zotero_Tabs._tabs.size, 1);

    // Pop Out moves the graph into detached window and closes tab without killing session
    const win = await presenter.togglePopOut(session);
    assert.equal(win, popWin);
    assert.equal(mainWin.Zotero_Tabs._tabs.size, 0);
    assert.equal(Boolean(session.poppedWindow), true);
    assert.equal(createdViews[1].opts.isPoppedOut, true);
    assert.equal(createdViews[1].restored?.campsMode, true);

    // Dock back into tab
    await presenter.togglePopOut(session);
    assert.equal(mainWin.Zotero_Tabs._tabs.size, 1);
    assert.equal(session.poppedWindow, null);
    assert.equal(popWin.closed, true);

    presenter.dispose();
});
