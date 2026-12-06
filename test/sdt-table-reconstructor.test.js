import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { reconstructSDTTableHTML } from '../src/markdown/sdt-table-reconstructor.js';
import { tableElementToCSV } from '../src/markdown/markdown-table-export.js';

test('reconstructs structured HTML table with collinear rules and colspan headers', () => {
    const block = {
        type: 'table',
        content: [{ text: 'Year Group Value A Value B 2020 Alpha 12.5 34.0 2021 Beta 15.2 41.1' }],
        anchor: {
            pageRects: [[0, 40, 200, 340, 310]],
        },
    };
    const geom = {
        pageIndex: 0,
        view: [0, 0, 612, 792],
        textItems: [
            { str: 'Group Metrics', x: 205, y: 295, width: 100, height: 9 },
            { str: 'Year', x: 50, y: 278, width: 25, height: 9 },
            { str: 'Group', x: 110, y: 278, width: 32, height: 9 },
            { str: 'Value A', x: 190, y: 278, width: 40, height: 9 },
            { str: 'Value B', x: 275, y: 278, width: 40, height: 9 },
            { str: '2020', x: 50, y: 255, width: 25, height: 9 },
            { str: 'Alpha', x: 110, y: 255, width: 30, height: 9 },
            { str: '12.5', x: 198, y: 255, width: 24, height: 9 },
            { str: '34.0', x: 282, y: 255, width: 24, height: 9 },
            { str: '2021', x: 50, y: 235, width: 25, height: 9 },
            { str: 'Beta', x: 110, y: 235, width: 25, height: 9 },
            { str: '15.2', x: 198, y: 235, width: 24, height: 9 },
            { str: '41.1', x: 282, y: 235, width: 24, height: 9 },
        ],
        // Collinear split horizontal header rules + divider between Group Metrics super-header and sub-headers
        horizontalLines: [
            { x1: 42, x2: 180, y: 308 },
            { x1: 180.5, x2: 335, y: 308.1 },
            { x1: 185, x2: 335, y: 288 },
            { x1: 42, x2: 335, y: 271 },
            { x1: 42, x2: 335, y: 225 },
        ],
        verticalLines: [],
    };
    const html = reconstructSDTTableHTML(block, new Map([[0, geom]]));
    assert.ok(html, 'expected HTML table');
    assert.match(html, /<table><thead>[\s\S]*<\/thead><tbody>[\s\S]*<\/tbody><\/table>/u);
    assert.match(html, /colspan="/u);

    const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
    const csv = tableElementToCSV(document.querySelector('table'));
    assert.match(csv, /2020,Alpha,12\.5,34\.0/u);
    assert.match(csv, /2021,Beta,15\.2,41\.1/u);
});

test('rejects misclassified prose + equation paragraphs as null fallback', () => {
    const proseBlock = {
        type: 'table',
        content: [{
            text: 'decline. To see why the wage rate declines rewrite (25c) as . By Proposition 3 the expression is positive.',
        }],
        anchor: { pageRects: [[0, 60, 395, 558, 449]] },
    };
    const geom = {
        pageIndex: 0,
        view: [0, 0, 612, 792],
        textItems: [
            { str: 'But then output =', x: 63, y: 440, width: 90, height: 11 },
            { str: '; investment =', x: 205, y: 440, width: 80, height: 11 },
            { str: '; consumption =', x: 355, y: 440, width: 85, height: 11 },
            { str: 'decline. To see why the wage rate declines rewrite (25c) as', x: 63, y: 420, width: 250, height: 11 },
            { str: '.', x: 420, y: 420, width: 4, height: 11 },
            { str: 'By', x: 540, y: 420, width: 15, height: 11 },
            { str: 'Proposition 3 the expression', x: 63, y: 402, width: 140, height: 11 },
            { str: 'is positive constant, independent of', x: 230, y: 402, width: 165, height: 11 },
            { str: ', therefore', x: 430, y: 402, width: 48, height: 11 },
        ],
        horizontalLines: [{ x1: 210, x2: 222, y: 430 }], // tiny equation fraction bar, not a table rule
        verticalLines: [],
    };
    const html = reconstructSDTTableHTML(proseBlock, new Map([[0, geom]]));
    assert.equal(html, null);
});

test('strips Wiley and publisher download boilerplate from rotated tables', () => {
    const block = {
        type: 'table',
        content: [{ text: 'Table 3 Sector Value 2020 Manufacturing 12.4 2021 Services 14.8' }],
        anchor: {
            pageRects: [[0, 120, 150, 240, 620]],
        },
    };
    const rotTransform = [0, 9, -9, 0, 150, 200]; // 90 deg CCW rotated
    const geom = {
        pageIndex: 0,
        view: [0, 0, 612, 792],
        textItems: [
            { str: 'Sector', x: 140, y: 180, width: 32, height: 9, angle: 90, transform: rotTransform },
            { str: '2020', x: 140, y: 310, width: 22, height: 9, angle: 90, transform: rotTransform },
            { str: '2021', x: 140, y: 410, width: 22, height: 9, angle: 90, transform: rotTransform },
            { str: 'Manufacturing', x: 165, y: 180, width: 65, height: 9, angle: 90, transform: rotTransform },
            { str: '12.4', x: 165, y: 310, width: 20, height: 9, angle: 90, transform: rotTransform },
            { str: '13.1', x: 165, y: 410, width: 20, height: 9, angle: 90, transform: rotTransform },
            { str: 'Services', x: 188, y: 180, width: 42, height: 9, angle: 90, transform: rotTransform },
            { str: '11.2', x: 188, y: 310, width: 20, height: 9, angle: 90, transform: rotTransform },
            { str: '14.8', x: 188, y: 410, width: 20, height: 9, angle: 90, transform: rotTransform },
            {
                str: '1467999x, 2022, 3, Downloaded from https://onlinelibrary.wiley.com/doi/10.1111/meca.12387, Wiley Online Library on [01/01/2025]. See the Terms and Conditions',
                x: 215,
                y: 170,
                width: 390,
                height: 7,
                angle: 90,
                transform: rotTransform,
            },
        ],
        horizontalLines: [],
        verticalLines: [],
    };
    const html = reconstructSDTTableHTML(block, new Map([[0, geom]]));
    assert.ok(html, 'expected reconstructed rotated HTML table');
    assert.doesNotMatch(html, /Downloaded from|onlinelibrary\.wiley|Terms and Conditions/iu);
    assert.match(html, /Manufacturing/u);
    assert.match(html, /Services/u);
});

test('strips multi-line trailing Notes prose block from reconstructed table', () => {
    const block = {
        type: 'table',
        content: [{ text: 'Table 4 Sector 2020 2021 Mfg 10.1 11.2 Svc 9.3 9.8' }],
        anchor: {
            pageRects: [[0, 60, 400, 540, 700]],
        },
    };
    const geom = {
        pageIndex: 0,
        view: [0, 0, 612, 792],
        textItems: [
            { str: 'Sector', x: 70, y: 680, width: 40, height: 9 },
            { str: '2020', x: 260, y: 680, width: 25, height: 9 },
            { str: '2021', x: 400, y: 680, width: 25, height: 9 },
            { str: 'Mfg', x: 70, y: 660, width: 30, height: 9 },
            { str: '10.1', x: 260, y: 660, width: 22, height: 9 },
            { str: '11.2', x: 400, y: 660, width: 22, height: 9 },
            { str: 'Svc', x: 70, y: 642, width: 30, height: 9 },
            { str: '9.3', x: 260, y: 642, width: 22, height: 9 },
            { str: '9.8', x: 400, y: 642, width: 22, height: 9 },
            { str: 'Notes: Total profitability is the sum of operating and nonoperating', x: 70, y: 615, width: 320, height: 8 },
            { str: 'income, less income taxes and interest payments relative to assets.', x: 70, y: 602, width: 310, height: 8 },
        ],
        horizontalLines: [],
        verticalLines: [],
    };
    const html = reconstructSDTTableHTML(block, new Map([[0, geom]]));
    assert.ok(html, 'expected reconstructed HTML table');
    assert.doesNotMatch(html, /Notes:|Total profitability|less income taxes/iu);
    assert.match(html, /Mfg/u);
    assert.match(html, /Svc/u);
});
