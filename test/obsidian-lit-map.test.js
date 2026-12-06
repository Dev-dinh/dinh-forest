import test from 'node:test';
import assert from 'node:assert/strict';

import {
    createObsidianLitMapFileName,
    createObsidianLitMapMarkdown,
} from '../src/markdown/obsidian-lit-map.js';

test('createObsidianLitMapMarkdown renders multi-seed canon, frontier, bridges, wikilinks, and mermaid', () => {
    const seeds = [
        { id: '1:A', title: 'Markups and Inflation', authors: ['Michalis Nikiforos'], year: 2024, isSeed: true },
        { id: '1:B', title: 'Sellers Inflation', authors: ['Isabella Weber', 'Evan Wasner'], year: 2023, isSeed: true },
    ];
    const nodes = [
        ...seeds,
        {
            id: 'ext:kalecki',
            title: 'Theory of Economic Dynamics',
            authors: ['Michal Kalecki'],
            year: 1954,
            isbn: '9780415103787',
            overlapKind: 'shared-reference',
            seedOverlapCount: 2,
            inTextCount: 5,
            citationCount: 800,
        },
        {
            id: 'ext:bridge',
            title: 'Conflict Inflation Synthesis',
            authors: ['J. Smith'],
            year: 2024,
            doi: '10.1000/bridge',
            overlapKind: 'bridge',
            seedOverlapCount: 2,
            citationCount: 12,
        },
    ];
    const edges = [
        { source: '1:A', target: 'ext:kalecki' },
        { source: '1:B', target: 'ext:kalecki' },
        { source: '1:A', target: 'ext:bridge' },
        { source: 'ext:bridge', target: '1:B' },
    ];
    const folders = new Map([
        ['theory of economic dynamics', 'Kalecki(1954)_Theory of Economic Dynamics'],
    ]);
    const fileName = createObsidianLitMapFileName(seeds);
    assert.match(fileName, /^Nikiforos \(2024\) \+ Weber & Wasner \(2023\) — Lit-Map\.md$/);

    const md = createObsidianLitMapMarkdown({
        seeds,
        nodes,
        edges,
        exportedPaperFolders: folders,
        exportedAt: new Date('2026-11-27T00:00:00Z'),
    });
    assert.match(md, /type: lit-map/);
    assert.match(md, /shared_references: 1/);
    assert.match(md, /bridges: 1/);
    assert.match(md, /```mermaid/);
    assert.match(md, /\[\[Kalecki\(1954\)_Theory of Economic Dynamics\/Kalecki\(1954\)_Theory of Economic Dynamics\|Kalecki \(1954\)\]\]/);
    assert.match(md, /cited 5x/);
    assert.match(md, /ISBN:9780415103787/);
    assert.match(md, /https:\/\/doi\.org\/10\.1000\/bridge/);
});
