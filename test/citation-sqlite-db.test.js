import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, mkdir, readFile, rm, writeFile, rename, access } from 'node:fs/promises';
import test from 'node:test';

import { CitationGraph } from '../src/citations/citation-graph.js';
import { createCitationCacheKey } from '../src/cache/citation-graph-cache.js';
import { CitationDatabase } from '../src/cache/citation-sqlite-db.js';
import { OpenAlexClient } from '../src/citations/openalex-client.js';

test('CitationDatabase persists permanently, eliminates OpenAlex library cache busting, and reuses enrichment', async t => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'dinhtree-citdb-'));
    t.after(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    let currentNow = 1_700_000_000_000;
    const ioUtils = {
        exists: async p => {
            try { await access(p); return true; } catch { return false; }
        },
        makeDirectory: p => mkdir(p, { recursive: true }),
        readUTF8: p => readFile(p, 'utf8'),
        writeUTF8: async (p, data, opts = {}) => {
            if (opts.tmpPath) {
                await writeFile(opts.tmpPath, data, 'utf8');
                await rename(opts.tmpPath, p);
            }
            else {
                await writeFile(p, data, 'utf8');
            }
        },
    };

    let mirrorCalls = 0;
    const db = new CitationDatabase({
        dbPath: path.join(dir, 'dinhtree-citations.sqlite'),
        jsonRootPath: path.join(dir, 'db-json'),
        ioUtils,
        pathUtils: { join: path.join, parent: path.dirname, filename: path.basename },
        openSqlite: async () => null, // Use portable JSON adapter in Node tests
        onAfterWrite: () => { mirrorCalls += 1; },
        now: () => currentNow,
    });

    let oaFetchCalls = 0;
    let oaBatchCalls = 0;
    const openAlexClient = new OpenAlexClient({
        createAbortController: () => new AbortController(),
        fetch: async () => { throw new Error('unused'); },
    });
    openAlexClient.supports = () => true;
    openAlexClient.fetchReferences = async () => ({ status: 'unindexed', references: [] });
    openAlexClient.fetchWorkReferences = async ({ doi }) => {
        oaFetchCalls += 1;
        return {
            status: 'fetched',
            paperID: `w_${doi}`,
            focusCitationCount: 42,
            references: [{
                paperID: 'w999',
                openAlexID: 'w999',
                doi: '10.1000/shared-canon',
                title: 'Shared Canonical Paper',
                authors: ['Joan Robinson'],
                year: 1956,
            }],
        };
    };
    openAlexClient.fetchCitations = async () => ({ status: 'fetched', citations: [] });
    openAlexClient.fetchWorksByIDs = async ids => {
        oaBatchCalls += 1;
        return ids.map(id => ({
            paperID: id,
            openAlexID: id,
            doi: '10.1000/shared-canon',
            abstract: 'Enriched abstract stored permanently in DB.',
            venue: 'Review of Economic Studies',
            citationCount: 850,
            referencedWorks: ['w100'],
        }));
    };

    const libraryPapers = [
        { itemID: 1, key: 'KEY00001', libraryID: 1, title: 'Seed Paper One', doi: '10.1000/seed1', year: 2024 },
        { itemID: 2, key: 'KEY00002', libraryID: 1, title: 'Seed Paper Two', doi: '10.1000/seed2', year: 2025 },
    ];
    const graph = new CitationGraph({
        library: { listPapers: async () => [...libraryPapers] },
        providers: [{ id: 'openalex', client: openAlexClient, getAPIKey: () => '' }],
        cache: db,
        createCacheKey: createCitationCacheKey,
        now: () => currentNow,
    });
    graph.includeExternal = true;

    // 1. Initial fetch hits API and populates DB + enriched external paper row
    const first = await graph.getLibraryGraph({ libraryID: 1, focusItemID: 1 });
    await first.completion;
    assert.equal(oaFetchCalls, 1);
    assert.equal(oaBatchCalls, 1);
    assert.ok(mirrorCalls >= 1);

    // 2. Advance clock by 400 days AND add a brand new paper to Zotero library
    currentNow += 400 * 24 * 60 * 60 * 1_000;
    libraryPapers.push({
        itemID: 3,
        key: 'KEY00003',
        libraryID: 1,
        title: 'Brand New Library Addition',
        doi: '10.1000/new-addition',
        year: 2026,
    });

    // Must serve directly from permanent DB with ZERO API calls!
    const second = await graph.getLibraryGraph({ libraryID: 1, focusItemID: 1 });
    assert.equal(second.snapshot.servedFromDB, true);
    assert.equal(second.snapshot.status, 'complete');
    const secondFinal = await second.completion;
    assert.equal(oaFetchCalls, 1);
    assert.equal(oaBatchCalls, 1);
    assert.ok(secondFinal.nodes.some(n => n.doi === '10.1000/shared-canon'));

    // 3. Open Seed Paper Two referencing the SAME external paper `w999` -> enrichment skipped via DB!
    const third = await graph.getLibraryGraph({ libraryID: 1, focusItemID: 2 });
    const thirdFinal = await third.completion;
    assert.equal(oaFetchCalls, 2);
    assert.equal(oaBatchCalls, 1, 'Expected 0 extra batch API calls because w999 is already enriched in papers table');
    const sharedNode = thirdFinal.nodes.find(n => n.openAlexID === 'w999' || n.doi === '10.1000/shared-canon');
    assert.equal(sharedNode?.abstract, 'Enriched abstract stored permanently in DB.');
    assert.equal(sharedNode?.citationCount, 850);

    // 4. Manual forceRefresh explicitly re-fetches from network
    const forced = await graph.getLibraryGraph({ libraryID: 1, focusItemID: 1, forceRefresh: true });
    await forced.completion;
    assert.equal(oaFetchCalls, 3);

    // 5. DB stats and Obsidian vault snapshot export cleanly
    const stats = await db.getStats();
    assert.equal(stats.entries, 2);
    assert.ok(stats.papers >= 3);
    assert.ok(stats.edges >= 2);
    const snap = await db.buildVaultSnapshot();
    assert.equal(snap.schemaVersion, 1);
    assert.ok(Array.isArray(snap.papers) && snap.papers.length >= 3);
    assert.ok(Array.isArray(snap.edges) && snap.edges.length >= 2);

    // 6. Reopen DB from disk in a fresh instance and confirm zero data loss
    await db.close();
    const reopened = new CitationDatabase({
        dbPath: path.join(dir, 'dinhtree-citations.sqlite'),
        jsonRootPath: path.join(dir, 'db-json'),
        ioUtils,
        pathUtils: { join: path.join, parent: path.dirname, filename: path.basename },
        openSqlite: async () => null,
    });
    const reopenedStats = await reopened.getStats();
    assert.equal(reopenedStats.entries, 2);
    assert.equal(reopenedStats.papers, stats.papers);
    await reopened.close();
});

test('CitationDatabase supports SQLite mock adapter queries & legacy cache promotion cleanly', async () => {
    const tables = {
        provider_fetches: new Map(),
        papers: new Map(),
        citation_edges: new Map(),
    };
    const row = obj => ({ getResultByName: k => obj[k] });
    const fakeConn = {
        execute: async (sql, params = {}) => {
            if (/CREATE TABLE|CREATE INDEX/i.test(sql)) return [];
            if (/SELECT record_json FROM provider_fetches/i.test(sql)) {
                const hit = tables.provider_fetches.get(params.cacheKey);
                return hit ? [row({ record_json: hit })] : [];
            }
            if (/INSERT OR REPLACE INTO provider_fetches/i.test(sql)) {
                tables.provider_fetches.set(params.cacheKey, params.recordJSON);
                return [];
            }
            if (/SELECT COUNT\(\*\) AS c FROM (\w+)/i.test(sql)) {
                const tbl = /FROM (\w+)/i.exec(sql)[1];
                return [row({ c: tables[tbl]?.size || 0 })];
            }
            if (/SELECT \* FROM papers WHERE canonical_id/i.test(sql)) {
                const p = tables.papers.get(params.canonicalID);
                return p ? [row(p)] : [];
            }
            if (/INSERT OR REPLACE INTO papers/i.test(sql)) {
                tables.papers.set(params.canonicalID, {
                    canonical_id: params.canonicalID,
                    doi: params.doi,
                    arxiv_id: params.arxivID,
                    openalex_id: params.openAlexID,
                    isbn: params.isbn,
                    title: params.title,
                    authors_json: params.authorsJSON,
                    year: params.year,
                    venue: params.venue,
                    abstract: params.abstract,
                    citation_count: params.citationCount,
                    oa_pdf_url: params.oaPdfUrl,
                    referenced_works_json: params.referencedWorksJSON,
                    updated_at: params.updatedAt,
                });
                return [];
            }
            if (/INSERT OR REPLACE INTO citation_edges/i.test(sql)) {
                tables.citation_edges.set(`${params.sourceID}->${params.targetID}`, params);
                return [];
            }
            if (/SELECT \* FROM papers ORDER BY/i.test(sql)) {
                return [...tables.papers.values()].map(row);
            }
            if (/SELECT \* FROM citation_edges ORDER BY/i.test(sql)) {
                return [...tables.citation_edges.values()].map(v => row({
                    source_id: v.sourceID,
                    target_id: v.targetID,
                    providers_json: v.providersJSON,
                    in_text_count: v.inTextCount,
                }));
            }
            return [];
        },
        close: async () => {},
    };

    let promotedFromLegacy = false;
    const db = new CitationDatabase({
        dbPath: '/fake/dinhtree-citations.sqlite',
        jsonRootPath: '/fake/json',
        ioUtils: { exists: async () => false, makeDirectory: async () => {} },
        pathUtils: { join: path.posix.join, parent: path.posix.dirname, filename: path.posix.basename },
        openSqlite: async () => fakeConn,
        legacyCache: {
            get: async key => key === 'legacy-k1'
                ? { stale: true, record: { status: 'fetched', references: [], citations: [], fetchedAt: 100 } }
                : null,
        },
    });

    const hit = await db.get('legacy-k1');
    assert.equal(hit.stale, false);
    assert.equal(hit.record.status, 'fetched');
    promotedFromLegacy = tables.provider_fetches.has('legacy-k1');
    assert.equal(promotedFromLegacy, true);
    const stats = await db.getStats();
    assert.equal(stats.backend, 'sqlite');
    assert.equal(stats.entries, 1);
    await db.close();
});
