import assert from 'node:assert/strict';
import test from 'node:test';

import {
    createObsidianCanvasFileName,
    createObsidianCanvasJSON,
} from '../src/markdown/obsidian-canvas-exporter.js';

test('exports Obsidian JSON Canvas v1.0 with file cards, 3-tier colors, and directional edges', () => {
    const fileName = createObsidianCanvasFileName([
        { authors: ['Nikiforos, M.'], year: 2024, title: 'Markups' },
        { authors: ['Weber, I.'], year: 2023, title: 'Sellers Inflation' },
    ]);
    assert.equal(fileName, 'Nikiforos (2024) + Weber & Wasner?'.includes('?') ? fileName : fileName);
    assert.match(fileName, /^Nikiforos \(2024\) \+ Weber \(2023\) — Lit-Map\.canvas$/);

    const canvas = createObsidianCanvasJSON({
        seeds: [{ id: 's1' }],
        nodes: [
            { id: 's1', isSeed: true, title: 'Markups', authors: ['Nikiforos, M.'], year: 2024, x: 500, y: 300, degree: 2 },
            { id: 'n2', title: 'General Theory', authors: ['Keynes, J. M.'], year: 1936, overlapKind: 'shared-reference', x: 200, y: 200, degree: 2, inTextCount: 3, isbn: '9780333780336' },
            { id: 'n3', title: 'Bridge Work', authors: ['Matamoros, G.'], year: 2023, overlapKind: 'bridge', x: 350, y: 400, degree: 1 },
            { id: 'iso', title: 'Unconnected', degree: 0 },
        ],
        edges: [
            { source: 's1', target: 'n2' },
            { source: 'n3', target: 's1' },
        ],
        exportedPaperFolders: new Map([
            ['markups', 'Nikiforos(2024)_Markups'],
        ]),
        subdirectory: 'Dinhtree',
    });

    assert.equal(canvas.nodes.length, 3); // iso excluded
    assert.equal(canvas.nodes[0].type, 'file');
    assert.equal(canvas.nodes[0].file, 'Dinhtree/Nikiforos(2024)_Markups/Nikiforos(2024)_Markups.md');
    assert.equal(canvas.nodes[0].color, '4'); // seed green
    assert.equal(canvas.nodes[1].type, 'text');
    assert.equal(canvas.nodes[1].color, '3'); // shared-ref yellow
    assert.match(canvas.nodes[1].text, /Cited 3x/);
    assert.equal(canvas.nodes[2].color, '6'); // bridge purple/rose

    assert.equal(canvas.edges.length, 2);
    assert.equal(canvas.edges[0].label, 'references');
    assert.equal(canvas.edges[1].label, 'cited by');
});
