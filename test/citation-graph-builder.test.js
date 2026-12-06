import test from 'node:test';
import assert from 'node:assert/strict';

import {
    annotateSeedOverlaps,
    buildCitationGraph,
    citationPaperNodeID,
} from '../src/citations/citation-graph-builder.js';

function paper(itemID, key, values = {}) {
    return {
        itemID,
        key,
        libraryID: 1,
        title: `Paper ${key}`,
        year: 2024,
        doi: '',
        arxivID: '',
        attachmentIDs: [],
        ...values,
    };
}

test('creates directed in-library edges and degree counts by DOI', () => {
    const papers = [
        paper(1, 'A', { doi: '10.1000/a' }),
        paper(2, 'B', { doi: '10.1000/b' }),
    ];
    const records = new Map([
        ['1:A', {
            paperID: 's2-a',
            references: [{
                paperID: 's2-b',
                doi: '10.1000/b',
                arxivID: '',
            }],
        }],
        ['1:B', { paperID: 's2-b', references: [] }],
    ]);

    const graph = buildCitationGraph({
        papers,
        records,
        selectedItemID: 1,
    });

    assert.deepEqual(graph.edges, [{ source: '1:A', target: '1:B' }]);
    assert.equal(graph.nodes[0].outDegree, 1);
    assert.equal(graph.nodes[0].inDegree, 0);
    assert.equal(graph.nodes[1].inDegree, 1);
    assert.equal(graph.nodes[1].degree, 1);
    assert.equal(graph.selectedItemID, 1);
});

test('falls back to DOI and arXiv identifiers when canonical IDs are unavailable', () => {
    const papers = [
        paper(1, 'A'),
        paper(2, 'B', { doi: '10.1000/b' }),
        paper(3, 'C', { arxivID: '2401.00003' }),
    ];
    const graph = buildCitationGraph({
        papers,
        records: new Map([['1:A', {
            references: [
                { paperID: '', doi: '10.1000/b', arxivID: '' },
                { paperID: '', doi: '', arxivID: '2401.00003' },
            ],
        }]]),
    });

    assert.deepEqual(graph.edges, [
        { source: '1:A', target: '1:B' },
        { source: '1:A', target: '1:C' },
    ]);
});

test('merges provider provenance when duplicate references form one edge', () => {
    const papers = [
        paper(1, 'A', { doi: '10.1000/a' }),
        paper(2, 'B', { doi: '10.1000/b' }),
    ];
    const graph = buildCitationGraph({
        papers,
        records: new Map([['1:A', {
            references: [{
                paperID: '',
                doi: '10.1000/b',
                arxivID: '',
                sources: ['semantic-scholar'],
            }, {
                paperID: '',
                doi: '10.1000/b',
                arxivID: '',
                sources: ['open-citations', 'semantic-scholar'],
            }],
        }]]),
    });

    assert.deepEqual(graph.edges, [{
        source: '1:A',
        target: '1:B',
        sources: ['open-citations', 'semantic-scholar'],
    }]);
});

test('skips ambiguous targets, self citations, provider IDs, and title matches', () => {
    const papers = [
        paper(1, 'A', { doi: '10.1000/a' }),
        paper(2, 'B', {
            doi: '10.1000/shared',
            arxivID: '2401.00002',
        }),
        paper(3, 'C', { doi: '10.1000/shared' }),
        paper(4, 'D', { title: 'Only a matching title' }),
    ];
    const graph = buildCitationGraph({
        papers,
        records: new Map([['1:A', {
            references: [
                { paperID: '', doi: '10.1000/a', arxivID: '' },
                { paperID: '', doi: '10.1000/shared', arxivID: '' },
                { paperID: '', doi: '', arxivID: '', title: 'Only a matching title' },
                { paperID: 's2-b', doi: '', arxivID: '' },
                { paperID: '', doi: '', arxivID: '2401.00002' },
                { paperID: '', doi: '', arxivID: '2401.00002' },
            ],
        }], ['1:B', { paperID: 's2-b', references: [] }]]),
    });

    assert.deepEqual(graph.edges, [{ source: '1:A', target: '1:B' }]);
    assert.ok(graph.warnings.some(warning => (
        warning.code === 'ambiguous-identifier'
        && warning.identifierType === 'doi'
    )));
});

test('keeps papers without identifiers as isolated nodes', () => {
    const papers = [paper(1, 'A')];
    const graph = buildCitationGraph({
        papers,
        records: new Map([['1:A', {
            paperID: 'provider-only-id',
            references: [],
        }]]),
    });

    assert.equal(citationPaperNodeID(papers[0]), '1:A');
    assert.equal(graph.nodes.length, 1);
    assert.equal(graph.nodes[0].degree, 0);
    assert.deepEqual(graph.edges, []);
    assert.deepEqual(graph.warnings, [{
        code: 'missing-identifiers',
        count: 1,
    }]);
});

test('reports unindexed papers without removing their nodes', () => {
    const papers = [paper(1, 'A', { doi: '10.1000/a' })];
    const graph = buildCitationGraph({
        papers,
        records: new Map([['1:A', {
            status: 'unindexed',
            paperID: '',
            references: [],
        }]]),
    });

    assert.equal(graph.nodes.length, 1);
    assert.deepEqual(graph.warnings, [{
        code: 'unresolved-papers',
        count: 1,
    }]);
});

test('includes external reference and cited-by neighbor nodes with abstracts when opted in', () => {
    const papers = [paper(1, 'A', { doi: '10.1000/a' })];
    const records = new Map([['1:A', {
        paperID: 'oa-a',
        focusAbstract: 'Focus abstract text.',
        references: [{
            paperID: 'oa-ext-ref',
            doi: '10.1000/ext-ref',
            title: 'External Ref',
            year: 2020,
            abstract: 'Reference abstract.',
            citationCount: 42,
            sources: ['openalex'],
        }],
        citations: [{
            paperID: 'oa-ext-cite',
            doi: '10.1000/ext-cite',
            title: 'External Citing',
            year: 2025,
            abstract: 'Citing abstract.',
            citationCount: 9,
            sources: ['scopus', 'openalex'],
        }],
    }]]);

    const graph = buildCitationGraph({
        papers,
        records,
        selectedItemID: 1,
        includeExternal: true,
        focusNodeID: '1:A',
    });

    assert.equal(graph.nodes.length, 3);
    const focus = graph.nodes.find(n => n.id === '1:A');
    const extRef = graph.nodes.find(n => n.doi === '10.1000/ext-ref');
    const extCite = graph.nodes.find(n => n.doi === '10.1000/ext-cite');
    assert.equal(focus.abstract, 'Focus abstract text.');
    assert.equal(extRef.external, true);
    assert.equal(extRef.abstract, 'Reference abstract.');
    assert.equal(extCite.relation, 'cited-by');
    assert.deepEqual(extCite.sources, ['scopus', 'openalex']);
    assert.ok(graph.edges.some(e => e.source === '1:A' && e.target === extRef.id));
    assert.ok(graph.edges.some(e => e.source === extCite.id && e.target === '1:A'));
});


test('matches local Zotero items by ISBN and normalized title+author+year without duplicating as external nodes', () => {
    const graph = buildCitationGraph({
        papers: [
            paper(1, 'SEED1', { title: 'Seed Paper', doi: '10.1000/seed', authors: ['A. Author'], year: 2024 }),
            paper(2, 'BOOK1', { title: 'Capital in the Twenty-First Century', doi: '', isbn: '9780674430006', itemType: 'book', authors: ['Thomas Piketty'], year: 2014 }),
            paper(3, 'WORK1', { title: 'Prices, Profits, and Inflation: Empirical Notes', doi: '', authors: ['Clara Davis'], year: 2023 }),
        ],
        records: {
            '1:SEED1': {
                status: 'fetched',
                references: [
                    { title: 'Capital in the Twenty-First Century', isbn: '9780674430006', authors: ['Piketty, T.'], year: 2014, sources: ['pdf'] },
                    { title: 'Prices, Profits, and Inflation', authors: ['Clara Davis'], year: 2023, sources: ['crossref'] },
                ],
                citations: [],
            },
        },
        includeExternal: true,
        focusNodeID: '1:SEED1',
    });

    const externalNodes = graph.nodes.filter(n => n.external);
    assert.equal(externalNodes.length, 0);
    assert.ok(graph.edges.some(e => e.source === '1:SEED1' && e.target === '1:BOOK1'));
    assert.ok(graph.edges.some(e => e.source === '1:SEED1' && e.target === '1:WORK1'));
});

test('classifies multi-seed overlaps into shared-reference, shared-cited-by, and bridge and prioritizes shared nodes before capping', () => {
    const nodes = [
        { id: '1:S1', isSeed: true },
        { id: '1:S2', isSeed: true },
        { id: 'ext:canon' },
        { id: 'ext:frontier' },
        { id: 'ext:bridge' },
        { id: 'ext:single' },
    ];
    const edges = [
        { source: '1:S1', target: 'ext:canon' },
        { source: '1:S2', target: 'ext:canon' },
        { source: 'ext:frontier', target: '1:S1' },
        { source: 'ext:frontier', target: '1:S2' },
        { source: '1:S1', target: 'ext:bridge' },
        { source: 'ext:bridge', target: '1:S2' },
        { source: '1:S1', target: 'ext:single' },
    ];
    annotateSeedOverlaps(nodes, edges, ['1:S1', '1:S2']);

    assert.equal(nodes.find(n => n.id === 'ext:canon').overlapKind, 'shared-reference');
    assert.deepEqual(nodes.find(n => n.id === 'ext:canon').overlapKinds, ['shared-reference']);
    assert.equal(nodes.find(n => n.id === 'ext:frontier').overlapKind, 'shared-cited-by');
    assert.deepEqual(nodes.find(n => n.id === 'ext:frontier').overlapKinds, ['shared-cited-by']);
    assert.equal(nodes.find(n => n.id === 'ext:bridge').overlapKind, 'bridge');
    assert.deepEqual(nodes.find(n => n.id === 'ext:bridge').overlapKinds, ['bridge']);
    assert.equal(nodes.find(n => n.id === 'ext:single').overlapKind, undefined);
    assert.equal(nodes.find(n => n.id === 'ext:single').overlapKinds, undefined);
});

test('annotateSeedOverlaps preserves multi-tag overlapKinds for 3+ seeds when a node is both bridge and shared-reference', () => {
    const nodes = [
        { id: '1:S1' },
        { id: '1:S2' },
        { id: '1:S3' },
        { id: 'ext:hybrid' },
    ];
    const edges = [
        { source: '1:S1', target: 'ext:hybrid' },
        { source: '1:S2', target: 'ext:hybrid' },
        { source: 'ext:hybrid', target: '1:S3' },
    ];
    annotateSeedOverlaps(nodes, edges, ['1:S1', '1:S2', '1:S3']);
    const hybrid = nodes.find(n => n.id === 'ext:hybrid');
    assert.equal(hybrid.overlapKind, 'bridge');
    assert.deepEqual(hybrid.overlapKinds, ['bridge', 'shared-reference']);
    assert.equal(hybrid.seedOverlapCount, 3);
});

test('selects the PDF-backed copy when duplicate Zotero items share the same DOI', () => {
    const papers = [
        paper(1, 'SEED', { doi: '10.1000/seed', title: 'Price Controls' }),
        paper(219, 'WEBER_PDF', {
            doi: '10.4337/roke.2023.02.05',
            title: 'Sellers inflation, profits and conflict',
            hasPDF: true,
            attachmentIDs: [226],
        }),
        paper(2496, 'WEBER_EMPTY1', {
            doi: '10.4337/roke.2023.02.05',
            title: 'Sellers inflation, profits and conflict',
            hasPDF: false,
            attachmentIDs: [],
        }),
        paper(4010, 'WEBER_EMPTY2', {
            doi: '10.4337/roke.2023.02.05',
            title: 'Sellers inflation, profits and conflict',
            hasPDF: false,
            attachmentIDs: [],
        }),
    ];
    const graph = buildCitationGraph({
        papers,
        records: new Map([['1:SEED', {
            references: [{ doi: '10.4337/roke.2023.02.05', title: 'Sellers inflation, profits and conflict' }],
        }]]),
    });
    assert.deepEqual(graph.edges, [{ source: '1:SEED', target: '1:WEBER_PDF' }]);
    assert.equal(graph.warnings.some(w => w.code === 'ambiguous-identifier'), false);
});

test('matches Zotero papers across DOI URL prefixes, multi-word surnames, WP year shifts, HTML titles, and high token overlap', () => {
    const papers = [
        paper(1, 'SEED', { doi: '10.1000/seed', title: 'Seed Paper', authors: ['Author Seed'], year: 2024 }),
        paper(2, 'LOECKER', {
            doi: 'https://doi.org/10.1093/qje/qjz041',
            title: 'The Rise of Market Power and the Macroeconomic Implications',
            authors: ['De Loecker, Jan', 'Eeckhout, Jan'],
            year: 2020,
            hasPDF: true,
        }),
        paper(3, 'SCOPE', {
            title: 'Scope, Scale, and Concentration: The 21<sup>st</sup>-Century Firm',
            authors: ['Gerard Hoberg', 'Gordon Phillips'],
            year: 2025,
            hasPDF: true,
        }),
        paper(4, 'KOLTAY', {
            title: 'Concentration and Competition: Evidence from Europe and Implications for Policy',
            authors: ['Gabor Koltay'],
            year: 2023,
            hasPDF: true,
        }),
    ];
    const graph = buildCitationGraph({
        papers,
        includeExternal: true,
        focusNodeIDs: ['1:SEED'],
        records: new Map([['1:SEED', {
            references: [
                // DOI with https://doi.org/ mismatch on bare DOI reference
                { doi: '10.1093/qje/qjz041', title: 'The Rise of Market Power' },
                // Multi-word surname + NBER working paper year shift (2017 vs 2020) without DOI
                { title: 'The Rise of Market Power and the Macroeconomic Implications', authors: ['Jan De Loecker'], year: 2017 },
                // HTML <sup> tag in local title vs plain text reference without year
                { title: 'Scope, Scale, and Concentration: The 21st-Century Firm', authors: ['Gerard Hoberg'] },
                // Subtle subtitle punctuation / minor word variation (>= 0.85 Jaccard)
                { title: 'Concentration and Competition: Evidence From Europe & Implications for Policy', authors: ['Gabor Koltay'], year: 2023 },
            ],
        }]]),
    });
    const external = graph.nodes.filter(n => n.external);
    assert.equal(external.length, 0);
    const targets = graph.edges.map(e => e.target).sort();
    assert.deepEqual(targets, ['1:KOLTAY', '1:LOECKER', '1:SCOPE']);
});
