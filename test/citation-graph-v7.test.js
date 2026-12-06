import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

import { createCitationGraphView } from '../src/ui/citation-graph-window.js';
import { createLocalization } from '../src/i18n/localization.js';

function createContextRecorder() {
    const calls = { dash: [], strokes: [], roundRects: 0, arcs: 0 };
    const ctx = {};
    for (const m of [
        'clearRect', 'save', 'restore', 'translate', 'scale', 'setTransform',
        'beginPath', 'moveTo', 'lineTo', 'bezierCurveTo', 'closePath',
        'strokeText', 'fillText', 'rect',
    ]) {
        ctx[m] = () => {};
    }
    ctx.setLineDash = arr => {
        if (Array.isArray(arr) && arr.length) calls.dash.push([...arr]);
    };
    ctx.stroke = () => calls.strokes.push(ctx.strokeStyle);
    ctx.fill = () => {};
    ctx.roundRect = () => { calls.roundRects += 1; };
    ctx.arc = () => { calls.arcs += 1; };
    ctx.measureText = t => ({ width: String(t).length * 7 });
    ctx.__calls = calls;
    return ctx;
}

test('CitationGraphView draws directional Ref/Cited-By styles, Legend, book squares, Shared Only toggle, Add Seed picker, Export Lit-Map, and in-place import flip', async () => {
    const dom = new JSDOM('<!doctype html><html><body></body></html>');
    const ctx = createContextRecorder();
    const origGetContext = dom.window.HTMLCanvasElement.prototype.getContext;
    dom.window.HTMLCanvasElement.prototype.getContext = () => ctx;

    const addedSeeds = [];
    const fetchedBooks = [];
    let litMapExported = false;

    const view = createCitationGraphView({
        document: dom.window.document,
        stylesheetText: ':host{display:block}',
        localization: createLocalization('en-US'),
        requestAnimationFrame: cb => setTimeout(cb, 0),
        cancelAnimationFrame: id => clearTimeout(id),
        measure: () => ({ width: 900, height: 600 }),
        createSimulation: () => ({ stop() {}, on() {}, tick() {}, alphaTarget() { return this; }, restart() { return this; } }),
        bookFetchers: { zlibrary: true, lgfetcher: true, any: true },
        onSearchLibraryPapers: async () => [
            { id: '1:LIB3', itemID: 3, key: 'LIB3', title: 'Third Zotero Paper', year: 2022, authors: ['A. Smith'] },
        ],
        onAddSeed: node => addedSeeds.push(node),
        onImportPaper: async node => ({
            status: 'present',
            alreadyExisted: true,
            importedItemID: 999,
            hasPDF: false,
            nodeId: node.id,
        }),
        onFetchBook: async (provider, node) => fetchedBooks.push({ provider, id: node.id, itemID: node.itemID }),
        onExportLitMap: async () => { litMapExported = true; return { status: 'exported', path: '/tmp/lit.md' }; },
    });

    try {
        view.render({
            libraryID: 1,
            libraryName: 'My Library',
            selectedItemID: 1,
            seedNodeIDs: ['1:S1', '1:S2'],
            nodes: [
                { id: '1:S1', itemID: 1, key: 'S1', title: 'Seed One', year: 2024, authors: ['Nikiforos'], isSeed: true, hasMarkdown: true },
                { id: '1:S2', itemID: 2, key: 'S2', title: 'Seed Two', year: 2023, authors: ['Weber'], isSeed: true },
                {
                    id: 'ext:book',
                    itemID: null,
                    external: true,
                    local: false,
                    itemType: 'book',
                    isbn: '9780674430006',
                    title: 'Shared Book',
                    authors: ['Piketty'],
                    year: 2014,
                    inTextCount: 4,
                    overlapKind: 'shared-reference',
                    seedOverlapCount: 2,
                    connectedSeedIDs: ['1:S1', '1:S2'],
                    sources: ['pdf'],
                },
                {
                    id: 'ext:cite',
                    itemID: null,
                    external: true,
                    local: false,
                    title: 'New Citing Paper',
                    authors: ['R. Lane'],
                    year: 2025,
                    relation: 'cited-by',
                    sources: ['openalex'],
                },
            ],
            edges: [
                { source: '1:S1', target: 'ext:book', sources: ['pdf'] },
                { source: '1:S2', target: 'ext:book', sources: ['crossref'] },
                { source: 'ext:cite', target: '1:S1', sources: ['openalex'] },
            ],
            status: 'complete',
            progress: { completed: 0, total: 0, failed: 0 },
            warnings: [],
        });

        view.draw();
        // Legend rendered
        assert.ok(view.mount.querySelector('.citation-graph-legend'));
        // Edge styles: indigo (#6366f1) + orange (#ea580c) dashed + book roundRect
        assert.ok(ctx.__calls.strokes.includes('#6366f1'));
        assert.ok(ctx.__calls.strokes.includes('#ea580c'));
        assert.ok(ctx.__calls.dash.length > 0);
        assert.ok(ctx.__calls.roundRects > 0);

        // Focus external book -> shows ISBN, Cited 4x, Shared Ref badge, Import & Z-Library/LGFetcher
        view.focus('ext:book');
        assert.match(view.details.textContent, /9780674430006/);
        assert.match(view.details.textContent, /Cited 4×/);
        assert.match(view.details.textContent, /Shared Ref \(2 seeds\)/);

        const importBtn = view.details.querySelector('[data-action="import-paper"]');
        importBtn.click();
        await new Promise(r => setTimeout(r, 15));
        assert.match(view.status.textContent, /Already in Zotero/);
        assert.ok(view.details.querySelector('[data-action="open-paper"]'));
        assert.ok(view.details.querySelector('[data-action="fetch-book"][data-fetcher="zlibrary"]'));

        view.details.querySelector('[data-action="fetch-book"][data-fetcher="zlibrary"]').click();
        await new Promise(r => setTimeout(r, 15));
        assert.deepEqual(fetchedBooks, [{ provider: 'zlibrary', id: 'ext:book', itemID: 999 }]);

        // Shared Only filter hides non-shared ext:cite
        const sharedBtn = view.mount.querySelector('[data-filter="shared"]');
        assert.equal(sharedBtn.disabled, false);
        sharedBtn.click();
        assert.ok(!view.visibleNodes().some(n => n.id === 'ext:cite'));

        // Add Seed picker
        view.mount.querySelector('[data-action="toggle-add-seed"]').click();
        await new Promise(r => setTimeout(r, 15));
        view.mount.querySelector('[data-pick-seed-id="1:LIB3"]').click();
        assert.equal(addedSeeds.length, 1);
        assert.equal(addedSeeds[0].itemID, 3);

        // Export Lit-Map button
        view.mount.querySelector('[data-action="export-lit-map"]').click();
        await new Promise(r => setTimeout(r, 15));
        assert.equal(litMapExported, true);
    }
    finally {
        view.destroy();
        dom.window.HTMLCanvasElement.prototype.getContext = origGetContext;
    }
});
