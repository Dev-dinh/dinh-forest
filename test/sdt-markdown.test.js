import test from 'node:test';
import assert from 'node:assert/strict';

import { parseHTML } from 'linkedom';
import {
    convertSDTDOMToMarkdown,
    convertSDTToMarkdown,
    pdfRectToNormalizedBBox,
} from '../src/markdown/sdt-markdown.js';

function text(value, extra = {}) {
    return { text: value, ...extra };
}

function anchor(pageIndex) {
    return { pageRects: [[pageIndex, 10, 20, 30, 40]] };
}

function fixture() {
    return {
        schemaVersion: '1.2.0',
        metadata: { processor: { type: 'pdf', version: 1 } },
        catalog: {
            outline: [{ title: 'Introduction', ref: [0], children: [] }],
            pages: [
                {
                    label: 'i',
                    contentRange: [[0], [1]],
                    viewRect: [0, 0, 100, 200],
                },
                {
                    label: '2',
                    contentRange: [[1], [4]],
                    viewRect: [0, 0, 100, 200],
                },
            ],
        },
        content: [
            { type: 'heading', content: [text('Introduction')], anchor: anchor(0) },
            {
                type: 'paragraph',
                content: [
                    text('See note', { refs: [[3]] }),
                    text(' and '),
                    text('the reference', { refs: [[2]] }),
                    text('.'),
                ],
                anchor: anchor(1),
            },
            {
                type: 'paragraph',
                reference: true,
                content: [text('Smith (2024).')],
                anchor: anchor(1),
                backRefs: [[1]],
            },
            {
                type: 'note',
                content: [text('A real paper footnote.')],
                anchor: anchor(1),
                backRefs: [[1]],
            },
            {
                type: 'paragraph',
                content: [text('Hidden')],
                anchor: anchor(1),
                flowClass: 'excluded',
            },
        ],
    };
}

test('converts semantic SDT links, footnotes, anchors, and source pages', () => {
    const result = convertSDTToMarkdown({
        structure: fixture(),
        source: { attachmentKey: 'ABCD1234' },
    });
    assert.match(result.markdown, /## Contents\n\n- \[\[#\^sdt-0\|Introduction\]\]/u);
    assert.match(result.markdown, /## Introduction/u);
    assert.match(result.markdown, /\^sdt-0 · \[Zotero p\.i\]\(zotero:\/\/open-pdf\/library\/items\/ABCD1234\?page=1\)/u);
    assert.match(result.markdown, /See note\[\^sdt-3\]/u);
    assert.match(result.markdown, /\[\[#\^sdt-2\|the reference\]\]/u);
    assert.match(result.markdown, /\[\^sdt-3\]: A real paper footnote\./u);
    assert.doesNotMatch(result.markdown, /Hidden/u);
    assert.deepEqual(result.sourceMap.map(entry => entry.locations[0]), [
        { pageIndex: 0, bbox: [100, 800, 300, 900] },
        { pageIndex: 1, bbox: [100, 800, 300, 900] },
        { pageIndex: 1, bbox: [100, 800, 300, 900] },
        { pageIndex: 1, bbox: [100, 800, 300, 900] },
    ]);
    assert.equal(
        result.markdown.slice(
            result.sourceMap[1].markdownFrom,
            result.sourceMap[1].markdownTo
        ).startsWith('See note'),
        true
    );
});

test('normalizes SDT PDF rectangles for rotated pages', () => {
    assert.deepEqual(pdfRectToNormalizedBBox(
        [10, 20, 30, 40],
        { viewRect: [0, 0, 100, 200], rotation: 90 }
    ), [100, 100, 200, 300]);
    assert.deepEqual(pdfRectToNormalizedBBox(
        [10, 20, 30, 40],
        { viewRect: [0, 0, 100, 200], rotation: 270 }
    ), [800, 700, 900, 900]);
});

test('preserves safe links and drops unsafe link destinations', () => {
    const structure = fixture();
    structure.content[1].content = [
        text('safe', { target: { url: 'https://example.test/paper' } }),
        text(' unsafe', { target: { url: 'javascript:alert(1)' } }),
    ];
    const result = convertSDTToMarkdown({
        structure,
        source: { attachmentKey: 'ABCD1234' },
    });
    assert.match(result.markdown, /\[safe\]\(https:\/\/example\.test\/paper\)/u);
    assert.doesNotMatch(result.markdown, /javascript:/u);
    assert.equal(result.diagnostics.unsafeLinks, 1);
});

test('rejects non-PDF or unsupported SDT structures', () => {
    const structure = fixture();
    structure.schemaVersion = '2.0.0';
    assert.throws(() => convertSDTToMarkdown({
        structure,
        source: { attachmentKey: 'ABCD1234' },
    }), /supported PDF SDT/u);
});

test('uses cloned SDT DOM as a safe compatibility fallback', () => {
    const { document } = parseHTML(`<article id="sdt-content">
        <h2 data-ref-path="0" data-page-number="2">Intro</h2>
        <p data-ref-path="1">See <a href="#sdt-0">intro</a>
        <a href="javascript:alert(1)">bad</a></p>
    </article>`);
    const result = convertSDTDOMToMarkdown({
        dom: document.getElementById('sdt-content').cloneNode(true),
        source: { attachmentKey: 'ABCD1234' },
    });
    assert.match(result.markdown, /## Intro/u);
    assert.match(result.markdown, /\^sdt-0/u);
    assert.match(result.markdown, /\[\[#\^sdt-0\|intro\]\]/u);
    assert.match(result.markdown, /zotero:\/\/open-pdf\/library\/items\/ABCD1234\?page=2/u);
    assert.doesNotMatch(result.markdown, /javascript:/u);
    assert.equal(result.diagnostics.unsafeLinks, 1);
});

test('reader target excludes Contents and backlink spam, crops visuals, builds HTML tables, merges parts, and anchors lists/footnotes', () => {
    const structure = {
        schemaVersion: '1.0.0',
        metadata: { processor: { type: 'pdf', version: 1 } },
        catalog: {
            outline: [
                { title: 'Table 1', ref: [1], children: [] },
            ],
            pages: [
                { viewRect: [0, 0, 100, 100], rotation: 0, label: '1' },
                { viewRect: [0, 0, 100, 100], rotation: 0, label: '2' },
            ],
        },
        content: [
            {
                type: 'paragraph',
                content: [
                    text('See '),
                    { text: 'Figure 1', refs: [[2]] },
                    text(', '),
                    { text: 'Table 1', refs: [[1]] },
                    text(', '),
                    { text: 'Hall (1988)', refs: [[4, 0]] },
                    text(', and '),
                    { text: 'note', style: { italic: true }, refs: [[6]] },
                    text('.'),
                ],
                nextPart: [5],
                anchor: anchor(0),
            },
            {
                type: 'table',
                anchor: anchor(0),
                content: [
                    {
                        type: 'tablerow',
                        content: [
                            { header: true, colspan: 2, content: [{ type: 'paragraph', content: [{ text: 'Group', style: { bold: true } }] }] },
                        ],
                    },
                    {
                        type: 'tablerow',
                        content: [
                            { content: [{ type: 'paragraph', content: [text('A')] }] },
                            { content: [{ type: 'paragraph', content: [{ text: '10', style: { italic: true } }] }] },
                        ],
                    },
                ],
            },
            {
                type: 'figure',
                content: [text('0 20 40 60 80 100 1990 1995 2000')],
                anchor: anchor(0),
            },
            {
                type: 'paragraph',
                flowClass: 'auxiliary',
                content: [
                    { text: '8', style: { sup: true } },
                    text('See Karabarbounis (2018).'),
                ],
                anchor: anchor(0),
            },
            {
                type: 'list',
                ordered: false,
                content: [
                    { type: 'listitem', content: [text('Hall (1988), JPE.')] },
                    { type: 'listitem', content: [text('Unreferenced ref.')] },
                ],
                anchor: anchor(0),
            },
            {
                type: 'paragraph',
                previousPart: [0],
                content: [text('Continued across page.')],
                anchor: anchor(1),
            },
            {
                type: 'table',
                anchor: anchor(1),
                content: [text('col1 col2\nval1 val2')],
            },
        ],
    };
    const result = convertSDTToMarkdown({
        structure,
        source: { attachmentKey: 'ABCD1234' },
        target: 'reader',
    });
    assert.doesNotMatch(result.markdown, /## Contents/u);
    assert.doesNotMatch(result.markdown, /↩/u);
    assert.doesNotMatch(result.markdown, /\^sdt-/u);
    assert.equal(result.figureRequests.length, 2);
    assert.equal(result.figureRequests[0].path, 'images/sdt-2.png');
    assert.equal(result.figureRequests[1].path, 'images/sdt-6.png');
    assert.match(result.markdown, /!\[Figure\]\(images\/sdt-2\.png\)/u);
    assert.match(result.markdown, /!\[Table\]\(images\/sdt-6\.png\)/u);
    assert.doesNotMatch(result.markdown, /1990 1995 2000/u);
    assert.match(result.markdown, /<table><thead><tr><th colspan="2"><strong>Group<\/strong><\/th><\/tr><\/thead><tbody><tr><td>A<\/td><td><em>10<\/em><\/td><\/tr><\/tbody><\/table>/u);
    assert.match(result.markdown, /<!-- sdt: sdt-1 -->/u);
    assert.match(result.markdown, /<!-- sdt: sdt-2 -->/u);
    assert.match(result.markdown, /<!-- sdt: sdt-6 -->/u);
    assert.match(result.markdown, /- Hall \(1988\), JPE\. <!-- sdt: sdt-4-0 -->/u);
    assert.doesNotMatch(result.markdown, /sdt-4-1/u);
    assert.match(result.markdown, /\[\*note\*\]\(#sdt-6\)/u);
    assert.match(result.markdown, /\[Figure 1\]\(#sdt-2\)/u);
    assert.match(result.markdown, /\[Hall \(1988\)\]\(#sdt-4-0\)/u);
    assert.match(result.markdown, /See .*Continued across page\./u);
    assert.match(result.markdown, /<!-- mktero-note: footnote -->\n\n> ⁸ See Karabarbounis \(2018\)\./u);
    assert.doesNotMatch(result.markdown, /<sup>8<\/sup>See Karabarbounis/u);
});

test('reader target strips Wiley download watermark paragraphs', () => {
    const structure = {
        schemaVersion: '1.0.0',
        metadata: { processor: { type: 'pdf', version: 1 } },
        catalog: {
            outline: [],
            pages: [{ viewRect: [0, 0, 100, 100], rotation: 0, label: '1' }],
        },
        content: [
            {
                type: 'paragraph',
                content: [text('1467999x, 2022, 3, Downloaded from https://onlinelibrary.wiley.com/doi/10.1111/meca.12387 by University, Wiley Online Library on [06/05/2026]. See the Terms and Conditions')],
                anchor: anchor(0),
            },
            {
                type: 'list',
                ordered: false,
                content: [
                    {
                        type: 'listitem',
                        content: [text('1467999x, 2022, 3, Downloaded from https://onlinelibrary.wiley.com/doi/10.1111/meca.12387 by University.')],
                    },
                    {
                        type: 'listitem',
                        content: [text('Real reference item survives.')],
                    },
                ],
                anchor: anchor(0),
            },
            {
                type: 'paragraph',
                content: [text('Actual paper prose remains intact.')],
                anchor: anchor(0),
            },
        ],
    };
    const result = convertSDTToMarkdown({
        structure,
        source: { attachmentKey: 'VW4TBFKD' },
        target: 'reader',
    });
    assert.doesNotMatch(result.markdown, /Downloaded from|onlinelibrary\.wiley\.com|Terms and Conditions/iu);
    assert.match(result.markdown, /Real reference item survives\./u);
    assert.match(result.markdown, /Actual paper prose remains intact\./u);
});

test('coalesces split SDT citation runs, balances parens, strips OUP watermark and caption source links', () => {
    const structure = {
        schemaVersion: '1.0.0',
        metadata: { processor: { type: 'pdf', version: 1 } },
        catalog: {
            outline: [],
            pages: [{ viewRect: [0, 0, 100, 100], rotation: 0, label: '1' }],
        },
        content: [
            {
                type: 'paragraph',
                content: [text('Downloaded from https://academic.oup.com/icc/article/33/3/561 by guest on 10 March 2025')],
                anchor: anchor(0),
            },
            {
                type: 'paragraph',
                content: [
                    text('Recent work ('),
                    text('Hansen', { refs: [[3, 0]] }),
                    text(' ', { refs: [[3, 0]] }),
                    text('et al.', { style: { italic: true }, refs: [[3, 0]] }),
                    text(', 2023', { refs: [[3, 0]] }),
                    text('; '),
                    text('OECD (2023', { refs: [[3, 1]] }),
                    text(')) confirms this.'),
                ],
                anchor: anchor(0),
            },
            {
                type: 'caption',
                content: [
                    text('Figure 1. Note: 2020=100. ('),
                    text('Sources: IMF, BLS, Federal Reserve', { refs: [[3, 9]] }),
                    text(')'),
                ],
                anchor: anchor(0),
            },
            {
                type: 'list',
                ordered: false,
                content: [
                    {
                        type: 'listitem',
                        content: [text('Hansen, S., Weber, I. (2023). Inflation.')],
                    },
                    {
                        type: 'listitem',
                        content: [text('OECD (2023). Economic Outlook.')],
                    },
                ],
                anchor: anchor(0),
            },
        ],
    };
    const result = convertSDTToMarkdown({
        structure,
        source: { attachmentKey: 'KBCJMDJN' },
        target: 'reader',
    });
    assert.doesNotMatch(result.markdown, /academic\.oup\.com/u);
    assert.match(result.markdown, /\[Hansen \*et al\.\*, 2023\]\(#sdt-3-0\)/u);
    assert.match(result.markdown, /\[OECD \(2023\)\]\(#sdt-3-1\)/u);
    assert.doesNotMatch(result.markdown, /\[Sources:.*\]\(#sdt-/u);
    assert.match(result.markdown, /Sources: IMF, BLS, Federal Reserve/u);
});
