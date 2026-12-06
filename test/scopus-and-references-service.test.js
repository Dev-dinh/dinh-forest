import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { ScopusClient, readScopusApiKey } from '../src/citations/scopus-client.js';
import { createPaperReferencesService } from '../src/citations/paper-references-service.js';
import { ZoteroReferenceLibrary } from '../src/platform/zotero-reference-library.js';
import { createReferenceImportService } from '../src/core/reference-import-service.js';
import { createReferencesPanel } from '../src/ui/references-panel.js';
import { createLocalization } from '../src/i18n/localization.js';

test('readScopusApiKey checks pref fallback order and ScopusClient fetches refs and citations gracefully', async () => {
    const key = readScopusApiKey({
        Prefs: {
            get(pref) {
                return pref === 'extensions.zotero.zotopsi.scopusApiKey' ? 'scopus-test-key' : '';
            },
        },
    });
    assert.equal(key, 'scopus-test-key');

    const requests = [];
    const client = new ScopusClient({
        fetch: async (url, init) => {
            requests.push({ url: String(url), headers: init?.headers || {} });
            if (String(url).includes('/abstract/doi/')) {
                return new Response(JSON.stringify({
                    'abstracts-retrieval-response': {
                        item: {
                            bibrecord: {
                                tail: {
                                    bibliography: {
                                        reference: [{
                                            'ref-info': {
                                                'ref-title': { 'ref-titletext': 'Monopoly Power and Surplus Wealth' },
                                                'ref-sourcetitle': 'Journal of Political Economy',
                                                'ref-publicationyear': { '@first': '2020' },
                                                'ref-authors': { author: [{ 'ce:surname': 'Kurz', 'ce:initials': 'M.' }] },
                                                'refd-itemidlist': { itemid: [{ '@idtype': 'DOI', $: '10.1086/700001' }] },
                                            },
                                        }],
                                    },
                                },
                            },
                        },
                    },
                }), { status: 200 });
            }
            return new Response(JSON.stringify({
                'search-results': {
                    'opensearch:totalResults': '1',
                    entry: [{
                        'dc:title': 'Follow-up on Market Power',
                        'dc:creator': 'Doe, J.',
                        'prism:coverDate': '2024-03-01',
                        'prism:publicationName': 'Review of Economic Studies',
                        'prism:doi': '10.1093/restud/rdae001',
                        'citedby-count': '17',
                        eid: '2-s2.0-8501',
                    }],
                },
            }), { status: 200 });
        },
    });

    const missingKey = await client.fetchReferences({ doi: '10.1000/test', apiKey: '' });
    assert.equal(missingKey.status, 'unavailable');

    const refs = await client.fetchReferences({ doi: '10.1000/test', apiKey: 'k-1' });
    assert.equal(refs.status, 'fetched');
    assert.equal(refs.references[0].doi, '10.1086/700001');
    assert.equal(requests[0].headers['X-ELS-APIKey'], 'k-1');

    const cites = await client.fetchCitations({ title: 'On the Formation of Capital', year: 2017, apiKey: 'k-1' });
    assert.equal(cites.status, 'fetched');
    assert.equal(cites.citations[0].citationCount, 17);
    assert.equal(cites.citations[0].doi, '10.1093/restud/rdae001');
});

test('paper references service merges PDF, Crossref, OpenAlex, S2 and Scopus without Chinese providers', async () => {
    const service = createPaperReferencesService({
        fetch: async url => {
            if (String(url).includes('api.crossref.org')) {
                return new Response(JSON.stringify({
                    message: {
                        reference: [{
                            'article-title': 'Capital and Growth',
                            author: 'Solow',
                            year: '1956',
                            DOI: '10.2307/1884513',
                        }],
                    },
                }), { status: 200 });
            }
            return new Response('{}', { status: 404 });
        },
        openAlexClient: {
            async fetchWorkReferences() {
                return {
                    references: [{
                        title: 'Capital and Growth',
                        doi: '10.2307/1884513',
                        year: 1956,
                        authors: ['Robert M. Solow'],
                        citationCount: 25000,
                        source: 'OpenAlex',
                    }],
                };
            },
            async fetchWorkCitations() {
                return {
                    citations: [{
                        title: 'Superstar Firms',
                        doi: '10.1093/qje/qjaa001',
                        year: 2020,
                        authors: ['David Autor'],
                        citationCount: 3100,
                        source: 'OpenAlex',
                    }],
                };
            },
        },
        semanticScholarClient: {
            async fetchReferences() { return { references: [] }; },
            async fetchCitations() {
                return {
                    citations: [{
                        paperID: 's2-1',
                        title: 'Superstar Firms',
                        doi: '10.1093/qje/qjaa001',
                        year: 2020,
                        authors: ['David Autor'],
                        citationCount: 3200,
                    }],
                };
            },
        },
        scopusClient: {
            async fetchReferences() { return { references: [] }; },
            async fetchCitations() {
                return {
                    citations: [{
                        paperID: 'sc-1',
                        title: 'Market Power Dynamics',
                        doi: '10.1016/j.jedc.2023.1',
                        year: 2023,
                        authors: ['Smith, A.'],
                        citationCount: 42,
                        source: 'Scopus',
                    }],
                };
            },
        },
        getScopusApiKey: () => 'els-key',
    });

    const data = await service.loadPaperCitations({
        itemID: 10,
        doi: '10.1000/source',
        title: 'Source Paper',
        markdown: '## References\n\n- Schumpeter, J. (1934). The Theory of Economic Development.\n',
    });

    assert.equal(data.references.length, 2);
    const solow = data.references.find(r => r.identifiers.doi === '10.2307/1884513');
    assert.ok(solow.sources.includes('Crossref'));
    assert.ok(solow.sources.includes('OpenAlex'));
    assert.equal(data.citedBy.length, 2);
    assert.equal(data.citedBy[0].identifiers.doi, '10.1093/qje/qjaa001');
    assert.equal(data.citedBy[0].citationCount, 3200);
});

test('linkImportedItemToSource creates bidirectional Related link and idempotent child sub-collections', async () => {
    const collections = [
        { id: 100, libraryID: 1, name: 'Macro Papers', parentID: false },
    ];
    let nextColID = 200;
    const makeItem = ({ id, libraryID, title, cols = [], parentID = null }) => ({
        id,
        libraryID,
        parentID,
        related: [],
        cols: [...cols],
        isAttachment: () => Boolean(parentID),
        isNote: () => false,
        getDisplayTitle: () => title,
        getCollections: () => [...cols],
        addRelatedItem(other) {
            if (!this.related.includes(other.id)) this.related.push(other.id);
        },
        addToCollection(colID) {
            if (!this.cols.includes(colID)) this.cols.push(colID);
        },
        async saveTx() {},
    });

    const parentItem = makeItem({ id: 1, libraryID: 1, title: 'On the Formation of Capital', cols: [100] });
    const attachmentItem = makeItem({ id: 2, libraryID: 1, title: 'PDF', parentID: 1 });
    attachmentItem.parentItem = parentItem;
    const importedRef = makeItem({ id: 55, libraryID: 1, title: 'Schumpeter 1934' });
    const importedCiter = makeItem({ id: 56, libraryID: 1, title: 'Follower 2024' });
    const itemMap = new Map([[1, parentItem], [2, attachmentItem], [55, importedRef], [56, importedCiter]]);

    class MockCollection {
        constructor({ libraryID, name, parentID }) {
            this.id = nextColID++;
            this.libraryID = libraryID;
            this.name = name;
            this.parentID = parentID;
        }
        async saveTx() {
            collections.push(this);
        }
    }

    const zotero = {
        Libraries: { getAll: () => [{ libraryID: 1, name: 'My Library', libraryType: 'user', editable: true, filesEditable: true }] },
        Items: { getAsync: async id => itemMap.get(id) || null },
        Collections: {
            getByParent: pid => collections.filter(c => c.parentID === pid),
            getByLibrary: lid => collections.filter(c => c.libraryID === lid),
        },
        Collection: MockCollection,
    };

    const lib = new ZoteroReferenceLibrary(zotero);
    const res1 = await lib.linkImportedItemToSource({
        importedItemID: 55,
        sourceItemID: 2,
        relationKind: 'reference',
        addToSubcollection: true,
    });
    assert.equal(res1.relatedLinked, true);
    assert.match(res1.collectionName, /^References — On the Formation of Capital/u);
    assert.ok(parentItem.related.includes(55));
    assert.ok(importedRef.related.includes(1));
    assert.ok(importedRef.cols.includes(res1.collectionID));

    // Re-running with same relationKind reuses existing child sub-collection idempotently
    const countBefore = collections.length;
    const res1Repeat = await lib.linkImportedItemToSource({
        importedItemID: 55,
        sourceItemID: 2,
        relationKind: 'reference',
        addToSubcollection: true,
    });
    assert.equal(res1Repeat.collectionID, res1.collectionID);
    assert.equal(collections.length, countBefore);

    // Cited-by creates separate sibling sub-collection under parent folder
    const res2 = await lib.linkImportedItemToSource({
        importedItemID: 56,
        sourceItemID: 2,
        relationKind: 'citedBy',
        addToSubcollection: true,
    });
    assert.match(res2.collectionName, /^Cited By — /u);
    assert.notEqual(res2.collectionID, res1.collectionID);
    assert.ok(importedCiter.cols.includes(res2.collectionID));

    // ImportService wires relationKind even on already-present items with PDF
    let linkedCalls = 0;
    const fakeService = createReferenceImportService({
        sourceItemID: 2,
        library: {
            async listLibraries() { return [{ libraryID: 1, editable: true, filesEditable: true }]; },
            async find() { return { selectedMatches: [{ itemID: 55, libraryID: 1, hasPDF: true }], otherMatches: [] }; },
            async linkImportedItemToSource({ relationKind }) {
                linkedCalls++;
                return { relatedLinked: true, collectionID: 200, collectionName: `${relationKind} — Folder` };
            },
        },
    });
    const out = await fakeService.importReference({ identifiers: { doi: '10.1000/x' } }, { targetLibraryID: 1, relationKind: 'citedBy' });
    assert.equal(linkedCalls, 1);
    assert.equal(out.relationLink.collectionName, 'citedBy — Folder');
});

test('createReferencesPanel renders References and Cited By tabs, filters, and triggers Import with relationKind', async () => {
    const { document } = parseHTML('<!doctype html><html><body><div id="pane"></div></body></html>');
    const container = document.getElementById('pane');
    const loc = createLocalization({ zoteroLocale: 'en-US' });
    const importedCalls = [];

    const bridge = {
        async load() {
            return {
                references: [{
                    id: 'r1',
                    title: 'Monopolistic Competition and Growth',
                    authors: ['Dixit, A.'],
                    year: 1977,
                    venue: 'AER',
                    sources: ['PDF', 'Crossref'],
                    citationCount: 8400,
                    identifiers: { doi: '10.1257/aer.1977' },
                }],
                citedBy: [{
                    id: 'c1',
                    title: 'Rising Markups Revisited',
                    authors: ['De Loecker, J.'],
                    year: 2024,
                    venue: 'QJE',
                    sources: ['Scopus', 'OpenAlex'],
                    citationCount: 45,
                    identifiers: { doi: '10.1093/qje/2024' },
                }],
                providers: { active: ['PDF', 'Crossref', 'OpenAlex', 'Scopus'], scopusConfigured: true },
            };
        },
        async getDefaultLibraryID() { return 1; },
        async getStatus() { return { state: 'absent', canImport: true }; },
        async importReference(entry, opts) {
            importedCalls.push({ entry, opts });
            return {
                state: 'imported',
                match: { itemID: 777 },
                relationLink: { relatedLinked: true, collectionName: 'Cited By — Paper' },
            };
        },
    };

    const panel = createReferencesPanel({
        document,
        container,
        translate: loc.t.bind(loc),
    });
    panel.setBridge(bridge, 'item-1');
    panel.setMode('citedBy');
    await panel.ensureLoaded({ markdown: '' });
    await new Promise(r => setTimeout(r, 20));

    assert.equal(container.querySelectorAll('.mktero-ref-card').length, 1);
    assert.match(container.textContent, /Rising Markups Revisited/u);
    assert.match(container.textContent, /Scopus/u);

    const importBtn = container.querySelector('.mktero-ref-action.is-import');
    assert.ok(importBtn);
    importBtn.click();
    await new Promise(r => setTimeout(r, 20));

    assert.equal(importedCalls.length, 1);
    assert.equal(importedCalls[0].opts.relationKind, 'citedBy');
    assert.match(container.textContent, /Cited By — Paper/u);
});
