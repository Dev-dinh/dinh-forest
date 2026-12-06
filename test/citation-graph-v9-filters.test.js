import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { createCitationGraphView } from '../src/ui/citation-graph-window.js';

const GRAPH_STYLES = readFileSync(
    new URL('../ui/citation-graph.css', import.meta.url),
    'utf8'
);

function createMultiSeedSnapshot() {
    return {
        libraryID: 1,
        libraryName: 'My Library',
        seedNodeIDs: ['1:S1', '1:S2'],
        nodes: [
            {
                id: '1:S1',
                itemID: 1,
                title: 'Seed One',
                authors: ['Davis, L.'],
                year: 2026,
                isSeed: true,
                role: 'seed',
                inDegree: 1,
                outDegree: 2,
                degree: 3,
                hasPDF: true,
            },
            {
                id: '1:S2',
                itemID: 2,
                title: 'Seed Two',
                authors: ['Konczal, M.'],
                year: 2022,
                isSeed: true,
                role: 'seed',
                inDegree: 1,
                outDegree: 1,
                degree: 2,
                hasPDF: true,
            },
            {
                id: '1:R1',
                itemID: 10,
                title: 'Shared Local Ref',
                year: 2020,
                external: false,
                local: true,
                role: 'reference',
                overlapKind: 'shared-reference',
                seedOverlapCount: 2,
                sources: ['openalex', 'pdf'],
                doi: '10.1000/r1',
                degree: 2,
                inDegree: 2,
                outDegree: 0,
                hasPDF: true,
            },
            {
                id: 'ext:doi:10.1000/r2',
                itemID: null,
                title: 'External Only Ref of S1',
                year: 2019,
                external: true,
                local: false,
                role: 'reference',
                sources: ['pdf'],
                degree: 1,
                inDegree: 1,
                outDegree: 0,
            },
            {
                id: 'ext:doi:10.1000/c1',
                itemID: null,
                title: 'Shared Cited-By Paper',
                year: 2027,
                external: true,
                local: false,
                role: 'citation',
                overlapKind: 'shared-cited-by',
                seedOverlapCount: 2,
                sources: ['openalex'],
                doi: '10.1000/c1',
                degree: 2,
                inDegree: 0,
                outDegree: 2,
            },
        ],
        edges: [
            { source: '1:S1', target: '1:R1' },
            { source: '1:S2', target: '1:R1' },
            { source: '1:S1', target: 'ext:doi:10.1000/r2' },
            { source: 'ext:doi:10.1000/c1', target: '1:S1' },
            { source: 'ext:doi:10.1000/c1', target: '1:S2' },
            { source: '1:R1', target: 'ext:doi:10.1000/r2', crossEdge: true },
        ],
        selectedItemID: 1,
        status: 'complete',
        progress: { completed: 0, total: 0, failed: 0 },
        warnings: [],
    };
}

function makeView(extra = {}) {
    const { document, window } = parseHTML('<html><body></body></html>');
    window.HTMLCanvasElement.prototype.getContext = () => ({
        setTransform() {},
        clearRect() {},
        save() {},
        restore() {},
        translate() {},
        scale() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        stroke() {},
        fill() {},
        arc() {},
        fillText() {},
        strokeText() {},
        measureText: text => ({ width: String(text || '').length * 6 }),
    });
    const view = createCitationGraphView({
        document,
        stylesheetText: GRAPH_STYLES,
        measure: () => ({ width: 900, height: 600 }),
        requestAnimationFrame: () => 1,
        cancelAnimationFrame: () => {},
        createSimulation: () => ({ on() { return this; }, stop() {} }),
        ...extra,
    });
    document.body.appendChild(view.root);
    return { view, root: view.root.shadowRoot };
}

test('v9 zero-select filter pills, counts, overlap slices, solo seed & clear year work cleanly', () => {
    const { view, root } = makeView();
    view.render(createMultiSeedSnapshot());

    assert.equal(root.querySelectorAll('select').length, 0);

    const refsBtn = root.querySelector('button[data-dir-toggle="refs"]');
    const citedBtn = root.querySelector('button[data-dir-toggle="cited-by"]');
    assert.match(refsBtn.textContent, /2/);
    assert.match(citedBtn.textContent, /1/);

    // Toggle Refs off -> only Cited By + Seeds remain
    refsBtn.click();
    assert.equal(refsBtn.getAttribute('aria-pressed'), 'false');
    const afterRefsOff = view.visibleNodes().map(n => n.id);
    assert.ok(afterRefsOff.includes('ext:doi:10.1000/c1'));
    assert.ok(!afterRefsOff.includes('1:R1'));
    assert.ok(!afterRefsOff.includes('ext:doi:10.1000/r2'));

    // Toggle Refs back on & test In Library locality pill
    refsBtn.click();
    const localBtn = root.querySelector('button[data-locality="local"]');
    assert.match(localBtn.textContent, /\(1\)/);
    localBtn.click();
    assert.equal(localBtn.getAttribute('aria-pressed'), 'true');
    const localIDs = view.visibleNodes().map(n => n.id);
    assert.ok(localIDs.includes('1:R1'));
    assert.ok(!localIDs.includes('ext:doi:10.1000/c1'));

    root.querySelector('button[data-locality="all"]').click();

    // Test clickable overlap filter pill (Shared Cited-By)
    const sharedCitesPillBefore = root.querySelector('button[data-overlap-filter="shared-cited-by"]');
    assert.match(sharedCitesPillBefore.textContent, /^Shared Cited-By \(1\)$/);
    sharedCitesPillBefore.click();
    assert.equal(root.querySelector('button[data-overlap-filter="shared-cited-by"]').getAttribute('aria-pressed'), 'true');
    const onlyCites = view.visibleNodes().filter(n => !n.isSeed).map(n => n.id);
    assert.deepEqual(onlyCites, ['ext:doi:10.1000/c1']);
    root.querySelector('button[data-overlap-filter="shared-cited-by"]').click();

    // Test clickable seed solo isolation
    root.querySelector('button[data-seed-solo-id="1:S2"]').click();
    assert.equal(root.querySelector('button[data-seed-solo-id="1:S2"]').getAttribute('aria-pressed'), 'true');
    const s2Only = view.visibleNodes().map(n => n.id);
    assert.ok(!s2Only.includes('ext:doi:10.1000/r2'));
    assert.ok(s2Only.includes('1:R1'));

    // Test HUD pills (Library + PDF)
    const subbarText = root.querySelector('.citation-graph-providers-bar').textContent;
    assert.match(subbarText, /Library: 1\/3 \(33%\)/);
    assert.match(subbarText, /PDF: 1\/2 \(50%\)/);

    // Test Year Clear button
    view.graphFilters.yearFrom = '2020';
    view.filtersChanged();
    assert.equal(view.yearClearBtn.hidden, false);
    view.yearClearBtn.click();
    assert.equal(view.graphFilters.yearFrom, '');
    assert.equal(view.yearClearBtn.hidden, true);

    view.destroy();
});

test('v9 Save to Zotero modal lists collections with zero select elements and submits', async () => {
    let savedPayload = null;
    const { view, root } = makeView({
        onListCollections: async () => [
            { id: null, pathLabel: 'Library Root', depth: 0 },
            { id: 55, name: 'Macro', pathLabel: 'Macro', depth: 1 },
        ],
        onSaveToCollection: async payload => {
            savedPayload = payload;
            return {
                collectionName: payload.subcollectionName,
                addedExisting: 2,
                importedNew: 1,
            };
        },
    });
    view.render(createMultiSeedSnapshot());

    const saveBtn = root.querySelector('button[data-action="save-to-zotero"]');
    assert.ok(saveBtn);
    saveBtn.click();
    await new Promise(r => setTimeout(r, 10));

    assert.equal(root.querySelectorAll('select').length, 0);
    const modal = root.querySelector('.citation-graph-modal');
    assert.ok(modal);
    const nameInput = modal.querySelector('.citation-graph-modal-input');
    assert.match(nameInput.value, /Davis \(2026\) \+ Konczal \(2022\)/);

    const macroCol = [...modal.querySelectorAll('.citation-graph-col-option')]
        .find(b => b.textContent === 'Macro');
    assert.ok(macroCol);
    macroCol.click();

    const confirm = modal.querySelector('button[data-action="confirm-save-subcollection"]');
    confirm.click();
    await new Promise(r => setTimeout(r, 10));

    assert.equal(savedPayload.parentCollectionID, 55);
    assert.match(savedPayload.subcollectionName, /Davis \(2026\)/);
    assert.equal(root.querySelector('.citation-graph-modal'), null);

    view.destroy();
});

test('Open Beside Zotero-style dock left/right, PDF toggle, and clean close restores full canvas width', async () => {
    let measureCalls = 0;
    let simulatedWidth = 1000;
    const { view, root } = makeView({
        measure: () => {
            measureCalls += 1;
            return { width: simulatedWidth, height: 600 };
        },
        onLoadSideReader: async () => ({
            meta: { title: 'Prices & Profit', abstractNote: 'Test abstract.' },
            markdown: '# Heading\n\nBody paragraph.',
            pageCount: 2,
            renderPDFPage: async page => `data:image/png;base64,PAGE_${page}`,
            cleanup: () => {},
        }),
    });
    view.render(createMultiSeedSnapshot());
    assert.equal(view.cssWidth, 1000);

    // Open Beside defaults to right-docked and hides details pane so graph is not crushed into 3 columns
    simulatedWidth = 560;
    const besideBtn = root.querySelector('button[data-action="open-beside"]');
    assert.ok(besideBtn);
    besideBtn.click();
    await new Promise(r => setTimeout(r, 20));

    assert.equal(view.sideDrawer.hidden, false);
    assert.equal(view.sideResizer.hidden, false);
    assert.equal(view.details.hidden, true);
    assert.ok(view.content.classList.contains('has-side-drawer'));
    assert.ok(view.content.classList.contains('is-side-right'));
    assert.equal(view.cssWidth, 560);

    // Toggle Dock Left: shows details on right and docks reader on left
    const dockLeftBtn = view.sideDrawer.querySelector('button[data-dock="left"]');
    assert.ok(dockLeftBtn);
    dockLeftBtn.click();
    assert.ok(view.content.classList.contains('is-side-left'));
    assert.equal(view.details.hidden, false);

    // Switch to PDF mode and verify page render
    const pdfBtn = [...view.sideDrawer.querySelectorAll('.citation-graph-side-mode-btn')]
        .find(b => b.textContent === 'PDF');
    assert.ok(pdfBtn);
    pdfBtn.click();
    await new Promise(r => setTimeout(r, 20));
    const img = view.sideDrawer.querySelector('.citation-graph-side-pdf-img');
    assert.ok(img);
    assert.equal(img.src, 'data:image/png;base64,PAGE_0');

    // Close Side Reader: hides drawer + resizer, restores details, and re-measures canvas back to full 1000px
    simulatedWidth = 1000;
    const callsBeforeClose = measureCalls;
    const closeBtn = view.sideDrawer.querySelector('.citation-graph-drawer-close');
    assert.ok(closeBtn);
    closeBtn.click();
    await new Promise(r => setTimeout(r, 30));

    assert.equal(view.sideDrawer.hidden, true);
    assert.equal(view.sideResizer.hidden, true);
    assert.equal(view.details.hidden, false);
    assert.equal(view.content.classList.contains('has-side-drawer'), false);
    assert.equal(view.content.classList.contains('is-side-left'), false);
    assert.equal(view.content.classList.contains('is-side-right'), false);
    assert.ok(measureCalls > callsBeforeClose);
    assert.equal(view.cssWidth, 1000);

    view.destroy();
});

test('Shared Only (N) count badge stays synced with overlap pills and supports 3-seed multi-tag overlapKinds', () => {
    const { view, root } = makeView();
    const snap = createMultiSeedSnapshot();
    snap.nodes.push({
        id: '1:S3',
        itemID: 30,
        title: 'Third Seed',
        authors: ['Author C'],
        year: '2024',
        isSeed: true,
        local: true,
        external: false,
        sources: ['openalex'],
    });
    snap.seedNodeIDs.push('1:S3');
    // Make 1:R1 both a bridge and a shared-reference across 3 seeds
    const r1 = snap.nodes.find(n => n.id === '1:R1');
    r1.overlapKind = 'bridge';
    r1.overlapKinds = ['bridge', 'shared-reference'];
    r1.seedOverlapCount = 3;
    r1.refBySeedIDs = ['1:S1', '1:S2'];
    r1.citesSeedIDs = ['1:S3'];
    view.render(snap);

    assert.equal(view.sharedOnlyFilter.textContent, 'Shared Only (2)');
    assert.match(root.querySelector('button[data-overlap-filter="shared-reference"]').textContent, /Shared Refs \(1\)/);
    assert.match(root.querySelector('button[data-overlap-filter="bridge"]').textContent, /Bridges \(1\)/);

    // Clicking Shared Refs includes the multi-tagged 1:R1 node
    root.querySelector('button[data-overlap-filter="shared-reference"]').click();
    assert.ok(view.visibleNodes().some(n => n.id === '1:R1'));

    // Clicking Shared Only clears overlapKind pill and shows all 2 overlap nodes
    view.sharedOnlyFilter.click();
    assert.equal(view.graphFilters.overlapKind, '');
    assert.equal(view.sharedOnly, true);
    assert.equal(view.sharedOnlyFilter.getAttribute('aria-pressed'), 'true');
    const sharedVisible = view.visibleNodes().filter(n => !n.isSeed).map(n => n.id).sort();
    assert.deepEqual(sharedVisible, ['1:R1', 'ext:doi:10.1000/c1']);

    // Clicking Bridges clears Shared Only cleanly and includes multi-tagged 1:R1
    root.querySelector('button[data-overlap-filter="bridge"]').click();
    assert.equal(view.sharedOnly, false);
    assert.equal(view.sharedOnlyFilter.getAttribute('aria-pressed'), 'false');
    assert.deepEqual(view.visibleNodes().filter(n => !n.isSeed).map(n => n.id), ['1:R1']);

    view.destroy();
});

test('Vertical Reading Stack keeps multiple papers open without re-fetching and toolbar ◧/◨ toggles work', async () => {
    const loads = [];
    const { view, root } = makeView({
        onLoadSideReader: async match => {
            loads.push(match.itemID || match.title);
            return {
                meta: { title: match.title, abstractNote: `Abstract for ${match.title}` },
                markdown: `# ${match.title}\n\nBody text.`,
                pageCount: match.itemID === 1 ? 2 : 0,
                renderPDFPage: match.itemID === 1 ? async page => `data:image/png;base64,P${page}` : null,
                cleanup: () => {},
            };
        },
    });
    view.render(createMultiSeedSnapshot());

    // Open Seed 1 (1:S1) and Seed 2 (1:S2) into the Vertical Reading Stack
    await view.openEmbeddedSideReader(view.nodeByID.get('1:S1'));
    await new Promise(r => setTimeout(r, 10));
    await view.openEmbeddedSideReader(view.nodeByID.get('1:S2'));
    await new Promise(r => setTimeout(r, 10));

    assert.equal(loads.length, 2);
    assert.equal(view.sideReaderStack.length, 2);
    const stackRows = [...view.sideDrawer.querySelectorAll('.citation-graph-side-stack-row')];
    assert.equal(stackRows.length, 2);
    // Paper without PDF (1:S2) hides modeGroup
    assert.equal(view.sideDrawer.querySelector('.citation-graph-side-mode-group').hidden, true);

    // Click 1:S1 in stack: switches instantaneously WITHOUT calling onLoadSideReader again!
    view.sideDrawer.querySelector('button[data-stack-select-id="1:S1"]').click();
    assert.equal(loads.length, 2);
    assert.equal(view.activeSideStackID, '1:S1');
    assert.equal(view.sideDrawer.querySelector('.citation-graph-side-mode-group').hidden, false);

    // Remove 1:S1 from stack: automatically switches to 1:S2
    view.sideDrawer.querySelector('button[data-stack-remove-id="1:S1"]').click();
    assert.equal(view.sideReaderStack.length, 1);
    assert.equal(view.activeSideStackID, '1:S2');

    // Toolbar ◧ toggles Side Reader closed (keeping stack) and reopens it
    const leftToggle = root.querySelector('button[data-action="toggle-side-reader"]');
    const rightToggle = root.querySelector('button[data-action="toggle-details-sidebar"]');
    assert.ok(leftToggle && rightToggle);
    leftToggle.click();
    assert.equal(view.sideDrawer.hidden, true);
    assert.equal(view.sideReaderStack.length, 1);

    // Toolbar ◨ collapses Details sidebar for 100% full-screen graph
    rightToggle.click();
    assert.equal(view.details.hidden, true);
    assert.equal(rightToggle.getAttribute('aria-pressed'), 'false');

    // Reopen Details via ◨ and Side Reader via ◧
    rightToggle.click();
    assert.equal(view.details.hidden, false);
    leftToggle.click();
    assert.equal(view.sideDrawer.hidden, false);
    assert.equal(view.activeSideStackID, '1:S2');

    view.destroy();
});

test('Open PDF opens inline in Side Reader PDF mode without jumping tabs, and rescues external Zotero matches', async () => {
    const renderedPages = [];
    const openedDinhtree = [];
    const openedPDF = [];
    const { view, root } = makeView({
        onOpenPaper: async node => { openedDinhtree.push(node.id); },
        onOpenPDF: async node => { openedPDF.push(node.id); },
        onLoadSideReader: async match => {
            if (match.externalEntry?.id === 'ext:doi:10.1000/c1') {
                return {
                    meta: { title: match.title, hasPDF: true, attachmentID: 991 },
                    markdown: '',
                    pageCount: 4,
                    resolvedItemID: 401,
                    resolvedLibraryID: 1,
                    renderPDFPage: async page => {
                        renderedPages.push(page);
                        return `data:image/png;base64,PAGE_${page}`;
                    },
                    cleanup: () => {},
                };
            }
            return {
                meta: { title: match.title, hasPDF: true, attachmentID: 551 },
                markdown: '# Seed 1\n\nBody text.',
                pageCount: 3,
                renderPDFPage: async page => {
                    renderedPages.push(page);
                    return `data:image/png;base64,SEED_${page}`;
                },
                cleanup: () => {},
            };
        },
    });
    const snap = createMultiSeedSnapshot();
    view.render(snap);

    // Clicking Open PDF on local paper (1:S1) opens Side Reader inline directly in PDF mode (0-based page 0), NOT in a new tab!
    const detailsOpenPdfBtn = root.querySelector('button[data-action="open-pdf"]');
    assert.ok(detailsOpenPdfBtn);
    detailsOpenPdfBtn.click();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(view.sideDrawer.hidden, false);
    assert.deepEqual(renderedPages, [0]);
    assert.deepEqual(openedPDF, []);
    const seedImg = view.sideDrawer.querySelector('.citation-graph-side-pdf-img');
    assert.equal(seedImg?.src, 'data:image/png;base64,SEED_0');

    // Now test external Zotero rescue in Side Reader
    const extNode = view.nodeByID.get('ext:doi:10.1000/c1');
    assert.equal(extNode.external, true);
    await view.openEmbeddedSideReader(extNode);
    await new Promise(r => setTimeout(r, 20));

    assert.equal(extNode.external, false);
    assert.equal(extNode.local, true);
    assert.equal(extNode.itemID, 401);
    assert.equal(extNode.hasPDF, true);
    assert.deepEqual(renderedPages, [0, 0]);

    const openDinhtreeBtn = view.sideDrawer.querySelector('button[data-action="side-open-dinhtree"]');
    assert.ok(openDinhtreeBtn);
    assert.equal(view.sideDrawer.querySelector('button[data-action="side-open-pdf"]'), null);
    openDinhtreeBtn.click();
    await new Promise(r => setTimeout(r, 10));
    assert.deepEqual(openedDinhtree, ['ext:doi:10.1000/c1']);

    view.destroy();
});
