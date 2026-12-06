import test from 'node:test';
import assert from 'node:assert/strict';

import {
    classifyCitationRoles,
    computeColumnsPositions,
    computeGravityPositions,
    computeTimelinePositions,
    createCitationGraphRandom,
    extractAuthorSurname,
    filterCitationGraph,
    formatAPACitationLabel,
    formatFullAPACitation,
    seedCitationGraphPositions,
} from '../src/citations/citation-graph-layout.js';

test('seeds graph positions deterministically from stable node IDs', () => {
    const first = [{ id: 'doi:10.1/a' }, { id: 'doi:10.1/b' }];
    const second = [{ id: 'doi:10.1/b' }, { id: 'doi:10.1/a' }];
    seedCitationGraphPositions(first, { width: 900, height: 700 });
    seedCitationGraphPositions(second, { width: 900, height: 700 });
    const byID = nodes => new Map(nodes.map(node => [node.id, [node.x, node.y]]));
    assert.deepEqual(byID(first), byID(second));
    assert.notDeepEqual(byID(first).get('doi:10.1/a'), byID(first).get('doi:10.1/b'));
});

test('creates repeatable graph random sources independent of node order', () => {
    const first = createCitationGraphRandom([{ id: 'b' }, { id: 'a' }]);
    const second = createCitationGraphRandom([{ id: 'a' }, { id: 'b' }]);
    assert.deepEqual(
        Array.from({ length: 5 }, () => first()),
        Array.from({ length: 5 }, () => second())
    );
});

test('filters graph by direction, hop depth, year, and locality', () => {
    const nodes = [
        { id: 'focus', year: 2020, local: true, inDegree: 2 },
        { id: 'reference', year: 2018, local: true, inDegree: 3 },
        { id: 'second-hop', year: 2015, local: false, inDegree: 20 },
        { id: 'citing', year: 2024, local: false, inDegree: 1 },
    ];
    const edges = [
        { source: 'focus', target: 'reference' },
        { source: 'reference', target: 'second-hop' },
        { source: 'citing', target: 'focus' },
    ];
    const references = filterCitationGraph({
        nodes,
        edges,
        focusNodeID: 'focus',
        filters: { direction: 'references', hopDepth: 1 },
    });
    assert.deepEqual(references.nodes.map(node => node.id), ['focus', 'reference']);
    const citedBy = filterCitationGraph({
        nodes,
        edges,
        focusNodeID: 'focus',
        filters: {
            direction: 'cited-by',
            hopDepth: 1,
            yearFrom: 2021,
            locality: 'external',
        },
    });
    assert.deepEqual(citedBy.nodes.map(node => node.id), ['citing']);
    assert.deepEqual(citedBy.edges, []);
});

test('filters graph metadata without merging or mutating input nodes', () => {
    const nodes = [
        { id: 'a', type: 'article', authors: ['Ada'], source: 'Journal A', subjects: ['Economics'] },
        { id: 'b', type: 'book', authors: ['Bora'], source: 'Press B', subjects: ['History'] },
    ];
    const result = filterCitationGraph({
        nodes,
        edges: [],
        filters: {
            types: ['article'],
            authors: ['ada'],
            sources: ['journal a'],
            subjects: ['economics'],
        },
    });
    assert.deepEqual(result.nodes, [nodes[0]]);
    assert.equal(Object.hasOwn(nodes[0], 'x'), false);
});

test('computes monotonic timeline X coordinates by publication year and trailing n.d. bucket', () => {
    const nodes = [
        { id: 'old', year: 2010, degree: 1 },
        { id: 'focus', year: 2020, degree: 5 },
        { id: 'peer', year: 2020, degree: 2 },
        { id: 'new', year: 2026, degree: 1 },
        { id: 'nodate', year: 0, degree: 0 },
    ];
    const meta = computeTimelinePositions(nodes, { width: 900, height: 600, focusNodeID: 'focus' });
    assert.ok(nodes[0].x < nodes[1].x);
    assert.equal(nodes[1].x, nodes[2].x);
    assert.notEqual(nodes[1].y, nodes[2].y);
    assert.ok(nodes[2].x < nodes[3].x);
    assert.ok(nodes[3].x < nodes[4].x);
    assert.ok(meta.ticks.some(t => t.label === 'n.d.'));
});

test('formats APA node labels and full 7th-edition citations across author name styles', () => {
    assert.equal(extractAuthorSurname('Paul M. Sweezy'), 'Sweezy');
    assert.equal(extractAuthorSurname('Sweezy, Paul M.'), 'Sweezy');
    assert.equal(extractAuthorSurname('Birch K'), 'Birch');
    assert.equal(extractAuthorSurname('Schwartz HM'), 'Schwartz');
    assert.equal(extractAuthorSurname('Ludwig von Mises'), 'von Mises');

    assert.equal(
        formatAPACitationLabel({ authors: ['Paul M. Sweezy'], year: 1994, title: 'The Triumph of Financial Capital' }),
        'Sweezy (1994)'
    );
    assert.equal(
        formatAPACitationLabel({ authors: ['Paul M. Sweezy'], year: 1994, title: 'The Triumph of Financial Capital' }, { focus: true }),
        'Sweezy (1994) — The Triumph of Financial…'
    );
    assert.equal(
        formatAPACitationLabel({ authors: ['Costas Lapavitsas', 'Ivan Mendieta-Muñoz'], year: 2016 }),
        'Lapavitsas & Mendieta-Muñoz (2016)'
    );
    assert.equal(
        formatAPACitationLabel({ authors: ['John Bellamy Foster', 'Robert W. McChesney', 'R. Jamil Jonna'], year: 2011 }),
        'Foster et al. (2011)'
    );
    assert.equal(
        formatAPACitationLabel({ authors: [], year: 2020, title: 'Monopoly Capital at the Half-Century Mark' }),
        'Monopoly Capital… (2020)'
    );

    const apa = formatFullAPACitation({
        authors: ['Paul M. Sweezy'],
        year: 1994,
        title: 'The Triumph of Financial Capital.',
        venue: 'Monthly Review',
        doi: '10.14452/mr-046-02-1994-06_1',
    });
    assert.equal(
        apa,
        'Sweezy, P. M. (1994). The Triumph of Financial Capital. Monthly Review. https://doi.org/10.14452/mr-046-02-1994-06_1'
    );
});

test('computes ZotOpsi gravity pyramid and 3-column band positions', () => {
    const singleSideNodes = [
        { id: 'seed', year: 1994 },
        { id: 'c1', year: 2018, citationCount: 120 },
        { id: 'c2', year: 2020, citationCount: 60 },
        { id: 'c3', year: 2022, citationCount: 10 },
    ];
    const singleEdges = [
        { source: 'c1', target: 'seed' },
        { source: 'c2', target: 'seed' },
        { source: 'c3', target: 'seed' },
    ];
    computeGravityPositions(singleSideNodes, singleEdges, {
        width: 900,
        height: 600,
        focusNodeID: 'seed',
    });
    assert.equal(singleSideNodes[0].role, 'seed');
    assert.ok(singleSideNodes[0].ty < singleSideNodes[1].ty, 'Seed should sit at top apex above single-sided fan');

    const twoSideNodes = [
        { id: 'seed', year: 2000 },
        { id: 'ref1', year: 1985 },
        { id: 'cite1', year: 2015 },
    ];
    const twoEdges = [
        { source: 'seed', target: 'ref1' },
        { source: 'cite1', target: 'seed' },
    ];
    const roles = classifyCitationRoles(twoSideNodes, twoEdges, 'seed');
    assert.equal(roles.get('ref1'), 'reference');
    assert.equal(roles.get('cite1'), 'citation');

    const colsMeta = computeColumnsPositions(twoSideNodes, twoEdges, {
        width: 900,
        height: 600,
        focusNodeID: 'seed',
    });
    assert.equal(colsMeta.bands.length, 2);
    assert.ok(twoSideNodes[1].tx < twoSideNodes[0].tx);
    assert.ok(twoSideNodes[0].tx < twoSideNodes[2].tx);
});


test('filterCitationGraph includes neighbors of ALL active seeds at 1 hop and supports sharedOnly filter', () => {
    const nodes = [
        { id: '1:S1', isSeed: true, year: 2024 },
        { id: '1:S2', isSeed: true, year: 2023 },
        { id: 'refS1', year: 2010, seedOverlapCount: 1 },
        { id: 'citeS2', year: 2025, seedOverlapCount: 1 },
        { id: 'sharedRef', year: 2005, seedOverlapCount: 2, overlapKind: 'shared-reference' },
    ];
    const edges = [
        { source: '1:S1', target: 'refS1' },
        { source: 'citeS2', target: '1:S2' },
        { source: '1:S1', target: 'sharedRef' },
        { source: '1:S2', target: 'sharedRef' },
    ];
    const bothSeeds = filterCitationGraph({
        nodes,
        edges,
        focusNodeID: '1:S1',
        focusNodeIDs: ['1:S1', '1:S2'],
        filters: { direction: 'both', hopDepth: 1 },
    });
    assert.deepEqual(
        bothSeeds.nodes.map(n => n.id).sort(),
        ['1:S1', '1:S2', 'citeS2', 'refS1', 'sharedRef']
    );

    const sharedOnly = filterCitationGraph({
        nodes,
        edges,
        focusNodeID: '1:S1',
        focusNodeIDs: ['1:S1', '1:S2'],
        filters: { direction: 'both', hopDepth: 1, sharedOnly: true },
    });
    assert.deepEqual(
        sharedOnly.nodes.map(n => n.id).sort(),
        ['1:S1', '1:S2', 'sharedRef']
    );
});
