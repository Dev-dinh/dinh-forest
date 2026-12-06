import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { translateMessage } from '../src/i18n/localization.js';
import { registerReaderToolbar } from '../src/ui/reader-toolbar.js';

function createDocument() {
    return {
        createElement(tagName) {
            const listeners = new Map();
            return {
                tagName,
                className: '',
                textContent: '',
                title: '',
                type: '',
                dataset: {},
                attributes: {},
                children: [],
                setAttribute(name, value) {
                    this.attributes[name] = String(value);
                },
                appendChild(child) {
                    this.children.push(child);
                    return child;
                },
                addEventListener(type, handler) {
                    listeners.set(type, handler);
                },
                click() {
                    listeners.get('click')?.();
                },
            };
        },
        createElementNS(_namespace, tagName) {
            return this.createElement(tagName);
        },
    };
}

test('adds an action to PDF reader toolbars and opens that reader item', async () => {
    let registered;
    const zotero = {
        Reader: {
            registerEventListener(type, handler, pluginID) {
                registered = { type, handler, pluginID };
            },
            unregisterEventListener() {},
        },
    };
    const opened = [];
    registerReaderToolbar({
        zotero,
        pluginID: 'mktero@example.com',
        onOpen: async reader => opened.push(reader.itemID),
    });
    const appended = [];
    const reader = { type: 'pdf', itemID: 42 };

    registered.handler({
        reader,
        doc: createDocument(),
        append: element => appended.push(element),
    });
    appended[0].click();
    await Promise.resolve();

    assert.equal(registered.type, 'renderToolbar');
    assert.equal(registered.pluginID, 'mktero@example.com');
    assert.equal(appended.length, 1);
    assert.equal(appended[0].textContent, '');
    assert.equal(appended[0].children[0].tagName, 'img');
    assert.match(
        appended[0].children[0].src || appended[0].children[0].attributes?.src || '',
        /^data:image\/png;base64,/u
    );
    assert.deepEqual(opened, [42]);
});

test('does not add a citation graph action to PDF reader toolbars', () => {
    let handler;
    const zotero = {
        Reader: {
            registerEventListener(_type, value) {
                handler = value;
            },
            unregisterEventListener() {},
        },
    };
    registerReaderToolbar({
        zotero,
        pluginID: 'mktero@example.com',
        onOpen: () => {},
        onOpenCitationGraph: () => {},
    });
    const appended = [];

    handler({
        reader: { type: 'pdf', itemID: 42 },
        doc: createDocument(),
        append: element => appended.push(element),
    });

    assert.equal(appended.length, 1);
    assert.equal(appended[0].className.includes('dinhtree-reader-button'), true);
    assert.equal(
        appended[0].className.includes('mktero-citation-graph-button'),
        false
    );
});

test('adds an accessible SDT export menu with Obsidian and Markdown actions', async () => {
    let handler;
    const zotero = {
        Reader: {
            registerEventListener(_type, value) {
                handler = value;
            },
            unregisterEventListener() {},
        },
    };
    const exported = [];
    registerReaderToolbar({
        zotero,
        pluginID: 'dinhtree@example.com',
        onOpen: () => {},
        onExportSDTObsidian: reader => exported.push(['obsidian', reader.itemID]),
        onExportSDTMarkdown: reader => exported.push(['markdown', reader.itemID]),
    });
    const { document } = parseHTML('<html><body></body></html>');
    const appended = [];
    handler({
        reader: { type: 'pdf', itemID: 42 },
        doc: document,
        append: element => appended.push(element),
    });
    assert.equal(appended.length, 2);
    const control = appended[1];
    const trigger = control.querySelector('.dinhtree-sdt-export-button');
    const menu = control.querySelector('[role="menu"]');
    const items = [...control.querySelectorAll('[role="menuitem"]')];
    assert.equal(trigger.getAttribute('aria-haspopup'), 'menu');
    assert.equal(menu.hidden, true);
    trigger.click();
    assert.equal(menu.hidden, false);
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    items[0].click();
    items[1].click();
    await Promise.resolve();
    assert.deepEqual(exported, [
        ['obsidian', 42],
        ['markdown', 42],
    ]);
});

test('synchronizes pending annotations when a PDF reader opens', async () => {
    let handler;
    const zotero = {
        Reader: {
            registerEventListener(_type, value) {
                handler = value;
            },
            unregisterEventListener() {},
        },
    };
    const ready = [];
    registerReaderToolbar({
        zotero,
        pluginID: 'mktero@example.com',
        onOpen: () => {},
        onPDFReaderAvailable: async reader => ready.push(reader.itemID),
    });
    const reader = { type: 'pdf', itemID: 42 };

    handler({
        reader,
        doc: createDocument(),
        append: () => {},
    });
    await Promise.resolve();
    await Promise.resolve();

    assert.deepEqual(ready, [42]);
});

test('routes deferred synchronization errors through the toolbar handler', async () => {
    let handler;
    const zotero = {
        Reader: {
            registerEventListener(_type, value) {
                handler = value;
            },
            unregisterEventListener() {},
        },
    };
    const errors = [];
    const reader = { type: 'pdf', itemID: 42 };
    registerReaderToolbar({
        zotero,
        pluginID: 'mktero@example.com',
        onOpen: () => {},
        onPDFReaderAvailable: async () => {
            throw new Error('Could not load pending annotations');
        },
        onError: (error, failedReader) => {
            errors.push({ message: error.message, failedReader });
        },
    });

    handler({
        reader,
        doc: createDocument(),
        append: () => {},
    });
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(errors, [{
        message: 'Could not load pending annotations',
        failedReader: reader,
    }]);
});

test('synchronizes an open PDF even before its toolbar document exists', async () => {
    let handler;
    const reader = { type: 'pdf', itemID: 42 };
    const zotero = {
        Reader: {
            _readers: [reader],
            registerEventListener(_type, value) {
                handler = value;
            },
            unregisterEventListener() {},
        },
    };
    const opened = [];
    registerReaderToolbar({
        zotero,
        pluginID: 'mktero@example.com',
        onOpen: () => {},
        onPDFReaderAvailable: openReader => opened.push(openReader.itemID),
    });
    await Promise.resolve();
    await Promise.resolve();

    assert.deepEqual(opened, [42]);

    handler({
        reader,
        doc: createDocument(),
        append: () => {},
    });
    await Promise.resolve();
    await Promise.resolve();

    assert.deepEqual(opened, [42, 42]);
});

test('localizes the reader toolbar action', () => {
    let handler;
    const zotero = {
        Reader: {
            registerEventListener(_type, value) {
                handler = value;
            },
            unregisterEventListener() {},
        },
    };
    registerReaderToolbar({
        zotero,
        pluginID: 'mktero@example.com',
        onOpen: () => {},
        translate: (key, variables) => translateMessage('zh-CN', key, variables),
    });
    const appended = [];

    handler({
        reader: { type: 'pdf', itemID: 42 },
        doc: createDocument(),
        append: element => appended.push(element),
    });

    assert.equal(appended[0].title, '以 Markdown 打开');
    assert.equal(appended[0].attributes['aria-label'], '以 Markdown 打开 PDF');
});

test('does not add the action to non-PDF readers', () => {
    let handler;
    const zotero = {
        Reader: {
            registerEventListener(_type, value) {
                handler = value;
            },
            unregisterEventListener() {},
        },
    };
    const ready = [];
    registerReaderToolbar({
        zotero,
        pluginID: 'mktero@example.com',
        onOpen: async () => {},
        onPDFReaderAvailable: reader => ready.push(reader.itemID),
    });
    const appended = [];

    handler({
        reader: { type: 'epub', itemID: 42 },
        doc: createDocument(),
        append: element => appended.push(element),
    });

    assert.deepEqual(appended, []);
    assert.deepEqual(ready, []);
});

test('uses Zotero plugin cleanup instead of the broken 9.0 listener unregister API', () => {
    let unregisterCalls = 0;
    const zotero = {
        version: '9.0.6',
        Reader: {
            registerEventListener() {},
            unregisterEventListener() {
                unregisterCalls++;
            },
        },
    };

    const dispose = registerReaderToolbar({
        zotero,
        pluginID: 'mktero@example.com',
        onOpen: async () => {},
    });
    dispose();

    assert.equal(unregisterCalls, 0);
});

test('cancels a queued PDF availability notification during cleanup', async () => {
    const reader = { type: 'pdf', itemID: 42 };
    const zotero = {
        Reader: {
            _readers: [reader],
            registerEventListener() {},
            unregisterEventListener() {},
        },
    };
    const available = [];
    const dispose = registerReaderToolbar({
        zotero,
        pluginID: 'mktero@example.com',
        onOpen: () => {},
        onPDFReaderAvailable: openReader => {
            available.push(openReader.itemID);
        },
    });

    dispose();
    await Promise.resolve();
    await Promise.resolve();

    assert.deepEqual(available, []);
});

test('adds and removes the toolbar action without restarting Zotero', async () => {
    const { document } = parseHTML([
        '<html><body>',
        '<div class="toolbar"><div class="end">',
        '<div class="custom-sections"></div>',
        '</div></div>',
        '</body></html>',
    ].join(''));
    const reader = {
        type: 'pdf',
        itemID: 42,
        _iframeWindow: { document },
    };
    const cleanedPluginIDs = [];
    let toolbarHandler;
    const zotero = {
        version: '9.0.6',
        Reader: {
            _readers: [reader],
            registerEventListener(_type, handler) {
                toolbarHandler = handler;
            },
            _unregisterEventListenerByPluginID(pluginID) {
                cleanedPluginIDs.push(pluginID);
            },
        },
    };
    const dispose = registerReaderToolbar({
        zotero,
        pluginID: 'mktero@example.com',
        onOpen: async () => {},
    });
    await Promise.resolve();
    await Promise.resolve();

    assert.ok(document.querySelector('.dinhtree-reader-button'));
    assert.equal(document.querySelector('.mktero-citation-graph-button'), null);
    toolbarHandler({
        reader,
        doc: document,
        append: element => document.querySelector('.custom-sections').append(element),
    });
    assert.equal(document.querySelectorAll('.dinhtree-reader-button').length, 1);
    dispose();
    assert.equal(document.querySelector('.dinhtree-reader-button'), null);
    toolbarHandler({
        reader,
        doc: document,
        append: element => document.querySelector('.custom-sections').append(element),
    });
    assert.equal(document.querySelector('.dinhtree-reader-button'), null);
    assert.deepEqual(cleanedPluginIDs, ['mktero@example.com']);
});

test('synchronizes and cleans up PDF readers across Zotero windows', async () => {
    const documents = [1, 2].map(() => parseHTML([
        '<html><body>',
        '<div class="toolbar"><div class="end">',
        '<div class="custom-sections"></div>',
        '</div></div>',
        '</body></html>',
    ].join('')).document);
    const readers = documents.map((document, index) => ({
        type: 'pdf',
        itemID: 42 + index,
        _iframeWindow: { document },
    }));
    let toolbarHandler;
    const zotero = {
        version: '9.0.6',
        Reader: {
            _readers: readers,
            registerEventListener(_type, handler) {
                toolbarHandler = handler;
            },
            _unregisterEventListenerByPluginID() {},
        },
    };
    const synchronized = [];
    const dispose = registerReaderToolbar({
        zotero,
        pluginID: 'mktero@example.com',
        onOpen: () => {},
        onPDFReaderAvailable: reader => synchronized.push(reader.itemID),
    });
    await Promise.resolve();
    await Promise.resolve();

    assert.deepEqual(synchronized, [42, 43]);
    for (const document of documents) {
        assert.ok(document.querySelector('.dinhtree-reader-button'));
    }

    dispose();
    for (const document of documents) {
        assert.equal(document.querySelector('.dinhtree-reader-button'), null);
    }
    toolbarHandler({
        reader: readers[0],
        doc: documents[0],
        append: () => {},
    });
    await Promise.resolve();

    assert.deepEqual(synchronized, [42, 43]);
});

test('replaces a stale toolbar action during a hot plugin update', () => {
    const { document } = parseHTML([
        '<html><body>',
        '<div class="toolbar"><div class="end">',
        '<div class="custom-sections"><div class="section">',
        '<button id="stale" class="dinhtree-reader-button">MD</button>',
        '</div></div>',
        '</div></div>',
        '</body></html>',
    ].join(''));
    const staleButton = document.querySelector('#stale');
    const zotero = {
        version: '9.0.6',
        Reader: {
            _readers: [{
                type: 'pdf',
                itemID: 42,
                _iframeWindow: { document },
            }],
            registerEventListener() {},
            _unregisterEventListenerByPluginID() {},
        },
    };

    const dispose = registerReaderToolbar({
        zotero,
        pluginID: 'mktero@example.com',
        onOpen: async () => {},
    });
    const currentButton = document.querySelector('.dinhtree-reader-button');

    assert.notEqual(currentButton, staleButton);
    assert.equal(staleButton.isConnected, false);
    dispose();
});

test('offers a PDF selection jump only when Markdown is already readable', async () => {
    const listeners = new Map();
    const zotero = {
        Reader: {
            registerEventListener(type, handler) {
                listeners.set(type, handler);
            },
            unregisterEventListener(type) {
                listeners.delete(type);
            },
        },
    };
    const opened = [];
    const dispose = registerReaderToolbar({
        zotero,
        pluginID: 'mktero@example.com',
        onOpen: () => {},
        isMarkdownReady: reader => reader.itemID === 42,
        onOpenSelection: async (reader, annotation) => {
            opened.push([reader.itemID, annotation.position.pageIndex]);
        },
    });
    const ready = [];
    const unread = [];
    listeners.get('renderTextSelectionPopup')({
        reader: { type: 'pdf', itemID: 42 },
        doc: createDocument(),
        params: { annotation: selectionAnnotation() },
        append: element => ready.push(element),
    });
    listeners.get('renderTextSelectionPopup')({
        reader: { type: 'pdf', itemID: 7 },
        doc: createDocument(),
        params: { annotation: selectionAnnotation() },
        append: element => unread.push(element),
    });
    ready[0].click();
    await Promise.resolve();

    assert.equal(ready.length, 1);
    assert.equal(ready[0].textContent, 'Open in Markdown');
    assert.deepEqual(opened, [[42, 0]]);
    assert.deepEqual(unread, []);
    dispose();
    assert.equal(listeners.has('renderTextSelectionPopup'), false);
    assert.equal(listeners.has('renderToolbar'), false);
});

test('reports an unreliable PDF selection without leaving the reader popup', async () => {
    let handler;
    const zotero = {
        Reader: {
            registerEventListener(type, value) {
                if (type === 'renderTextSelectionPopup') handler = value;
            },
            unregisterEventListener() {},
        },
    };
    const notices = [];
    registerReaderToolbar({
        zotero,
        pluginID: 'mktero@example.com',
        onOpen: () => {},
        isMarkdownReady: () => true,
        onOpenSelection: async (_reader, _annotation, report) => {
            report('No reliable paragraph');
        },
        onSelectionUnresolved: message => notices.push(message),
    });
    const appended = [];
    handler({
        reader: { type: 'pdf', itemID: 42 },
        doc: createDocument(),
        params: { annotation: selectionAnnotation() },
        append: element => appended.push(element),
    });
    appended[0].click();
    await Promise.resolve();

    assert.equal(appended[0].textContent, 'No reliable paragraph');
    assert.equal(appended[0].disabled, true);
    assert.deepEqual(notices, []);
});

function selectionAnnotation() {
    return {
        position: {
            pageIndex: 0,
            rects: [[0, 0, 10, 10]],
        },
    };
}

test('moves a PDF selection popup off the selected caption until cleanup', async () => {
    const { document } = parseHTML(
        '<html><body><div id="view"></div></body></html>'
    );
    const view = {
        left: 220,
        top: 90,
        right: 980,
        bottom: 820,
        width: 760,
        height: 730,
    };
    const parent = document.querySelector('#view');
    parent.getBoundingClientRect = () => view;
    const popup = document.createElement('div');
    popup.className = 'selection-popup view-popup page-popup-left-center';
    popup.style.transform = 'translate(700px, 524px)';
    popup.getBoundingClientRect = () => {
        const match = /translate\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px\s*\)/.exec(
            popup.style.transform
        );
        const left = Number(match[1]);
        const top = Number(match[2]);
        return {
            left,
            top,
            right: left + 198,
            bottom: top + 76,
            width: 198,
            height: 76,
        };
    };
    parent.append(popup);
    const iframeWindow = {
        frameElement: {
            clientWidth: view.width,
            clientHeight: view.height,
            getBoundingClientRect: () => view,
        },
        getSelection: () => ({
            isCollapsed: false,
            rangeCount: 1,
            getRangeAt: () => ({
                getClientRects: () => [
                    { left: 20, top: 410, right: 720, bottom: 428 },
                    { left: 20, top: 430, right: 720, bottom: 448 },
                    { left: 20, top: 450, right: 680, bottom: 468 },
                    { left: 20, top: 470, right: 640, bottom: 488 },
                ],
            }),
        }),
        addEventListener() {},
        removeEventListener() {},
    };
    const reader = {
        type: 'pdf',
        itemID: 42,
        _iframeWindow: { document },
        _internalReader: { _primaryView: { _iframeWindow: iframeWindow } },
    };
    const openErrors = [];
    const dispose = registerReaderToolbar({
        zotero: {
            Reader: {
                _readers: [reader],
                registerEventListener() {},
                unregisterEventListener() {},
            },
        },
        pluginID: 'mktero@example.com',
        onOpen: () => {},
        onError: error => openErrors.push(error),
    });
    await Promise.resolve();
    await Promise.resolve();

    const moved = popup.getBoundingClientRect();
    assert.equal(moved.top >= 578 || moved.bottom <= 500, true);
    assert.deepEqual(openErrors, []);
    const settled = popup.style.transform;
    dispose();
    popup.style.transform = 'translate(700px, 524px)';
    document.body.dispatchEvent(new document.defaultView.Event('scroll'));
    await Promise.resolve();
    assert.equal(popup.style.transform, 'translate(700px, 524px)');
    assert.notEqual(settled, 'translate(700px, 524px)');
});

test('renders dinhtree Lenin icon button alongside an existing mktero button', () => {
    const { document } = parseHTML([
        '<html><body>',
        '<div class="toolbar"><div class="end">',
        '<div class="custom-sections"><div class="section">',
        '<button class="toolbar-button mktero-markdown-button">M</button>',
        '</div></div>',
        '</div></div>',
        '</body></html>',
    ].join(''));
    let handler;
    const zotero = {
        Reader: {
            registerEventListener(type, fn) {
                if (type === 'renderToolbar') handler = fn;
            },
            unregisterEventListener() {},
        },
    };
    const dispose = registerReaderToolbar({
        zotero,
        pluginID: 'dinhtree@dev-dinh.local',
        onOpen: () => {},
    });
    const appended = [];
    handler({
        reader: { type: 'pdf', itemID: 99 },
        doc: document,
        append: element => appended.push(element),
    });
    assert.ok(document.querySelector('.mktero-markdown-button'));
    const leninButton = appended.find(el => el.classList.contains('dinhtree-reader-button'));
    assert.ok(leninButton);
    const img = leninButton.querySelector('img');
    assert.ok(img);
    assert.match(img.getAttribute('src') || '', /^data:image\/png;base64,/u);
    dispose();
});

test('self-heals missing dinhtree button on tab select without disturbing Mktero buttons', async () => {
    const { document } = parseHTML([
        '<html><body>',
        '<div class="toolbar"><div class="end">',
        '<div class="custom-sections">',
        '<div class="section"><button class="toolbar-button mktero-markdown-button">M+</button></div>',
        '<div class="section"><button class="toolbar-button mktero-citation-graph-button">G</button></div>',
        '</div>',
        '</div></div>',
        '</body></html>',
    ].join(''));
    const readers = [];
    const observers = new Map();
    let nextObsId = 1;
    const zotero = {
        version: '10.0.9',
        Reader: {
            _readers: readers,
            registerEventListener() {},
            unregisterEventListener() {},
        },
        Notifier: {
            registerObserver(observer, types) {
                const id = nextObsId++;
                observers.set(id, { observer, types });
                return id;
            },
            unregisterObserver(id) {
                observers.delete(id);
            },
        },
    };
    const dispose = registerReaderToolbar({
        zotero,
        pluginID: 'dinhtree@dev-dinh.local',
        onOpen: () => {},
    });

    // Simulate a restored PDF tab whose renderToolbar event was skipped/aborted
    readers.push({
        type: 'pdf',
        itemID: 123,
        _iframeWindow: { document },
    });
    assert.equal(document.querySelector('.dinhtree-reader-button'), null);

    // Tab selection triggers self-healing injection alongside Mktero buttons
    for (const { observer } of observers.values()) {
        observer.notify('select', 'tab', ['tab-restored-123']);
    }
    assert.equal(document.querySelectorAll('.dinhtree-reader-button').length, 1);
    assert.equal(document.querySelectorAll('.mktero-markdown-button').length, 1);
    assert.equal(document.querySelectorAll('.mktero-citation-graph-button').length, 1);

    // Repeated tab selects never duplicate dinhtree button or touch Mktero buttons
    for (const { observer } of observers.values()) {
        observer.notify('select', 'tab', ['tab-restored-123']);
    }
    assert.equal(document.querySelectorAll('.dinhtree-reader-button').length, 1);
    assert.equal(document.querySelectorAll('.mktero-markdown-button').length, 1);
    assert.equal(document.querySelectorAll('.mktero-citation-graph-button').length, 1);

    // Disposing dinhtree removes ONLY dinhtree button and preserves Mktero buttons
    dispose();
    assert.equal(document.querySelector('.dinhtree-reader-button'), null);
    assert.equal(document.querySelectorAll('.mktero-markdown-button').length, 1);
    assert.equal(document.querySelectorAll('.mktero-citation-graph-button').length, 1);
    assert.equal(observers.size, 0);
});

test('survives Gecko dead-object wrappers from closed PDF tabs without breaking subsequent PDF toolbars or Mktero', () => {
    const first = parseHTML([
        '<html><body>',
        '<div class="toolbar"><div class="end"><div class="custom-sections"></div></div></div>',
        '</body></html>',
    ].join('')).document;
    const second = parseHTML([
        '<html><body>',
        '<div class="toolbar"><div class="end"><div class="custom-sections"></div></div></div>',
        '</body></html>',
    ].join('')).document;
    let dead = false;
    const firstProxy = new Proxy(first, {
        get(target, prop, receiver) {
            if (dead) throw new TypeError("can't access dead object");
            const value = Reflect.get(target, prop, target);
            return typeof value === 'function' ? value.bind(target) : value;
        },
    });
    let dinhtreeHandler;
    let mkteroCalledOnSecond = false;
    const listeners = [];
    const zotero = {
        version: '10.0.9',
        Reader: {
            _readers: [],
            registerEventListener(type, fn) {
                if (type === 'renderToolbar') {
                    dinhtreeHandler = fn;
                    listeners.push(fn);
                }
            },
            unregisterEventListener() {},
        },
    };
    const dispose = registerReaderToolbar({
        zotero,
        pluginID: 'dinhtree@dev-dinh.local',
        onOpen: () => {},
    });
    // Register a downstream listener (like Mktero) right after dinhtree in Zotero's try/catch-less loop
    listeners.push(({ doc, append }) => {
        mkteroCalledOnSecond = true;
        const btn = doc.createElement('button');
        btn.className = 'toolbar-button mktero-markdown-button';
        append(btn);
    });

    // Open PDF tab #1
    dinhtreeHandler({
        reader: { type: 'pdf', itemID: 10 },
        doc: firstProxy,
        append: el => first.querySelector('.custom-sections').append(el),
    });
    assert.equal(first.querySelectorAll('.dinhtree-reader-button').length, 1);

    // Close PDF tab #1 -> Gecko turns firstProxy into a dead wrapper!
    dead = true;

    // Open PDF tab #2 -> Zotero dispatches all renderToolbar listeners sequentially with NO try/catch
    for (const fn of listeners) {
        fn({
            reader: { type: 'pdf', itemID: 20 },
            doc: second,
            append: el => second.querySelector('.custom-sections').append(el),
        });
    }
    assert.equal(second.querySelectorAll('.dinhtree-reader-button').length, 1);
    assert.equal(second.querySelectorAll('.mktero-markdown-button').length, 1);
    assert.equal(mkteroCalledOnSecond, true);

    dispose();
});
