import test from 'node:test';
import assert from 'node:assert/strict';

import { CitationGraph } from '../src/citations/citation-graph.js';
import { PdfReferencesProvider } from '../src/citations/pdf-references-provider.js';
import { RateLimiter } from '../src/citations/rate-limiter.js';
import { SemanticScholarClient } from '../src/citations/semantic-scholar-client.js';
import { OpenAlexClient } from '../src/citations/openalex-client.js';
import { ScopusClient } from '../src/citations/scopus-client.js';
import { CrossrefClient } from '../src/citations/crossref-client.js';

function jsonResponse(value, status = 200) {
    return new Response(JSON.stringify(value), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });
}

test('RateLimiter enforces concurrency cap and honors AbortSignal', async () => {
    const limiter = new RateLimiter({ minIntervalMs: 5, maxConcurrent: 1 });
    let active = 0;
    let maxSeen = 0;
    const tasks = [1, 2, 3].map(n => limiter.schedule(async () => {
        active += 1;
        maxSeen = Math.max(maxSeen, active);
        await new Promise(r => setTimeout(r, 10));
        active -= 1;
        return n * 2;
    }));
    const results = await Promise.all(tasks);
    assert.deepEqual(results, [2, 4, 6]);
    assert.equal(maxSeen, 1);

    const ac = new AbortController();
    ac.abort();
    await assert.rejects(() => limiter.schedule(async () => 1, { signal: ac.signal }), err => err.name === 'AbortError');
});

test('PdfReferencesProvider extracts local markdown bibliography entries cleanly', async () => {
    const provider = new PdfReferencesProvider({
        getMarkdownForItem: async itemID => itemID === 10
            ? '# Intro\n\n## References\n\n- Konczal, M. (2022). Prices, Profits, and Power. https://doi.org/10.1000/ref1\n- Kalecki, M. (1971). Selected Essays on the Dynamics of the Capitalist Economy.\n'
            : '',
    });
    assert.equal(provider.supports({ itemID: 10 }), true);
    const res = await provider.fetchReferences({
        paper: { itemID: 10, libraryID: 1, key: 'P10', doi: '', arxivID: '' },
    });
    assert.equal(res.records.length, 1);
    assert.ok(res.records[0].referenceDOIs.includes('10.1000/ref1'));
    assert.equal(res.records[0].externalReferences.length >= 2, true);
    assert.equal(res.records[0].externalReferences[0].source, 'pdf');
});

test('SemanticScholarClient preserves abstract, supports title fallback, and batch enrichment', async () => {
    const urls = [];
    const client = new SemanticScholarClient({
        fetch: async (url, init) => {
            const u = String(url);
            urls.push({ u, method: init?.method || 'GET', body: init?.body || '' });
            if (u.includes('/paper/search?')) {
                return jsonResponse({
                    data: [{
                        paperId: 'S2_CONCZAL',
                        title: 'Prices, Profits, and Power: An Analysis of 2021 Firm-Level Markups',
                        year: 2022,
                        authors: [{ name: 'Mike Konczal' }],
                        venue: 'Roosevelt Institute',
                        abstract: 'Firm-level markup analysis.',
                        citationCount: 24,
                        externalIds: {},
                    }],
                });
            }
            if (u.includes('/paper/S2_CONCZAL/references')) {
                return jsonResponse({
                    data: [{
                        citedPaper: {
                            paperId: 'S2_REF1',
                            title: 'The Rise of Market Power and the Macroeconomic Implications',
                            year: 2020,
                            authors: [{ name: 'Jan De Loecker' }],
                            venue: 'QJE',
                            abstract: 'We document rising markups since 1980.',
                            citationCount: 3100,
                            externalIds: { DOI: '10.1093/qje/qjaa006' },
                        },
                    }],
                });
            }
            if (u.includes('/paper/batch?')) {
                return jsonResponse([{
                    paperId: 'S2_EXT1',
                    title: 'Batch Enriched Paper',
                    year: 2021,
                    authors: [{ name: 'A. Researcher' }],
                    abstract: 'Recovered abstract from batch endpoint.',
                    citationCount: 19,
                    externalIds: { DOI: '10.1000/ext1' },
                }]);
            }
            return jsonResponse({ data: [] });
        },
        retryBaseDelayMs: 0,
    });

    assert.equal(client.supports({ doi: '', arxivID: '', title: 'Prices, Profits, and Power: An Analysis' }), true);
    const refs = await client.fetchReferences({
        doi: '',
        title: 'Prices, Profits, and Power: An Analysis of 2021 Firm-Level Markups',
        year: 2022,
    });
    assert.equal(refs.status, 'fetched');
    assert.equal(refs.focusAbstract, 'Firm-level markup analysis.');
    assert.equal(refs.focusCitationCount, 24);
    assert.equal(refs.references[0].abstract, 'We document rising markups since 1980.');
    assert.equal(refs.references[0].doi, '10.1093/qje/qjaa006');

    const batch = await client.fetchBatchPapers(['DOI:10.1000/ext1']);
    assert.equal(batch.length, 1);
    assert.equal(batch[0].abstract, 'Recovered abstract from batch endpoint.');
});

test('OpenAlexClient appends mailto, returns referencedWorks & handles 429 cleanly; Scopus/Crossref handle fallback', async () => {
    const oaURLs = [];
    const oa = new OpenAlexClient({
        email: 'research@example.org',
        fetch: async url => {
            const u = String(url);
            oaURLs.push(u);
            if (u.includes('filter=doi%3A10.1000%2Fratelimit')) {
                return jsonResponse({ error: 'Insufficient budget' }, 429);
            }
            if (u.includes('filter=openalex%3AW101%7CW102')) {
                return jsonResponse({
                    results: [{
                        id: 'https://openalex.org/W101',
                        title: 'Target Work 101',
                        publication_year: 2021,
                        cited_by_count: 44,
                        referenced_works: ['https://openalex.org/W102'],
                        abstract_inverted_index: { Hello: [0], world: [1] },
                    }],
                });
            }
            return jsonResponse({ results: [] });
        },
        maxRetryAttempts: 1,
        retryBaseDelayMs: 0,
    });
    const rl = await oa.fetchWorkReferences({ doi: '10.1000/ratelimit' });
    assert.equal(rl.status, 'rate-limited');
    assert.equal(rl.rateLimited, true);
    assert.ok(oaURLs[0].includes('mailto=research%40example.org'));

    const works = await oa.fetchWorksByIDs(['W101', 'W102']);
    assert.equal(works.length, 1);
    assert.equal(works[0].abstract, 'Hello world');
    assert.deepEqual(works[0].referencedWorks, ['W102']);

    const headersSeen = [];
    const scopus = new ScopusClient({
        instToken: 'inst-tok-99',
        fetch: async (url, init) => {
            headersSeen.push(init?.headers || {});
            const u = String(url);
            if (u.includes('view=REF')) return jsonResponse({ error: 'Unauthorized' }, 401);
            return jsonResponse({
                'search-results': {
                    'opensearch:totalResults': '1',
                    entry: [{
                        eid: '2-s2.0-851',
                        'dc:title': 'Citing Paper via REFTITLE',
                        'prism:coverDate': '2024-05-01',
                        'dc:creator': 'Smith J.',
                        'citedby-count': '7',
                    }],
                },
            });
        },
        maxRetryAttempts: 1,
    });
    assert.equal(scopus.supports({ title: 'Prices, Profits, and Power: An Analysis' }), true);
    const sRefs = await scopus.fetchReferences({ doi: '10.1000/a', apiKey: 'k1' });
    assert.equal(sRefs.status, 'auth-required');
    assert.equal(sRefs.skippedReason, 'inst-token-required');
    assert.equal(headersSeen[0]['X-ELS-Insttoken'], 'inst-tok-99');
    const sCites = await scopus.fetchCitations({ title: 'Prices, Profits, and Power', apiKey: 'k1' });
    assert.equal(sCites.status, 'fetched');
    assert.equal(sCites.citations[0].title, 'Citing Paper via REFTITLE');

    const cr = new CrossrefClient({
        fetch: async () => jsonResponse({
            message: {
                items: [{
                    DOI: '10.1000/crfound',
                    title: ['Prices, Profits, and Power'],
                    abstract: '<jats:p>JATS abstract cleaned.</jats:p>',
                    'is-referenced-by-count': 12,
                    reference: [{ DOI: '10.1000/ref99', 'article-title': 'Prior Paper' }],
                }],
            },
        }),
        maxRetryAttempts: 1,
    });
    const crRes = await cr.fetchReferences({ title: 'Prices, Profits, and Power' });
    assert.equal(crRes.focusAbstract, 'JATS abstract cleaned.');
    assert.equal(crRes.focusCitationCount, 12);
    assert.equal(crRes.references.length, 1);
});

test('CitationGraph supports multi-seed shared overlap halos, crossEdges, expandNode, and skips caching 429 failures', async () => {
    const cacheMap = new Map();
    const sharedRef = {
        paperID: 'w900',
        openAlexID: 'w900',
        title: 'Foundational Kalecki Paper',
        year: 1971,
        doi: '10.1000/kalecki',
        authors: ['Michal Kalecki'],
        abstract: 'Effective demand and markups.',
        citationCount: 500,
    };
    const citingNode = {
        paperID: 'w901',
        openAlexID: 'w901',
        title: 'Modern Empirical Follow-Up',
        year: 2024,
        doi: '10.1000/followup',
        authors: ['R. Empirical'],
        referencedWorks: ['w900'],
        citationCount: 8,
    };
    const expandedNeighbor = {
        paperID: 'w902',
        openAlexID: 'w902',
        title: 'Second-Hop Classic Paper',
        year: 1954,
        doi: '10.1000/classic',
        authors: ['J. Steindl'],
    };

    const papers = [
        { itemID: 1, libraryID: 1, key: 'S1', title: 'Seed One', year: 2022, doi: '10.1000/s1', arxivID: '' },
        { itemID: 2, libraryID: 1, key: 'S2', title: 'Seed Two', year: 2023, doi: '10.1000/s2', arxivID: '' },
    ];

    const graph = new CitationGraph({
        library: { listPapers: async () => papers },
        providers: [
            {
                id: 'openalex',
                getAPIKey: () => '',
                client: {
                    supports: () => true,
                    fetchReferences: async () => ({ status: 'unindexed', references: [], fetchedAt: 100 }),
                    fetchWorkReferences: async ({ doi }) => {
                        if (doi === '10.1000/s1') return { status: 'fetched', paperID: 'w1', references: [sharedRef], fetchedAt: 100 };
                        if (doi === '10.1000/s2') return { status: 'fetched', paperID: 'w2', references: [sharedRef], fetchedAt: 100 };
                        if (doi === '10.1000/kalecki') return { status: 'fetched', paperID: 'w900', references: [expandedNeighbor], fetchedAt: 200 };
                        return { status: 'unindexed', references: [], fetchedAt: 100 };
                    },
                    fetchCitations: async ({ doi }) => {
                        if (doi === '10.1000/s1') return { status: 'fetched', paperID: 'w1', citations: [citingNode], fetchedAt: 100 };
                        return { status: 'unindexed', citations: [], fetchedAt: 100 };
                    },
                },
            },
            {
                id: 'semantic-scholar',
                getAPIKey: () => '',
                client: {
                    supports: () => true,
                    fetchReferences: async () => ({ status: 'rate-limited', rateLimited: true, references: [], fetchedAt: 100 }),
                    fetchCitations: async () => ({ status: 'rate-limited', rateLimited: true, citations: [], fetchedAt: 100 }),
                },
            },
        ],
        cache: {
            get: async k => cacheMap.get(k) || null,
            put: async (k, rec) => cacheMap.set(k, { record: rec, stale: false }),
        },
        createCacheKey: async (p, { providerID }) => `${providerID}:${p.doi}`,
        defer: async () => {},
    });
    graph.includeExternal = true;

    const multi = await graph.getMultiSeedGraph({ libraryID: 1, seedItemIDs: [1, 2] });
    const snapshot = await multi.completion;

    // Semantic Scholar rate-limited failure MUST NOT be cached
    assert.equal(cacheMap.has('semantic-scholar:10.1000/s1'), false);
    assert.equal(cacheMap.has('openalex:10.1000/s1'), true);

    // Seed overlap detection: Kalecki is referenced by BOTH seeds S1 and S2!
    const kaleckiNode = snapshot.nodes.find(n => n.doi === '10.1000/kalecki');
    assert.ok(kaleckiNode);
    assert.equal(kaleckiNode.seedOverlapCount, 2);
    assert.deepEqual(kaleckiNode.connectedSeedIDs.sort(), ['1:S1', '1:S2']);

    // Cross-edge detection: citingNode (w901) references sharedRef (w900)
    const crossEdge = snapshot.edges.find(e => e.source === 'ext:doi:10.1000/followup' && e.target === 'ext:doi:10.1000/kalecki');
    assert.ok(crossEdge, 'expected cross-edge between citing paper and shared ref');
    assert.equal(crossEdge.crossEdge, true);

    // Provider status tracking
    assert.equal(snapshot.providerStats.openalex.status, 'ok');
    assert.equal(snapshot.providerStats['semantic-scholar'].status, 'rate-limited');

    // Expand node adds 2nd-hop neighbors without losing seeds
    const expanded = await graph.expandNode(kaleckiNode, snapshot);
    assert.ok(expanded.nodes.some(n => n.doi === '10.1000/classic'));
    assert.ok(expanded.expandedNodeIDs.includes(kaleckiNode.id));
});
