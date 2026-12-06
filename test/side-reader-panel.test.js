import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createSideReaderPanel } from '../src/ui/side-reader-panel.js';
import { createCitationPopup } from '../src/editor/citation-popup.js';

function createDom() {
    return new JSDOM('<!doctype html><html><body><div id="mount"></div></body></html>', {
        pretendToBeVisual: true,
    });
}

test('side reader loads metadata early, renders markdown sections, handles no-PDF, and aborts stale loads', async () => {
    const dom = createDom();
    const { document } = dom.window;
    const mount = document.getElementById('mount');

    const calls = { closed: 0, fullTab: [], pdf: [], lib: [], retried: [] };
    let cleanedUp = false;
    const panel = createSideReaderPanel({
        document,
        onClose: () => { calls.closed += 1; },
        onOpenFullTab: m => calls.fullTab.push(m.itemID),
        onOpenPDF: m => calls.pdf.push(m.itemID),
        onShowInLibrary: m => calls.lib.push(m.itemID),
        onRetryPDF: m => calls.retried.push(m.itemID),
    });
    mount.appendChild(panel.element);

    let releaseFirst;
    const firstLoad = new Promise(resolve => { releaseFirst = resolve; });
    const firstPromise = panel.openMatch(
        { itemID: 101, title: 'First Paper', hasPDF: true },
        async (_match, { onMetadata }) => {
            onMetadata({ title: 'First Paper Loaded', year: '2024', creators: ['Nikiforos'] });
            await firstLoad;
            return {
                meta: { title: 'First Paper Loaded', hasPDF: true, attachmentID: 201 },
                markdown: '# First\n\nStale body',
                cleanup: () => { cleanedUp = true; },
            };
        }
    );

    const secondPromise = panel.openMatch(
        { itemID: 102, title: 'Second Paper', hasPDF: true },
        async () => ({
            meta: {
                title: 'Second Paper Full',
                creators: ['Kalecki'],
                year: '1971',
                venue: 'Cambridge',
                abstractNote: 'Markup pricing summary.',
                attachmentID: 202,
                hasPDF: true,
            },
            markdown: '# Intro\n\nBody paragraph.\n\n## Model\n\nMore details.\n\n![Fig](fig.png)',
            resolveImageURL: src => (src === 'fig.png' ? 'blob:fig-2' : null),
            cleanup: () => {},
        })
    );

    releaseFirst();
    await Promise.all([firstPromise, secondPromise]);

    assert.equal(cleanedUp, true);
    assert.equal(panel.element.querySelector('.mktero-side-reader-title').textContent, 'Second Paper Full');
    assert.match(panel.element.querySelector('.mktero-side-reader-abstract').textContent, /Markup pricing summary/u);
    const options = [...panel.element.querySelectorAll('.mktero-side-reader-section-select option')];
    assert.deepEqual(options.map(o => o.textContent), ['Intro', 'Model']);
    const img = panel.element.querySelector('.mktero-side-reader-body img');
    assert.equal(img?.getAttribute('src'), 'blob:fig-2');

    panel.element.querySelector('.mktero-side-reader-btn.is-primary').click();
    assert.deepEqual(calls.fullTab, [102]);

    await panel.openMatch(
        { itemID: 103, title: 'No PDF Paper', hasPDF: false },
        async () => ({
            meta: { title: 'No PDF Paper', hasPDF: false },
            markdown: '',
            cleanup: () => {},
        })
    );
    const retryBtn = panel.element.querySelector('.mktero-side-reader-status button');
    assert.ok(retryBtn);
    retryBtn.click();
    assert.deepEqual(calls.retried, [103]);

    panel.element.querySelector('.mktero-side-reader-close').click();
    assert.equal(calls.closed, 1);
    assert.equal(panel.getCurrentMatch(), null);
});

test('citation popup promotes Open Beside to primary and keeps Open in Tab secondary when wired', async () => {
    const dom = createDom();
    const { document } = dom.window;
    const mount = document.getElementById('mount');
    const anchor = document.createElement('button');
    anchor.getBoundingClientRect = () => ({ left: 10, right: 40, top: 10, bottom: 30, width: 30, height: 20 });
    mount.appendChild(anchor);

    const beside = [];
    const tabs = [];
    const popup = createCitationPopup(mount);
    popup.open({
        anchor,
        targets: [{ id: 'sdt-1', label: 'Kalecki (1971)', text: 'Kalecki (1971). Selected Essays.' }],
        onListReferenceLibraries: async () => ({
            libraries: [{ libraryID: 1, name: 'Personal', type: 'user', editable: true, filesEditable: true }],
            defaultLibraryID: 1,
        }),
        onGetReferenceStatus: async () => ({
            state: 'present',
            match: { itemID: 55, libraryID: 1, hasPDF: true },
        }),
        onOpenReferenceMatch: async match => tabs.push(match.itemID),
        onOpenReferenceBeside: async match => beside.push(match.itemID),
    });

    await new Promise(r => setTimeout(r, 20));
    const primary = mount.querySelector('.mktero-citation-popup-action');
    const secondary = mount.querySelector('.mktero-citation-secondary-action');
    assert.equal(primary.hidden, false);
    assert.equal(primary.textContent, 'Open Beside');
    assert.equal(secondary.hidden, false);
    assert.equal(secondary.textContent, 'Open in Tab');
    primary.click();
    await new Promise(r => setTimeout(r, 10));
    assert.deepEqual(beside, [55]);
});

test('side reader switches between Dinhtree and PDF page mode and offers Import & Link Related for external refs', async () => {
    const dom = createDom();
    const { document } = dom.window;
    const mount = document.getElementById('mount');
    const importedMatches = [];
    const renderCalls = [];

    const panel = createSideReaderPanel({
        document,
        onImport: async match => {
            importedMatches.push(match);
            return {
                state: 'imported',
                importedItemID: 888,
                match: { itemID: 888, title: match.title, hasPDF: false },
            };
        },
    });
    mount.appendChild(panel.element);

    await panel.openMatch(
        { itemID: 500, title: 'Dual Mode Paper', hasPDF: true },
        async () => ({
            meta: { title: 'Dual Mode Paper', hasPDF: true, attachmentID: 501 },
            markdown: '# Section 1\n\nRendered content',
            pageCount: 4,
            renderPDFPage: async (pageIndex, { scale }) => {
                renderCalls.push({ pageIndex, scale });
                return {
                    pageIndex,
                    numPages: 4,
                    dataURL: `data:image/png;base64,PAGE${pageIndex}`,
                };
            },
            cleanup: () => {},
        })
    );

    const modeSwitch = panel.element.querySelector('.mktero-side-reader-mode-switch');
    assert.equal(modeSwitch.hidden, false);
    const [dinhtreeBtn, pdfBtn] = modeSwitch.querySelectorAll('.mktero-side-reader-mode-btn');
    pdfBtn.click();
    await new Promise(r => setTimeout(r, 15));

    const img = panel.element.querySelector('.mktero-side-reader-pdf-page-img');
    assert.equal(img?.getAttribute('src'), 'data:image/png;base64,PAGE0');
    assert.equal(panel.element.querySelector('.mktero-side-reader-pdf-page-label').textContent, 'Page 1 of 4');

    const toolbarBtns = [...panel.element.querySelectorAll('.mktero-side-reader-pdf-toolbar button')];
    toolbarBtns[1].click(); // Next page
    await new Promise(r => setTimeout(r, 15));
    assert.equal(renderCalls.at(-1).pageIndex, 1);

    dinhtreeBtn.click();
    assert.equal(panel.element.querySelector('.mktero-side-reader-body').hidden, false);

    // Open external reference without local Zotero item -> shows Abstract + Import & Link Related
    await panel.openMatch(
        { title: 'External Unimported Study', doi: '10.1000/ext', abstract: 'Abstract from OpenAlex' },
        async () => ({
            meta: {
                title: 'External Unimported Study',
                doi: '10.1000/ext',
                abstractNote: 'Abstract from OpenAlex',
                hasPDF: false,
            },
            markdown: '',
            cleanup: () => {},
        })
    );
    const actions = [...panel.element.querySelectorAll('.mktero-side-reader-actions button')];
    const importAndLinkBtn = actions.find(b => b.textContent === 'Import & Link Related');
    assert.ok(importAndLinkBtn && !importAndLinkBtn.hidden);
    importAndLinkBtn.click();
    await new Promise(r => setTimeout(r, 15));
    assert.equal(importedMatches.length, 1);
    assert.equal(panel.getCurrentMatch().itemID, 888);
});
