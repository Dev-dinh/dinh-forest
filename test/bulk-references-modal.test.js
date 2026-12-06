import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createBulkReferencesModal } from '../src/ui/bulk-references-modal.js';
import { createLocalization } from '../src/i18n/localization.js';

function createDom() {
    return new JSDOM('<!doctype html><html><body><div id="mount"></div></body></html>', {
        pretendToBeVisual: true,
    });
}

test('bulk references modal filters, selects, imports missing items, and links existing Zotero items as Related', async () => {
    const dom = createDom();
    const { document } = dom.window;
    const mount = document.getElementById('mount');

    const calls = [];
    let completedSummary = null;
    const modal = createBulkReferencesModal({
        document,
        onImportOne: async (entry, opts) => {
            calls.push({ id: entry.id, ...opts });
            if (entry.id === 'ref-existing') {
                return {
                    state: 'present',
                    match: { itemID: 101, libraryID: 1, hasPDF: true },
                    relationLink: { relatedLinked: true, collectionName: 'Paper Refs' },
                };
            }
            return {
                state: 'imported',
                importedItemID: 202,
                relationLink: { relatedLinked: true, collectionName: 'Paper Refs' },
            };
        },
        onCompleted: summary => {
            completedSummary = summary;
        },
    });
    mount.appendChild(modal.element);

    const statusByEntryID = new Map([
        ['ref-existing', { state: 'present', match: { itemID: 101 }, relationLinked: false }],
        ['ref-missing', { state: 'absent', relationLinked: false }],
        ['cite-1', { state: 'absent', relationLinked: false }],
    ]);

    modal.open({
        paperTitle: 'Main Cost-Push Paper',
        sourceItemID: 55,
        targetLibraryID: 1,
        statusByEntryID,
        references: [
            {
                id: 'ref-existing',
                title: 'Existing Library Study',
                authors: ['Kalecki, M.'],
                year: 1971,
                identifiers: {},
            },
            {
                id: 'ref-missing',
                title: 'Missing New Study',
                authors: ['Weber, I.'],
                year: 2023,
                identifiers: { doi: '10.1000/weber2023' },
            },
        ],
        citedBy: [
            {
                id: 'cite-1',
                title: 'Follow-up Paper',
                authors: ['Nikiforos, M.'],
                year: 2024,
                identifiers: { doi: '10.1000/cite1' },
            },
        ],
    });

    assert.equal(modal.isOpen(), true);
    const tabs = [...modal.element.querySelectorAll('.mktero-bulk-refs-tab')];
    assert.deepEqual(tabs.map(t => t.textContent), ['References (2)', 'Cited By (1)', 'All (3)']);

    // Filter to "Has DOI" -> only ref-missing shown in References tab
    const chips = [...modal.element.querySelectorAll('.mktero-refs-source-chip')];
    chips.find(c => c.textContent === 'Has DOI').click();
    assert.equal(modal.element.querySelectorAll('.mktero-bulk-refs-row').length, 1);

    // Switch back to All filter, then switch tab to All (3)
    chips.find(c => c.textContent === 'All').click();
    tabs[2].click();
    assert.equal(modal.element.querySelectorAll('.mktero-bulk-refs-row').length, 3);

    // Switch back to References tab and Select All Visible
    tabs[0].click();
    const selectAllBtn = [...modal.element.querySelectorAll('.mktero-bulk-refs-sel-actions button')][0];
    selectAllBtn.click();

    const runBtn = modal.element.querySelector('.mktero-bulk-refs-btn-group .is-primary');
    assert.match(runBtn.textContent, /\(2\)/);
    runBtn.click();

    await new Promise(resolve => setTimeout(resolve, 25));

    assert.equal(calls.length, 2);
    assert.equal(calls[0].id, 'ref-existing');
    assert.equal(calls[0].linkRelated, true);
    assert.equal(calls[0].addToSubcollection, false);
    assert.equal(calls[1].id, 'ref-missing');
    assert.equal(calls[1].allowMetadataFallback, true);
    assert.equal(completedSummary.imported, 1);
    assert.equal(completedSummary.linkedExisting, 1);
    assert.equal(completedSummary.failed, 0);
});

test('bulk references modal filters by Cited >=2x and shows in-text frequency badge', () => {
    const dom = new JSDOM('<!doctype html><html><body></body></html>');
    const modal = createBulkReferencesModal({
        document: dom.window.document,
        localization: createLocalization('en-US'),
    });
    modal.open({
        references: [
            { id: 'r1', title: 'Core Book', inTextCount: 5, identifiers: { isbn: '9780674430006' } },
            { id: 'r2', title: 'Passing Ref', inTextCount: 1, identifiers: {} },
        ],
        citedBy: [],
        sourceItemID: 10,
        targetLibraryID: 1,
    });
    const badges = [...modal.element.querySelectorAll('.is-cited-count')].map(el => el.textContent);
    assert.deepEqual(badges, ['Cited 5×', 'Cited 1×']);
    const citedChip = [...modal.element.querySelectorAll('.mktero-refs-source-chip')].find(c => c.textContent === 'Cited ≥2×');
    assert.ok(citedChip);
    citedChip.click();
    const visibleTitles = [...modal.element.querySelectorAll('.mktero-bulk-refs-row-title')].map(el => el.textContent);
    assert.deepEqual(visibleTitles, ['Core Book']);
});
