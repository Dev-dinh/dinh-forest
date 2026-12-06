import test from 'node:test';
import assert from 'node:assert/strict';
import {
    buildPageVectorRecoveryPlan,
    decodeSDTTextMapRuns,
    detectInlineVectorGaps,
    renderPathsToSVG,
} from '../src/pdf/pdfjs-vector-ink-detector.js';

test('renders crisp borderless SVG without background fill rect', () => {
    const svg = renderPathsToSVG([
        {
            bbox: [10, 10, 26, 22],
            subpaths: [[{ op: 'M', pts: [[10, 20]] }, { op: 'L', pts: [[24, 12]] }]],
            fill: 'none',
            stroke: '#1c1917',
            strokeWidth: 1.2,
        },
    ], [10, 10, 26, 22], {
        textItems: [{ str: '(19a)', x: 2, y: 12, width: 18, height: 10 }],
    });
    assert.ok(svg);
    assert.equal(svg.mimeType, 'image/svg+xml');
    const xml = new TextDecoder().decode(svg.data);
    assert.match(xml, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/u);
    assert.match(xml, /<path /u);
    assert.match(xml, /\(19a\)/u);
    assert.doesNotMatch(xml, /<rect /u);
});

test('detects line-wrapped inline gaps and filters multi-segment thin horizontal table rules', () => {
    const textMap = JSON.stringify([
        [0, 0, 72, 560, 130, 572, 10, 10, 10, 10, 10],
        [0, 0, 140, 542, 160, 554, 10, 10],
    ]);
    assert.equal(decodeSDTTextMapRuns(textMap).length, 7);

    const blocks = [
        {
            type: 'paragraph',
            content: [{ text: 'defined by .', anchor: { textMap } }],
            anchor: { pageRects: [[0, 70, 540, 200, 575]] },
        },
        {
            type: 'paragraph',
            flowClass: 'auxiliary',
            content: [{ text: '(19a)' }],
            anchor: { pageRects: [[0, 63, 210, 88, 222]] },
        },
    ];
    const geom = {
        pageIndex: 0,
        view: [0, 0, 612, 792],
        textItems: [
            { str: '(19a)', x: 63, y: 212, width: 24, height: 11 },
        ],
        vectorPaths: [
            // Wrapped inline equation on line y=542 before x=140
            { bbox: [76, 543, 92, 553], subpaths: [[{ type: 'M', x: 76, y: 543 }, { type: 'L', x: 92, y: 553 }]], fill: '#1c1917', stroke: 'none', strokeWidth: 0, isThinH: false, isThinV: false },
            { bbox: [96, 543, 128, 553], subpaths: [[{ type: 'M', x: 96, y: 543 }, { type: 'L', x: 128, y: 553 }]], fill: '#1c1917', stroke: 'none', strokeWidth: 0, isThinH: false, isThinV: false },
            // Multi-segment thin horizontal table divider that must be ignored
            { bbox: [108, 483.9, 210, 484.8], subpaths: [[{ type: 'M', x: 108, y: 484 }, { type: 'L', x: 210, y: 484 }]], fill: '#1c1917', stroke: 'none', strokeWidth: 0, isThinH: true, isThinV: false },
            { bbox: [210, 483.9, 320, 484.8], subpaths: [[{ type: 'M', x: 210, y: 484 }, { type: 'L', x: 320, y: 484 }]], fill: '#1c1917', stroke: 'none', strokeWidth: 0, isThinH: true, isThinV: false },
            { bbox: [320, 483.9, 430, 484.8], subpaths: [[{ type: 'M', x: 320, y: 484 }, { type: 'L', x: 430, y: 484 }]], fill: '#1c1917', stroke: 'none', strokeWidth: 0, isThinH: true, isThinV: false },
            // Stub equation aligned with (19a)
            { bbox: [240, 210, 270, 224], subpaths: [[{ type: 'M', x: 240, y: 210 }, { type: 'L', x: 270, y: 224 }]], fill: '#1c1917', stroke: 'none', strokeWidth: 0, isThinH: false, isThinV: false },
            { bbox: [276, 210, 320, 224], subpaths: [[{ type: 'M', x: 276, y: 210 }, { type: 'L', x: 320, y: 224 }]], fill: '#1c1917', stroke: 'none', strokeWidth: 0, isThinH: false, isThinV: false },
        ],
    };

    const pageGeometry = new Map([[0, geom]]);
    const plan = buildPageVectorRecoveryPlan([blocks], pageGeometry);
    assert.equal(plan.inlineGapsByBlockRef.size, 1);
    assert.equal(plan.recoveredByBlockRef.has('1'), true);
    assert.equal(plan.insertionsAfterRef.size, 0, 'thin multi-segment rule must not become unanchored equation');

    // Callers calling detectInlineVectorGaps separately with plan.coveredBoxesByPage still succeed cleanly
    const directGaps = detectInlineVectorGaps(blocks[0].content, pageGeometry, plan.coveredBoxesByPage);
    assert.equal(directGaps.size, 1);
});
