import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMissingVisualRecoveryPlan } from '../src/pdf/pdfjs-visual-gap-detector.js';

test('recovers uncovered raster image boxes and places them right before matching Figure caption', () => {
    const blocks = [
        { type: 'paragraph', anchor: { pageRects: [[0, 60, 650, 500, 720]] }, content: [{ text: 'Intro prose above figure.' }] },
        { type: 'caption', anchor: { pageRects: [[0, 60, 210, 420, 230]] }, content: [{ text: 'Fig. 1 Inflation dynamics across regimes' }] },
        { type: 'paragraph', anchor: { pageRects: [[0, 60, 120, 500, 180]] }, content: [{ text: 'Discussion below caption.' }] },
    ];
    const pageGeometry = new Map([[0, {
        view: [0, 0, 595, 842],
        imageBoxes: [[80, 250, 480, 620]],
        vectorPaths: [],
        textItems: [],
    }]]);

    const plan = buildMissingVisualRecoveryPlan(blocks, pageGeometry, [{ viewRect: [0, 0, 595, 842], rotation: 0 }]);
    const beforeCap = plan.insertionsBeforeIndex.get(1) || [];
    assert.equal(beforeCap.length, 1);
    assert.equal(beforeCap[0].pageIndex, 0);
    assert.ok(beforeCap[0].bbox[1] >= 230);
    assert.ok(plan.claimedBoxesByPage.get(0).length >= 1);
});

test('skips images already covered by SDT figure/image blocks', () => {
    const blocks = [
        { type: 'image', anchor: { pageRects: [[0, 80, 250, 480, 620]] }, content: [] },
        { type: 'caption', anchor: { pageRects: [[0, 60, 210, 420, 230]] }, content: [{ text: 'Figure 1 Already present' }] },
    ];
    const pageGeometry = new Map([[0, {
        view: [0, 0, 595, 842],
        imageBoxes: [[82, 252, 478, 618]],
        vectorPaths: [],
        textItems: [],
    }]]);

    const plan = buildMissingVisualRecoveryPlan(blocks, pageGeometry, [{ viewRect: [0, 0, 595, 842], rotation: 0 }]);
    assert.equal(plan.insertionsBeforeIndex.size, 0);
    assert.equal(plan.insertionsAfterIndex.size, 0);
});

test('recovers uncovered vector chart clusters including axis lines', () => {
    const blocks = [
        { type: 'paragraph', anchor: { pageRects: [[0, 60, 680, 500, 740]] }, content: [{ text: 'As shown below:' }] },
        { type: 'caption', anchor: { pageRects: [[0, 60, 260, 350, 280]] }, content: [{ text: 'Figure 3 Profit rate trajectory' }] },
    ];
    const paths = Array.from({ length: 14 }, (_, i) => ({
        bbox: [100 + i * 18, 320 + (i % 3) * 14, 122 + i * 18, 342 + (i % 3) * 14],
        isThinH: false,
        isThinV: false,
    }));
    const pageGeometry = new Map([[0, {
        view: [0, 0, 595, 842],
        imageBoxes: [],
        vectorPaths: paths,
        textItems: [],
    }]]);

    const plan = buildMissingVisualRecoveryPlan(blocks, pageGeometry, [{ viewRect: [0, 0, 595, 842], rotation: 0 }]);
    const beforeCap = plan.insertionsBeforeIndex.get(1) || [];
    assert.equal(beforeCap.length, 1);
    assert.equal(beforeCap[0].source, 'vector-chart');
});
