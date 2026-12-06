import assert from 'node:assert/strict';
import test from 'node:test';

import {
    detectCitationClusters,
    findShortestCitationPath,
    rankReadingGaps,
} from '../src/citations/citation-graph-layout.js';

test('rankReadingGaps prioritizes high-overlap frequent missing external papers', () => {
    const nodes = [
        { id: 's1', isSeed: true, external: false, degree: 3 },
        { id: 'inlib', external: false, degree: 3, seedOverlapCount: 2, citationCount: 500 },
        { id: 'extLow', external: true, degree: 1, seedOverlapCount: 1, inTextCount: 0, citationCount: 10 },
        { id: 'extHigh', external: true, degree: 2, seedOverlapCount: 2, inTextCount: 5, citationCount: 200 },
    ];
    const ranked = rankReadingGaps(nodes);
    assert.equal(ranked.length, 2);
    assert.equal(ranked[0].node.id, 'extHigh');
    assert.ok(ranked[0].score > ranked[1].score);
});

test('detectCitationClusters groups connected components and findShortestCitationPath finds shortest path', () => {
    const nodes = [
        { id: 'A', title: 'Inflation dynamics and markups', degree: 2 },
        { id: 'B', title: 'Markup pricing evidence', degree: 2 },
        { id: 'C', title: 'Profit inflation survey', degree: 1 },
        { id: 'D', title: 'Monetary policy tightening', degree: 1 },
    ];
    const edges = [
        { source: 'A', target: 'B' },
        { source: 'B', target: 'C' },
        { source: 'C', target: 'D' },
    ];
    const clusters = detectCitationClusters(nodes, edges);
    assert.equal(clusters.size, 4);
    assert.ok(clusters.get('A').color.startsWith('#'));

    const path = findShortestCitationPath(nodes, edges, 'A', 'D');
    assert.deepEqual(path.nodeIDs, ['A', 'B', 'C', 'D']);
    assert.equal(path.edgeKeys.has('B->C'), true);
    assert.equal(findShortestCitationPath(nodes, edges, 'A', 'Z'), null);
});
