import test from 'node:test';
import assert from 'node:assert/strict';
import katex from 'katex';
import { reconstructSDTMathLaTeX } from '../src/pdf/pdfjs-math-reconstructor.js';

test('reconstructs underscore fraction bars, accents, scripts and equation tags cleanly for KaTeX', () => {
    const block = {
        type: 'math',
        content: [{ text: '(5) C_t + A_t = w_ij' }],
        anchor: { pageRects: [[0, 58, 80, 320, 120]] },
    };
    const geom = {
        pageIndex: 0,
        view: [0, 0, 612, 792],
        textItems: [
            { str: '(5)', x: 60, y: 90, width: 14, height: 11 },
            { str: 'C', x: 180, y: 90, width: 7, height: 11 },
            { str: 't', x: 188, y: 88, width: 4, height: 7.7 },
            { str: '+', x: 194, y: 90, width: 7, height: 11 },
            { str: 'A', x: 204, y: 90, width: 7, height: 11 },
            { str: '˙', x: 206, y: 93, width: 3, height: 11 },
            { str: 't', x: 211, y: 88, width: 4, height: 7.7 },
            { str: '=', x: 218, y: 90, width: 7, height: 11 },
            { str: 'w', x: 232, y: 95, width: 7, height: 11 },
            { str: '__', x: 230, y: 93.8, width: 13, height: 9.3 },
            { str: 'q', x: 231, y: 84, width: 6, height: 11 },
            { str: 'ij', x: 237, y: 82, width: 5, height: 7.7 },
        ],
        horizontalLines: [],
        vectorPaths: [],
    };
    const res = reconstructSDTMathLaTeX(block, new Map([[0, geom]]));
    assert.ok(res?.latex);
    assert.match(res.latex, /\\dot\{A\}_\{t\}/u);
    assert.match(res.latex, /\\frac\{w\}\{q_\{ij\}\}/u);
    assert.match(res.latex, /\\tag\{5\}/u);
    assert.doesNotThrow(() => katex.renderToString(res.latex, { displayMode: true, throwOnError: true, strict: 'error' }));
});

test('handles vector-line fractions, prime/angle symbols, and barless W/T stacking', () => {
    const block = {
        type: 'math',
        content: [{ text: 'u = u(W/PT, k), Eʹ 〈 0 (6)' }],
        anchor: { pageRects: [[0, 35, 680, 290, 720]] },
    };
    const geom = {
        pageIndex: 0,
        view: [0, 0, 612, 792],
        textItems: [
            { str: 'u', x: 38, y: 700, width: 5, height: 8 },
            { str: '=', x: 45, y: 700, width: 5, height: 8 },
            { str: 'u', x: 52, y: 700, width: 5, height: 8 },
            { str: '(', x: 58, y: 708, width: 4, height: 8 },
            { str: 'W', x: 64, y: 706, width: 7, height: 8 },
            { str: 'PT', x: 63, y: 694, width: 9, height: 8 },
            { str: ',', x: 74, y: 700, width: 3, height: 8 },
            { str: 'k', x: 79, y: 700, width: 5, height: 8 },
            { str: ')', x: 86, y: 708, width: 4, height: 8 },
            { str: ',', x: 92, y: 700, width: 3, height: 8 },
            { str: 'E', x: 98, y: 700, width: 5, height: 8 },
            { str: 'ʹ', x: 103, y: 703, width: 2, height: 7.3 },
            { str: '〈', x: 107, y: 700, width: 4, height: 8 },
            { str: '0', x: 113, y: 700, width: 5, height: 8 },
            { str: '(6)', x: 274, y: 700, width: 12, height: 8 },
        ],
        horizontalLines: [{ x1: 62.5, x2: 72.5, y: 701 }],
        vectorPaths: [{ bbox: [62.5, 700.8, 72.5, 701.3], isThinH: true, isThinV: false }],
    };
    const res = reconstructSDTMathLaTeX(block, new Map([[0, geom]]));
    assert.ok(res?.latex);
    assert.match(res.latex, /\\frac\{W\}\{PT\}/u);
    assert.match(res.latex, /E'<0/u);
    assert.match(res.latex, /\\tag\{6\}/u);
    assert.doesNotThrow(() => katex.renderToString(res.latex, { displayMode: true, throwOnError: true }));
});

test('returns null for corrupted CMap glyphs and vector-drawn equation ink', () => {
    const corrupted = {
        type: 'math',
        content: [{ text: 'I K 5 f ðp K ; S K Þ ð1Þ' }],
        anchor: { pageRects: [[0, 60, 500, 300, 530]] },
    };
    assert.equal(reconstructSDTMathLaTeX(corrupted, null), null);

    const vectorMath = {
        type: 'math',
        content: [{ text: '(17) for all j' }],
        anchor: { pageRects: [[0, 60, 520, 420, 560]] },
    };
    const geom = {
        pageIndex: 0,
        view: [0, 0, 612, 792],
        textItems: [{ str: '(17)', x: 63, y: 540, width: 20, height: 12 }],
        horizontalLines: [],
        vectorPaths: Array.from({ length: 8 }, (_, k) => ({
            bbox: [150 + k * 8, 530, 156 + k * 8, 548],
            isThinH: false,
            isThinV: false,
        })),
    };
    assert.equal(reconstructSDTMathLaTeX(vectorMath, new Map([[0, geom]])), null);
});

test('returns null when PDF.js geometry items preserve TeX control characters stripped from SDT text', () => {
    const block = {
        type: 'math',
        content: [{ text: 'pi t omega t 1 ULC' }],
        anchor: { pageRects: [[0, 50, 270, 310, 290]] },
    };
    const geom = {
        pageIndex: 0,
        view: [0, 0, 612, 792],
        textItems: [
            { str: '\u0003', x: 143, y: 276, width: 6, height: 10 },
            { str: '1', x: 151, y: 275, width: 5, height: 8 },
            { str: 'ω', x: 160, y: 276, width: 6, height: 10 },
            { str: '\u0002', x: 170, y: 276, width: 8, height: 10 },
        ],
        horizontalLines: [],
        vectorPaths: [],
    };
    assert.equal(reconstructSDTMathLaTeX(block, new Map([[0, geom]])), null);
});
