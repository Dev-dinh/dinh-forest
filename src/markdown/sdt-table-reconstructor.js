import { decodeSDTTextMapRuns } from '../pdf/pdfjs-vector-ink-detector.js';

const MAX_TABLE_HTML_ROWS = 400;
const MAX_TABLE_HTML_COLS = 40;

/**
 * Reconstruct a structured HTML `<table>` from a Zotero SDT `table` block using
 * PDF.js text coordinates + ruling lines (or SDT `anchor.textMap` fallback).
 *
 * Returns an HTML string (`<table>...</table>`) when structural confidence is
 * high enough for clean Copy Markdown / Copy CSV export, or `null` so the caller
 * falls back cleanly to a visual crop.
 */
export function detectTableCropRotation(block, pageGeometryOrMap = null) {
    if (!block || block.type !== 'table' || !pageGeometryOrMap) return 0;
    const rects = Array.isArray(block?.anchor?.pageRects) ? block.anchor.pageRects : [];
    const primary = rects.find(pr => Array.isArray(pr) && pr.length >= 5);
    if (!primary) return 0;
    const [pageIndex, rx1, ry1, rx2, ry2] = primary;
    const geom = pageGeometryOrMap instanceof Map
        ? pageGeometryOrMap.get(pageIndex)
        : (pageGeometryOrMap?.pageIndex === pageIndex ? pageGeometryOrMap : null);
    if (!geom?.textItems?.length) return 0;
    const box = [Math.min(rx1, rx2) - 6, Math.min(ry1, ry2) - 6, Math.max(rx1, rx2) + 6, Math.max(ry1, ry2) + 6];
    let ccw90 = 0;
    let cw90 = 0;
    let upright = 0;
    for (const item of geom.textItems) {
        if (!item?.str?.trim()) continue;
        if (item.x < box[0] || item.x > box[2] || item.y < box[1] || item.y > box[3]) continue;
        const angle = Number(item.angle) || 0;
        if (Math.abs(angle - 90) <= 15) ccw90++;
        else if (Math.abs(angle + 90) <= 15 || Math.abs(angle - 270) <= 15) cw90++;
        else upright++;
    }
    const total = ccw90 + cw90 + upright;
    if (total < 4) return 0;
    if (ccw90 / total >= 0.6) return 90;
    if (cw90 / total >= 0.6) return 270;
    return 0;
}

export function reconstructSDTTableHTML(block, pageGeometryOrMap = null) {
    if (!block || block.type !== 'table') return null;
    const rawPlainText = collectPlainText(block).trim();
    const pages = collectTablePages(block, pageGeometryOrMap);
    if (!pages.length) return null;

    let combinedHeaderRows = null;
    const combinedBodyRows = [];
    let targetColCount = 0;

    for (const entry of pages) {
        const parsed = reconstructSinglePageTable(entry);
        if (!parsed) return null;
        if (!combinedHeaderRows) {
            combinedHeaderRows = parsed.headerRows;
            targetColCount = parsed.colCount;
        }
        else if (parsed.colCount === targetColCount) {
            // Skip repeated running page header rows when continuing across pages.
            const firstSig = rowSignature(parsed.headerRows[0]);
            const baseSig = rowSignature(combinedHeaderRows[0]);
            if (firstSig !== baseSig) {
                for (const hRow of parsed.headerRows) {
                    combinedBodyRows.push(hRow);
                }
            }
        }
        else {
            return null;
        }
        combinedBodyRows.push(...parsed.bodyRows);
    }

    if (!combinedHeaderRows?.length || !combinedBodyRows.length || targetColCount < 2) {
        return null;
    }
    if (combinedHeaderRows.length + combinedBodyRows.length > MAX_TABLE_HTML_ROWS
        || targetColCount > MAX_TABLE_HTML_COLS) {
        return null;
    }

    // Check total recovered fill and text preservation ratio vs original SDT text.
    const allCells = [
        ...combinedHeaderRows.flat(),
        ...combinedBodyRows.flat(),
    ];
    const nonEmptyCells = allCells.filter(cell => cell?.text?.trim());
    const nonEmptyCount = nonEmptyCells.length;
    const totalSlots = Math.max(1, (combinedHeaderRows.length + combinedBodyRows.length) * targetColCount);
    if (nonEmptyCount / totalSlots < 0.3) return null;

    // Reject prose paragraphs misclassified as `table` by SDT (e.g. prose + equation line).
    const totalRows = combinedHeaderRows.length + combinedBodyRows.length;
    const standaloneNumericCellCount = nonEmptyCells.filter(cell => (
        /^(?:na|n\/a|[-–—−$+(]?\d[\d,.]*[)%*]?)$/iu.test(cell.text.trim())
    )).length;
    const anyDigitCellCount = nonEmptyCells.filter(cell => /\d/u.test(cell.text)).length;
    const totalWords = nonEmptyCells.reduce((sum, cell) => sum + cell.text.trim().split(/\s+/u).length, 0);
    const meanWordsPerCell = nonEmptyCount ? totalWords / nonEmptyCount : 0;
    const minTableRuleW = Math.max(40, (pages[0] ? (pages[0].rect[2] - pages[0].rect[0]) * 0.2 : 40));
    const hasExplicitTableRules = pages.some(p => (
        (p.horizontalLines || []).filter(l => (l.x2 - l.x1) >= minTableRuleW).length >= 2
        || (p.verticalLines?.length || 0) >= 2
    ));
    const sentenceLikeCount = nonEmptyCells.filter(cell => (
        /[=;]\s*$/u.test(cell.text.trim())
        || /^\s*[.,;]/u.test(cell.text.trim())
        || /\b(?:to see|by proposition|therefore|rewrite)\b/iu.test(cell.text)
    )).length;
    if (totalRows <= 4 && !hasExplicitTableRules && standaloneNumericCellCount === 0 && (meanWordsPerCell >= 3.2 || sentenceLikeCount > 0)) {
        return null;
    }
    if (meanWordsPerCell >= 6.5 && anyDigitCellCount / Math.max(1, nonEmptyCount) < 0.15) {
        return null;
    }
    const oneTwoCharCells = nonEmptyCells.filter(cell => /^[A-Za-z]{1,2}$/u.test(cell.text.trim())).length;
    if (nonEmptyCount >= 6 && oneTwoCharCells / nonEmptyCount > 0.35) {
        return null;
    }

    if (rawPlainText.length >= 20) {
        const reconstructedChars = allCells
            .map(cell => (cell?.text || '').replace(/\s+/gu, ''))
            .join('').length;
        const originalChars = rawPlainText.replace(/\s+/gu, '').length;
        if (originalChars > 0 && reconstructedChars / originalChars < 0.72) {
            return null;
        }
    }

    return serializeHTMLTable(combinedHeaderRows, combinedBodyRows, targetColCount);
}

function collectTablePages(block, pageGeometryOrMap) {
    const rects = Array.isArray(block?.anchor?.pageRects) ? block.anchor.pageRects : [];
    const tokensFromTextMap = extractTokensFromBlockTextMap(block);
    const out = [];

    if (rects.length && pageGeometryOrMap) {
        for (const pr of rects) {
            if (!Array.isArray(pr) || pr.length < 5) continue;
            const pageIndex = pr[0];
            const rect = [pr[1], pr[2], pr[3], pr[4]];
            const geom = pageGeometryOrMap instanceof Map
                ? pageGeometryOrMap.get(pageIndex)
                : (pageGeometryOrMap?.pageIndex === pageIndex ? pageGeometryOrMap : null);
            const rawHLines = mergeCollinearHorizontalLines(geom?.horizontalLines || []);
            const rawVLines = mergeCollinearVerticalLines(geom?.verticalLines || []);
            // Expand slightly right/bottom for multi-column tables whose SDT rect clipped the rightmost col,
            // while keeping bottom padding tight enough to avoid pulling footnotes below the table.
            let expanded = [rect[0] - 4, rect[1] - 1.5, rect[2] + 32, rect[3] + 3];
            const pageHLines = filterLinesInBox(rawHLines, [expanded[0], expanded[1] - 4, expanded[2], expanded[3] + 10]);
            const rectW = Math.max(1, rect[2] - rect[0]);
            const tableWideTopRule = pageHLines
                .filter(l => (l.x2 - l.x1) >= rectW * 0.45 && l.y >= rect[3] - 10 && l.y <= rect[3] + 12)
                .sort((a, b) => b.y - a.y)[0];
            if (tableWideTopRule) {
                expanded[3] = Math.min(expanded[3], tableWideTopRule.y + 0.5);
                expanded[2] = Math.max(expanded[2], tableWideTopRule.x2 + 2);
            }
            const pageVLines = filterLinesInBox(rawVLines, expanded);
            let tokens = geom?.textItems?.length
                ? extractTokensFromGeometry(geom.textItems, expanded)
                : tokensFromTextMap.filter(tok => tok.pageIndex === pageIndex);
            if (!tokens.length) continue;
            const rot = detectTokensRotation(tokens);
            if (rot === 90 || rot === 270) {
                const tightBox = [
                    Math.min(rect[0], ...tokens.map(t => t.x1)) - 4,
                    Math.min(rect[1], ...tokens.map(t => t.y1)) - 4,
                    Math.max(rect[2], ...tokens.map(t => t.x2)) + 4,
                    Math.max(rect[3], ...tokens.map(t => t.y2)) + 4,
                ];
                const allHLines = filterLinesInBox(rawHLines, tightBox);
                const allVLines = filterLinesInBox(rawVLines, tightBox);
                out.push(rotateTablePageEntry({
                    pageIndex,
                    rect: tightBox,
                    tokens,
                    horizontalLines: allHLines,
                    verticalLines: allVLines,
                }, rot));
                continue;
            }
            expanded = [
                Math.min(expanded[0], ...tokens.map(t => t.x1)),
                expanded[1],
                Math.max(rect[2] + 4, ...tokens.map(t => t.x2)),
                expanded[3],
            ];
            out.push({
                pageIndex,
                rect: expanded,
                tokens,
                horizontalLines: filterLinesInBox(pageHLines, expanded),
                verticalLines: pageVLines,
            });
        }
    }

    if (!out.length && tokensFromTextMap.length) {
        const byPage = new Map();
        for (const tok of tokensFromTextMap) {
            const list = byPage.get(tok.pageIndex) || [];
            list.push(tok);
            byPage.set(tok.pageIndex, list);
        }
        for (const [pageIndex, tokens] of byPage) {
            const bbox = unionTokenBoxes(tokens);
            out.push({
                pageIndex,
                rect: bbox,
                tokens,
                horizontalLines: [],
                verticalLines: [],
            });
        }
    }
    return out;
}

function reconstructSinglePageTable({ rect, tokens, horizontalLines, verticalLines }) {
    if (!tokens || tokens.length < 4) return null;

    const heights = tokens.map(t => t.height).filter(h => h > 2 && h < 30).sort((a, b) => a - b);
    const medianH = heights.length ? heights[Math.floor(heights.length / 2)] : 8;
    const rowMergeTol = Math.max(2.2, medianH * 0.45);

    // 1. Cluster tokens into visual lines (top-to-bottom: higher PDF Y first)
    const visualLines = clusterTokensByRow(tokens, rowMergeTol);
    if (visualLines.length < 2) return null;

    // 2. Determine horizontal cell segments per visual line (merge adjacent word gaps, split col gaps)
    const PUBLISHER_BOILERPLATE_ROW = /(?:Downloaded from https?:\/\/|onlinelibrary\.wiley\.com|This content downloaded from|All use subject to|Wiley Online Library on \[|See the Terms and Conditions)/iu;
    const rawRowSegments = [];
    const filteredVisualLines = [];
    for (let i = 0; i < visualLines.length; i++) {
        const segs = mergeAdjacentLineTokens(visualLines[i], medianH);
        const lineText = segs.map(s => s.text).join(' ').trim();
        if (lineText && PUBLISHER_BOILERPLATE_ROW.test(lineText)) continue;
        rawRowSegments.push(segs);
        filteredVisualLines.push(visualLines[i]);
    }
    const rowSegments = rawRowSegments;
    visualLines.length = 0;
    visualLines.push(...filteredVisualLines);
    if (rowSegments.length < 2) return null;
    const tableWidth = Math.max(1, rect[2] - rect[0]);

    // Identify and drop multi-line full-width footnote/source prose tail accidentally captured in table box.
    const tailStart = Math.max(2, rowSegments.length - 8);
    for (let k = tailStart; k < rowSegments.length; k++) {
        const startText = rowSegments[k][0]?.text?.trim() || '';
        if (!/^(?:notes?:|sources?:|\(\*\)|\*[a-z])/iu.test(startText)) continue;
        const tailRows = rowSegments.slice(k);
        const allProseTail = tailRows.every(segs => (
            segs.length <= 2
            || segs.slice(1).every(seg => !/^-?\d+(?:\.\d+)?%?$/.test(seg.text.trim()))
        ));
        if (allProseTail && (rowSegments[k][rowSegments[k].length - 1].x2 - rowSegments[k][0].x1) > tableWidth * 0.45) {
            rowSegments.length = k;
            visualLines.length = k;
            break;
        }
    }
    if (rowSegments.length < 2) return null;

    // 3. Determine header divider line (horizontal rule or first numeric body row)
    const rowYBands = visualLines.map(lineTokens => ({
        y1: Math.min(...lineTokens.map(t => t.y1)),
        y2: Math.max(...lineTokens.map(t => t.y2)),
    }));
    const headerRowCount = detectHeaderRowCount(rowSegments, rowYBands, horizontalLines, tableWidth);

    // 4. Compute column X-intervals from body segments (fallback to all segments)
    const columns = inferTableColumns(rowSegments, headerRowCount, verticalLines, rect);
    if (!columns || columns.length < 2 || columns.length > MAX_TABLE_HTML_COLS) return null;

    // 5. Assign segments to grid rows and merge stacked multi-line header rows into <thead>
    const headerGridRows = [];
    for (let r = 0; r < headerRowCount; r++) {
        headerGridRows.push(assignSegmentsToColumns(rowSegments[r], columns, { allowColspan: true }));
    }
    const mergedHeader = mergeStackedHeaderRows(
        headerGridRows,
        rowYBands.slice(0, headerRowCount),
        horizontalLines,
        columns.length,
        tableWidth
    );

    const bodyGridRows = [];
    for (let r = headerRowCount; r < rowSegments.length; r++) {
        const rowCells = assignSegmentsToColumns(rowSegments[r], columns, { allowColspan: false });
        if (rowCells.some(c => c.text.trim())) {
            bodyGridRows.push(rowCells);
        }
    }
    if (!bodyGridRows.length) return null;

    // Prune completely empty columns
    const activeCols = [];
    for (let c = 0; c < columns.length; c++) {
        const usedInHeader = mergedHeader.some(row => row[c]?.text?.trim() || row[c]?.covered);
        const usedInBody = bodyGridRows.some(row => row[c]?.text?.trim());
        if (usedInHeader || usedInBody) activeCols.push(c);
    }
    if (activeCols.length < 2) return null;

    const filterCols = rows => rows.map(row => activeCols.map(c => row[c] || { text: '', colspan: 1 }));
    return {
        colCount: activeCols.length,
        headerRows: filterCols(mergedHeader),
        bodyRows: filterCols(bodyGridRows),
    };
}

function detectTokensRotation(tokens) {
    let ccw90 = 0;
    let cw90 = 0;
    let upright = 0;
    for (const tok of tokens) {
        const a = Number(tok?.angle) || 0;
        if (Math.abs(a - 90) <= 15) ccw90++;
        else if (Math.abs(a + 90) <= 15 || Math.abs(a - 270) <= 15) cw90++;
        else upright++;
    }
    const total = ccw90 + cw90 + upright;
    if (total < 4) return 0;
    if (ccw90 / total >= 0.6) return 90;
    if (cw90 / total >= 0.6) return 270;
    return 0;
}

function rotatePointToUpright(x, y, rot) {
    // rot=90 means CCW rotated landscape text (bottom-to-top in PDF): row order is +x, col order is +y.
    // Upright frame keeps x' rightward (col order) and y' upward (top-to-bottom row order -> decreasing y'):
    // so x' = y, y' = -x.
    if (rot === 90) return [y, -x];
    // rot=270 means CW rotated landscape text (top-to-bottom): x' = -y, y' = x.
    if (rot === 270) return [-y, x];
    return [x, y];
}

function rotateBoxToUpright(box, rot) {
    const pts = [
        rotatePointToUpright(box[0], box[1], rot),
        rotatePointToUpright(box[0], box[3], rot),
        rotatePointToUpright(box[2], box[1], rot),
        rotatePointToUpright(box[2], box[3], rot),
    ];
    return [
        Math.min(...pts.map(p => p[0])),
        Math.min(...pts.map(p => p[1])),
        Math.max(...pts.map(p => p[0])),
        Math.max(...pts.map(p => p[1])),
    ];
}

function rotateTablePageEntry(entry, rot) {
    const rotatedRect = rotateBoxToUpright(entry.rect, rot);
    const rotatedTokens = entry.tokens.map(tok => {
        const rb = rotateBoxToUpright([tok.x1, tok.y1, tok.x2, tok.y2], rot);
        return {
            ...tok,
            x1: rb[0],
            y1: rb[1],
            x2: rb[2],
            y2: rb[3],
        };
    });
    const newHLines = [];
    const newVLines = [];
    for (const v of entry.verticalLines || []) {
        const rb = rotateBoxToUpright([v.x, v.y1, v.x, v.y2], rot);
        newHLines.push({ x1: rb[0], x2: rb[2], y: (rb[1] + rb[3]) / 2, thickness: v.thickness });
    }
    for (const h of entry.horizontalLines || []) {
        const rb = rotateBoxToUpright([h.x1, h.y, h.x2, h.y], rot);
        newVLines.push({ x: (rb[0] + rb[2]) / 2, y1: rb[1], y2: rb[3], thickness: h.thickness });
    }
    return {
        pageIndex: entry.pageIndex,
        rect: rotatedRect,
        tokens: rotatedTokens,
        horizontalLines: newHLines,
        verticalLines: newVLines,
    };
}

function extractTokensFromGeometry(textItems, box) {
    const tokens = [];
    for (const item of textItems) {
        const raw = typeof item?.str === 'string'
            ? item.str.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/gu, '')
            : '';
        if (!raw || !raw.trim()) continue;
        const angle = Number(item.angle) || 0;
        const isCCW90 = Math.abs(angle - 90) <= 15;
        const isCW90 = Math.abs(angle + 90) <= 15 || Math.abs(angle - 270) <= 15;
        const advance = Math.max(item.width || 0, 2);
        const fontH = Math.max(item.height || 8, 5);

        let x1;
        let x2;
        let y1;
        let y2;
        if (isCCW90) {
            x1 = item.x - fontH * 0.85;
            x2 = item.x + fontH * 0.15;
            y1 = item.y;
            y2 = item.y + advance;
        }
        else if (isCW90) {
            x1 = item.x - fontH * 0.15;
            x2 = item.x + fontH * 0.85;
            y1 = item.y - advance;
            y2 = item.y;
        }
        else {
            x1 = item.x;
            x2 = x1 + advance;
            y1 = item.y;
            y2 = item.y + fontH * 0.9;
        }

        const xMid = (x1 + x2) / 2;
        const yMid = (y1 + y2) / 2;
        if (xMid < box[0] || xMid > box[2] || yMid < box[1] - 2 || yMid > box[3] + 2) continue;

        if (!isCCW90 && !isCW90 && /\s{2,}|\t/u.test(raw)) {
            const parts = splitMultiSpaceToken(raw, x1, advance, y1, y2, fontH);
            for (const part of parts) part.angle = angle;
            tokens.push(...parts);
        }
        else {
            tokens.push({
                text: raw.trim(),
                x1,
                y1,
                x2,
                y2,
                height: fontH,
                angle,
            });
        }
    }
    return tokens;
}

function splitMultiSpaceToken(str, startX, totalW, y1, y2, height) {
    const out = [];
    const totalLen = Math.max(1, str.length);
    const regex = /\S+(?: \S+)*/gu;
    let m;
    while ((m = regex.exec(str)) !== null) {
        const segText = m[0].trim();
        if (!segText) continue;
        const frac1 = m.index / totalLen;
        const frac2 = (m.index + m[0].length) / totalLen;
        out.push({
            text: segText,
            x1: startX + totalW * frac1,
            y1,
            x2: startX + totalW * frac2,
            y2,
            height,
        });
    }
    return out;
}

function extractTokensFromBlockTextMap(block) {
    const tokens = [];
    const nodes = Array.isArray(block?.content) ? block.content : [];
    for (const node of nodes) {
        const text = String(node?.text || '');
        if (!text || !node?.anchor?.textMap) continue;
        const charBoxes = decodeSDTTextMapRuns(node.anchor.textMap);
        if (!charBoxes.length) continue;

        let idx = 0;
        while (idx < text.length && idx < charBoxes.length) {
            if (/\s/u.test(text[idx])) {
                idx++;
                continue;
            }
            const firstBox = charBoxes[idx];
            let end = idx + 1;
            let union = [...firstBox.rect];
            while (end < text.length && end < charBoxes.length && !/\s/u.test(text[end])) {
                const b = charBoxes[end];
                if (b.pageIndex !== firstBox.pageIndex
                    || Math.abs(b.rect[1] - firstBox.rect[1]) > 4) {
                    break;
                }
                union = [
                    Math.min(union[0], b.rect[0]),
                    Math.min(union[1], b.rect[1]),
                    Math.max(union[2], b.rect[2]),
                    Math.max(union[3], b.rect[3]),
                ];
                end++;
            }
            const word = text.slice(idx, end).trim();
            if (word) {
                tokens.push({
                    pageIndex: firstBox.pageIndex,
                    text: word,
                    x1: union[0],
                    y1: union[1],
                    x2: union[2],
                    y2: union[3],
                    height: Math.max(5, union[3] - union[1]),
                });
            }
            idx = end;
        }
    }
    return tokens;
}

function clusterTokensByRow(tokens, yTol) {
    const sorted = [...tokens].sort((a, b) => {
        const ymA = (a.y1 + a.y2) / 2;
        const ymB = (b.y1 + b.y2) / 2;
        return ymB - ymA || a.x1 - b.x1;
    });
    const rows = [];
    for (const tok of sorted) {
        const ym = (tok.y1 + tok.y2) / 2;
        const prevRow = rows[rows.length - 1];
        if (prevRow && Math.abs(prevRow.midY - ym) <= yTol) {
            prevRow.tokens.push(tok);
            prevRow.midY = (prevRow.midY * (prevRow.tokens.length - 1) + ym) / prevRow.tokens.length;
        }
        else {
            rows.push({ midY: ym, tokens: [tok] });
        }
    }
    return rows.map(row => row.tokens.sort((a, b) => a.x1 - b.x1));
}

function mergeAdjacentLineTokens(lineTokens, medianH) {
    if (!lineTokens.length) return [];
    const wordGapLimit = Math.max(3.2, medianH * 0.54);
    const segments = [];
    for (const tok of lineTokens) {
        const prev = segments[segments.length - 1];
        const gap = prev ? tok.x1 - prev.x2 : Infinity;
        // Keep minus prefix `- 3,282` attached if tiny, but split separate numeric columns
        const bothNumbers = prev && /^[-−+]?[\d,.%()na/]+$/i.test(prev.text)
            && /^[-−+]?[\d,.%()na/]+$/i.test(tok.text);
        const mergeThreshold = bothNumbers ? Math.min(wordGapLimit, 3.2) : wordGapLimit;
        if (prev && gap < mergeThreshold) {
            const sep = gap > 0.8 ? ' ' : '';
            prev.text += sep + tok.text;
            prev.x2 = Math.max(prev.x2, tok.x2);
            prev.y1 = Math.min(prev.y1, tok.y1);
            prev.y2 = Math.max(prev.y2, tok.y2);
        }
        else {
            segments.push({ ...tok });
        }
    }
    return segments;
}

function detectHeaderRowCount(rowSegments, rowYBands, horizontalLines, tableWidth) {
    const tableTop = rowYBands[0]?.y2 || 0;
    const tableBottom = rowYBands[rowYBands.length - 1]?.y1 || 0;
    const headerRules = (horizontalLines || [])
        .filter(line => (
            (line.x2 - line.x1) >= tableWidth * 0.45
            && line.y < tableTop - 3
            && line.y > tableBottom + 6
        ))
        .sort((a, b) => b.y - a.y);

    // Prefer the main full-width \midrule rule below header rows over partial \cmidrule sub-dividers.
    if (headerRules.length) {
        const fullRules = headerRules.filter(line => (line.x2 - line.x1) >= tableWidth * 0.72);
        const divider = (fullRules.length ? fullRules : headerRules)
            .find(rule => rule.y < rowYBands[0].y1 - 1);
        if (divider) {
            const aboveCount = rowYBands.filter(band => (band.y1 + band.y2) / 2 > divider.y).length;
            if (aboveCount >= 1 && aboveCount <= Math.min(6, rowSegments.length - 1)) {
                return aboveCount;
            }
        }
    }

    // Stream fallback without ruling lines: avoid stopping on header labels like "Model 8", "1980 Value", "(1)"
    for (let r = 1; r < Math.min(rowSegments.length, 6); r++) {
        const numericBodyCells = rowSegments[r].filter(seg => {
            const t = seg.text.trim();
            if (/^(?:19|20)\d{2}\b|\b(?:value|model|panel|col(?:umn)?)\b/iu.test(t)) return false;
            return /^[-−+$€£]?\s*\d[\d,.]*(?:\s*%)?$/u.test(t);
        }).length;
        if (numericBodyCells >= 2) return r;
    }
    return 1;
}

function inferTableColumns(rowSegments, headerRowCount, verticalLines, rect) {
    const interiorVLines = (verticalLines || [])
        .filter(line => line.x > rect[0] + 8 && line.x < rect[2] - 8)
        .filter(line => (line.y2 - line.y1) >= (rect[3] - rect[1]) * 0.25)
        .map(line => line.x)
        .sort((a, b) => a - b);

    const dedupedVLines = [];
    for (const x of interiorVLines) {
        if (!dedupedVLines.length || x - dedupedVLines[dedupedVLines.length - 1] > 6) {
            dedupedVLines.push(x);
        }
    }

    if (dedupedVLines.length >= 2) {
        const bounds = [rect[0] - 2, ...dedupedVLines, rect[2] + 2];
        const allSegs = rowSegments.slice(headerRowCount).flat();
        let crossings = 0;
        for (const seg of allSegs) {
            if (dedupedVLines.some(vx => seg.x1 < vx - 2 && seg.x2 > vx + 2)) {
                crossings++;
            }
        }
        if (allSegs.length === 0 || crossings / allSegs.length <= 0.1) {
            const ruledCols = bounds.slice(0, -1).map((x1, i) => ({ x1, x2: bounds[i + 1] }));
            return refineWideRuledColumns(ruledCols, rowSegments.slice(headerRowCount));
        }
    }

    // Stream X-projection across body rows first (avoiding wide multi-column headers).
    const bodySegs = rowSegments.slice(headerRowCount).flat();
    const tableWidth = Math.max(1, rect[2] - rect[0]);
    const pool = (bodySegs.length >= 3 ? bodySegs : rowSegments.flat())
        .filter(seg => (seg.x2 - seg.x1) < tableWidth * 0.65);

    const colIntervals = sweepXIntervals(pool);
    if (colIntervals.length >= 2) return colIntervals;

    // Fallback including all segments
    return sweepXIntervals(rowSegments.flat().filter(seg => (seg.x2 - seg.x1) < tableWidth * 0.65));
}

function refineWideRuledColumns(ruledCols, bodyRows) {
    if (!bodyRows?.length) return ruledCols;
    const refined = [];
    for (const col of ruledCols) {
        const colWidth = col.x2 - col.x1;
        if (colWidth < 70) {
            refined.push(col);
            continue;
        }
        const colBodySegs = [];
        let rowsWithMultiple = 0;
        for (const row of bodyRows) {
            const rowSegs = row.filter(seg => {
                const mid = (seg.x1 + seg.x2) / 2;
                return mid >= col.x1 && mid <= col.x2 && (seg.x2 - seg.x1) < colWidth * 0.72;
            });
            if (rowSegs.length >= 2) rowsWithMultiple++;
            colBodySegs.push(...rowSegs);
        }
        if (rowsWithMultiple < 2 || colBodySegs.length < 4) {
            refined.push(col);
            continue;
        }
        const subCols = sweepXIntervals(colBodySegs);
        const clearSplit = subCols.length >= 2 && subCols.slice(1).every(
            (sub, idx) => sub.x1 - subCols[idx].x2 >= 5
        );
        if (!clearSplit) {
            refined.push(col);
            continue;
        }
        const splits = [col.x1];
        for (let i = 0; i < subCols.length - 1; i++) {
            splits.push((subCols[i].x2 + subCols[i + 1].x1) / 2);
        }
        splits.push(col.x2);
        for (let i = 0; i < splits.length - 1; i++) {
            refined.push({ x1: splits[i], x2: splits[i + 1] });
        }
    }
    return refined;
}

function sweepXIntervals(segments) {
    if (!segments.length) return [];
    const sorted = segments
        .map(seg => ({ x1: seg.x1 + 1, x2: Math.max(seg.x1 + 2, seg.x2 - 1) }))
        .sort((a, b) => a.x1 - b.x1);
    const merged = [{ ...sorted[0] }];
    for (let i = 1; i < sorted.length; i++) {
        const cur = sorted[i];
        const prev = merged[merged.length - 1];
        if (cur.x1 <= prev.x2) {
            prev.x2 = Math.max(prev.x2, cur.x2);
        }
        else {
            merged.push({ ...cur });
        }
    }
    return merged;
}

function assignSegmentsToColumns(segments, columns, { allowColspan = false } = {}) {
    const row = Array.from({ length: columns.length }, () => ({ text: '', colspan: 1, covered: false }));
    for (const seg of segments) {
        const matches = findMatchingColumnIndices(seg, columns);
        if (!matches.length) continue;
        if (allowColspan && matches.length > 1) {
            const first = matches[0];
            const span = matches[matches.length - 1] - first + 1;
            const target = row[first];
            if (!target.covered) {
                target.text = target.text ? `${target.text} ${seg.text}` : seg.text;
                target.colspan = Math.max(target.colspan, span);
                for (let c = first + 1; c < first + span; c++) {
                    row[c].covered = true;
                }
            }
            continue;
        }
        // Single-column best overlap assignment
        const bestCol = matches[0];
        if (row[bestCol].text && bestCol + 1 < columns.length && !row[bestCol + 1].text
            && seg.x1 > (columns[bestCol].x1 + columns[bestCol].x2) / 2) {
            row[bestCol + 1].text = seg.text;
        }
        else {
            row[bestCol].text = row[bestCol].text ? `${row[bestCol].text} ${seg.text}` : seg.text;
        }
    }
    return row;
}

function findMatchingColumnIndices(seg, columns) {
    const segMid = (seg.x1 + seg.x2) / 2;
    const overlaps = [];
    for (let c = 0; c < columns.length; c++) {
        const col = columns[c];
        const ov = Math.min(seg.x2, col.x2) - Math.max(seg.x1, col.x1);
        const colWidth = Math.max(1, col.x2 - col.x1);
        if (ov >= Math.min(6, colWidth * 0.25)) {
            overlaps.push({ c, ov });
        }
    }
    if (overlaps.length > 1) {
        return overlaps.sort((a, b) => a.c - b.c).map(o => o.c);
    }
    if (overlaps.length === 1) return [overlaps[0].c];

    // Nearest column by interval edge distance
    let bestC = 0;
    let bestDist = Infinity;
    for (let c = 0; c < columns.length; c++) {
        const col = columns[c];
        const dist = segMid < col.x1
            ? col.x1 - segMid
            : (segMid > col.x2 ? segMid - col.x2 : 0);
        if (dist < bestDist) {
            bestDist = dist;
            bestC = c;
        }
    }
    return [bestC];
}

function mergeStackedHeaderRows(headerRows, headerYBands, horizontalLines, colCount, tableWidth) {
    if (headerRows.length <= 1) return headerRows;
    const wideRules = (horizontalLines || []).filter(line => (line.x2 - line.x1) >= tableWidth * 0.35);
    const out = [];
    for (let r = 0; r < headerRows.length; r++) {
        const cur = headerRows[r];
        const prev = out[out.length - 1];
        if (!prev) {
            out.push(cur.map(cell => ({ ...cell })));
            continue;
        }
        const prevMidY = (headerYBands[r - 1].y1 + headerYBands[r - 1].y2) / 2;
        const curMidY = (headerYBands[r].y1 + headerYBands[r].y2) / 2;
        const separatedByRule = wideRules.some(line => line.y < prevMidY && line.y > curMidY);
        const sameColspans = prev.every((cell, idx) => cell.colspan === cur[idx].colspan && cell.covered === cur[idx].covered);
        if (!separatedByRule && sameColspans) {
            for (let c = 0; c < colCount; c++) {
                const txt = cur[c].text.trim();
                if (txt) {
                    prev[c].text = prev[c].text ? `${prev[c].text} ${txt}` : txt;
                }
            }
        }
        else {
            out.push(cur.map(cell => ({ ...cell })));
        }
    }
    return out;
}

function mergeCollinearHorizontalLines(lines) {
    const sorted = [...lines].sort((a, b) => a.y - b.y || a.x1 - b.x1);
    const out = [];
    for (const line of sorted) {
        const match = out.find(item => (
            Math.abs(item.y - line.y) <= 1.2
            && line.x1 <= item.x2 + 2.5
            && item.x1 <= line.x2 + 2.5
        ));
        if (match) {
            match.x1 = Math.min(match.x1, line.x1);
            match.x2 = Math.max(match.x2, line.x2);
        }
        else {
            out.push({ ...line });
        }
    }
    return out;
}

function mergeCollinearVerticalLines(lines) {
    const sorted = [...lines].sort((a, b) => a.x - b.x || a.y1 - b.y1);
    const out = [];
    for (const line of sorted) {
        const match = out.find(item => (
            Math.abs(item.x - line.x) <= 1.2
            && line.y1 <= item.y2 + 2.5
            && item.y1 <= line.y2 + 2.5
        ));
        if (match) {
            match.y1 = Math.min(match.y1, line.y1);
            match.y2 = Math.max(match.y2, line.y2);
        }
        else {
            out.push({ ...line });
        }
    }
    return out;
}

function serializeHTMLTable(headerRows, bodyRows) {
    const renderRow = (row, tag) => {
        const cells = [];
        for (let c = 0; c < row.length; c++) {
            const cell = row[c];
            if (cell.covered) continue;
            const attr = cell.colspan > 1 ? ` colspan="${cell.colspan}"` : '';
            cells.push(`<${tag}${attr}>${escapeHTML(cell.text.trim())}</${tag}>`);
        }
        return `<tr>${cells.join('')}</tr>`;
    };
    const thead = `<thead>${headerRows.map(r => renderRow(r, 'th')).join('')}</thead>`;
    const tbody = `<tbody>${bodyRows.map(r => renderRow(r, 'td')).join('')}</tbody>`;
    return `<table>${thead}${tbody}</table>`;
}

function filterLinesInBox(lines, box) {
    return (Array.isArray(lines) ? lines : []).filter(line => {
        if (typeof line.y === 'number') {
            return line.y >= box[1] - 6 && line.y <= box[3] + 8
                && line.x2 >= box[0] - 4 && line.x1 <= box[2] + 4;
        }
        return line.x >= box[0] - 4 && line.x <= box[2] + 4
            && line.y2 >= box[1] - 6 && line.y1 <= box[3] + 8;
    });
}

function unionTokenBoxes(tokens) {
    return [
        Math.min(...tokens.map(t => t.x1)),
        Math.min(...tokens.map(t => t.y1)),
        Math.max(...tokens.map(t => t.x2)),
        Math.max(...tokens.map(t => t.y2)),
    ];
}

function rowSignature(row) {
    return (row || []).map(cell => cell?.text?.trim() || '').join('|').toLowerCase();
}

function collectPlainText(block) {
    if (!block) return '';
    if (Array.isArray(block.content)) {
        return block.content.map(n => n?.text || '').join('');
    }
    return '';
}

function escapeHTML(value) {
    return String(value ?? '')
        .replace(/&/gu, '&amp;')
        .replace(/</gu, '&lt;')
        .replace(/>/gu, '&gt;')
        .replace(/"/gu, '&quot;');
}
