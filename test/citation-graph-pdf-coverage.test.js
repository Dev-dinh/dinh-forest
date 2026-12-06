import test from 'node:test';
import assert from 'node:assert/strict';
import { PdfReferencesProvider, extractReferencesFromMarkdown } from '../src/citations/pdf-references-provider.js';
import { CitationGraph } from '../src/citations/citation-graph.js';

test('PdfReferencesProvider returns status fetched and top-level references plus cached refs', async () => {
    const provider = new PdfReferencesProvider({
        getCachedReferencesForItem: async itemID => (
            itemID === 10
                ? [
                    { title: 'The Rise of Market Power', authors: ['De Loecker, J.'], year: 2020, doi: '10.1093/qje/qjz041' },
                    { title: 'Capital in the Twenty-First Century', authors: ['Piketty, T.'], year: 2014, isbn: '9780674430006' },
                    { title: 'Unpublished Lecture Notes', authors: ['Doe, J.'], year: 2023 },
                ]
                : null
        ),
    });

    const result = await provider.fetchReferences({
        paper: { id: '1:10', itemID: 10, paperID: 'doi:10.1000/seed', title: 'Seed' },
    });

    assert.equal(result.status, 'fetched');
    assert.equal(result.paperID, 'doi:10.1000/seed');
    assert.equal(result.references.length, 3);
    assert.equal(result.unresolvedCount, 1);
    assert.equal(result.references[0].sources[0], 'pdf');
    assert.equal(result.references[1].isbn, '9780674430006');
});

test('CitationGraph merges DOI-less PDF reference with matching OpenAlex DOI entry via title+year', async () => {
    const openalex = {
        supports: () => true,
        async fetchReferences({ paper }) {
            return {
                status: 'fetched',
                paperID: paper.paperID,
                references: [
                    {
                        paperID: 'doi:10.1093/qje/qjz041',
                        doi: '10.1093/qje/qjz041',
                        title: 'The Rise of Market Power and the Macroeconomic Implications',
                        authors: ['De Loecker, J.', 'Eeckhout, J.'],
                        year: 2020,
                        sources: ['openalex'],
                    },
                ],
                citations: [],
            };
        },
    };
    const pdfProvider = new PdfReferencesProvider({
        getCachedReferencesForItem: async () => [
            {
                // Intentionally omit DOI from PDF parser to verify cross-provider title+year reconciliation
                title: 'The Rise of Market Power and the Macroeconomic Implications',
                authors: ['De Loecker, J.'],
                year: 2020,
            },
        ],
    });

    const store = new Map();
    const graph = new CitationGraph({
        library: {
            async listPapers() {
                return [{
                    id: '1:1',
                    itemID: 1,
                    libraryID: 1,
                    title: 'Seed Paper',
                    year: 2026,
                    doi: '10.1000/seed',
                    paperID: 'doi:10.1000/seed',
                }];
            },
        },
        providers: [
            { id: 'pdf', client: pdfProvider, getAPIKey: () => '' },
            { id: 'openalex', client: openalex, getAPIKey: () => '' },
        ],
        cache: {
            async get(k) { return store.get(k) || null; },
            async put(k, v) { store.set(k, v); },
        },
        createCacheKey: opts => JSON.stringify(opts),
    });
    graph.includeExternal = true;

    const op = await graph.getLibraryGraph({ libraryID: 1, focusItemID: 1 });
    const snapshot = await op.completion;
    const target = snapshot.nodes.find(n => n.doi === '10.1093/qje/qjz041');
    assert.ok(target, 'Merged node with DOI must exist without duplicate DOI-less PDF node');
    assert.equal(snapshot.nodes.filter(n => n.id !== '1:1').length, 1);
    assert.ok(target.sources.includes('pdf'));
    assert.ok(target.sources.includes('openalex'));
});

test('PdfReferencesProvider extracts clean titles from OUP/Cambridge single-quoted references', () => {
    const md = `# Paper Title\n\n## References\n\n- Autor, D., Dorn, D., Katz, L. F., Patterson, C. and Van Reenen, J. (2020), ‘The fall of the labor share and the rise of superstar firms’, The Quarterly Journal of Economics, 135(2), 645–709.\n`;
    const refs = extractReferencesFromMarkdown(md);
    assert.equal(refs.length, 1);
    assert.equal(refs[0].title, 'The fall of the labor share and the rise of superstar firms');
    assert.equal(refs[0].year, 2020);
});
