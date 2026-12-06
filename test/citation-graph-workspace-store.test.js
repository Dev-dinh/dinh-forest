import test from 'node:test';
import assert from 'node:assert/strict';
import {
    CitationGraphWorkspaceStore,
    createSeedsKey,
    createWorkspaceMarkdownSummary,
    parseWorkspaceJSON,
    serializeWorkspaceJSON,
} from '../src/cache/citation-graph-workspace-store.js';

test('workspace serialization, Markdown summary & disk store round-trip cleanly', async () => {
    const files = new Map();
    const store = new CitationGraphWorkspaceStore({
        baseDir: '/tmp/ws',
        ioutils: {
            async makeDirectory() {},
            async readUTF8(path) {
                if (!files.has(path)) throw new Error('ENOENT');
                return files.get(path);
            },
            async writeUTF8(path, content) { files.set(path, content); },
            async remove(path) { files.delete(path); },
        },
        pathUtils: { join: (...p) => p.join('/') },
    });

    const seedsKey = createSeedsKey([20, 10]);
    assert.equal(seedsKey, 'items:10,20|ext:');

    const saved = await store.saveWorkspace({
        name: 'Profitability & Market Power',
        libraryID: 1,
        seedItemIDs: [10, 20],
        snapshot: {
            nodes: [
                { id: '1:10', itemID: 10, isSeed: true, title: 'Seed A', year: 2026 },
                { id: '1:20', itemID: 20, isSeed: true, title: 'Seed B', year: 2022 },
                {
                    id: '1:30',
                    itemID: 30,
                    title: 'De Loecker 2020',
                    year: 2020,
                    doi: '10.1093/qje/qjz041',
                    overlapKind: 'shared-reference',
                    seedOverlapCount: 2,
                    sources: ['openalex', 'pdf'],
                },
            ],
            edges: [{ source: '1:10', target: '1:30' }],
        },
        uiState: { layoutMode: 'columns' },
        auto: false,
    });

    assert.ok(saved.id);
    const hit = await store.findBySeedsKey(seedsKey);
    assert.equal(hit.name, 'Profitability & Market Power');
    assert.equal(hit.uiState.layoutMode, 'columns');
    assert.equal(hit.snapshot.nodes.length, 3);

    const parsed = parseWorkspaceJSON(serializeWorkspaceJSON(hit));
    assert.equal(parsed.seedsKey, seedsKey);

    const md = createWorkspaceMarkdownSummary(hit, { jsonFileName: 'profit.graph.json' });
    assert.match(md, /Profitability & Market Power/);
    assert.match(md, /In Zotero Library:\*\* 3 \/ 3/);
    assert.match(md, /PDF Verification:\*\* 1 \/ 1 verified/);
    assert.match(md, /profit\.graph\.json/);

    const list = await store.listWorkspaces();
    assert.equal(list.length, 1);

    await store.deleteWorkspace(saved.id);
    assert.equal((await store.listWorkspaces()).length, 0);
});
