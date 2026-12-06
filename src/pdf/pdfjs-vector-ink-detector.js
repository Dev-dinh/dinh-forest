// Numeric PDF.js OPS opcodes kept static so this pure-JS module can be imported
// in Zotero's windowless bootstrap realm without evaluating `pdf.mjs` at load time.
const OPS = Object.freeze({
    setLineWidth: 2,
    setGState: 9,
    save: 10,
    restore: 11,
    transform: 12,
    stroke: 20,
    closeStroke: 21,
    fill: 22,
    eoFill: 23,
    fillStroke: 24,
    eoFillStroke: 25,
    closeFillStroke: 26,
    closeEOFillStroke: 27,
    setStrokeGray: 56,
    setFillGray: 57,
    setStrokeRGBColor: 58,
    setFillRGBColor: 59,
    paintFormXObjectBegin: 74,
    paintFormXObjectEnd: 75,
    paintImageMaskXObject: 83,
    paintImageXObject: 85,
    paintInlineImageXObject: 86,
    constructPath: 91,
});

const DrawOPS = Object.freeze({
    moveTo: 0,
    lineTo: 1,
    curveTo: 2,
    quadraticCurveTo: 3,
    closePath: 4,
});

const STROKE_DRAW_OPS = new Set([OPS.stroke, OPS.closeStroke]);
const FILL_DRAW_OPS = new Set([OPS.fill, OPS.eoFill]);
const BOTH_DRAW_OPS = new Set([
    OPS.fillStroke,
    OPS.eoFillStroke,
    OPS.closeFillStroke,
    OPS.closeEOFillStroke,
]);
const EO_DRAW_OPS = new Set([
    OPS.eoFill,
    OPS.eoFillStroke,
    OPS.closeEOFillStroke,
]);

const HEADER_AXIS_DIR_SHIFT = 1;
const HEADER_LAST_IS_SOFT_HYPHEN = 1 << 0;

/**
 * Decode Zotero SDT `anchor.textMap` JSON string into per-character PDF boxes.
 */
export function decodeSDTTextMapRuns(textMap) {
    if (typeof textMap !== 'string' || !textMap) return [];
    let runs;
    try {
        runs = JSON.parse(textMap);
    }
    catch {
        return [];
    }
    if (!Array.isArray(runs)) return [];
    const boxes = [];
    for (const run of runs) {
        if (!Array.isArray(run) || run.length < 6) continue;
        const [header, pageIndex, minX, minY, maxX, maxY, ...widths] = run;
        if (!Number.isSafeInteger(pageIndex)
            || ![minX, minY, maxX, maxY].every(Number.isFinite)) {
            continue;
        }
        const axisDir = (header >> HEADER_AXIS_DIR_SHIFT) & 0b11;
        const vertical = axisDir === 1 || axisDir === 3;
        const start = vertical ? minY : minX;
        const end = vertical ? maxY : maxX;
        const positions = [];
        if (widths.length === 0) {
            positions.push({ x1: start, x2: end });
        }
        else {
            let pos = start;
            for (const entry of widths) {
                if (Array.isArray(entry)) {
                    const delta = Number(entry[0]) || 0;
                    const width = Number(entry[1]) || 0;
                    pos += delta;
                    positions.push({ x1: pos, x2: pos + width });
                    pos += width;
                }
                else {
                    const width = Number(entry) || 0;
                    positions.push({ x1: pos, x2: pos + width });
                    pos += width;
                }
            }
        }
        if (header & HEADER_LAST_IS_SOFT_HYPHEN) positions.pop();
        for (const pos of positions) {
            if (!Number.isFinite(pos.x1) || !Number.isFinite(pos.x2)) continue;
            boxes.push({
                pageIndex,
                vertical,
                rect: vertical
                    ? [minX, pos.x1, maxX, pos.x2]
                    : [pos.x1, minY, pos.x2, maxY],
            });
        }
    }
    return boxes;
}

/**
 * Extract normalized PDF layout primitives (text items, ruling lines, vector
 * curves, and image boxes) in a single pass over `page.getTextContent()` and
 * `page.getOperatorList()`.
 */
export async function extractPageLayoutGeometry(page, { pageIndex = 0 } = {}) {
    if (!page) return emptyGeometry(pageIndex);
    const view = normalizePageView(page.view);
    const rotation = ((Number(page.rotate || 0) % 360) + 360) % 360;
    const [textContent, opList] = await Promise.all([
        page.getTextContent(),
        page.getOperatorList(),
    ]);

    const textItems = normalizeTextItems(textContent?.items || []);
    const pageWidth = Math.max(1, view[2] - view[0]);
    const pageHeight = Math.max(1, view[3] - view[1]);
    const pageArea = pageWidth * pageHeight;

    const horizontalLines = [];
    const verticalLines = [];
    const vectorPaths = [];
    const imageBoxes = [];

    const stateStack = [];
    let state = defaultGraphicsState();

    const fnArray = opList?.fnArray || [];
    const argsArray = opList?.argsArray || [];

    for (let i = 0; i < fnArray.length; i++) {
        const fn = fnArray[i];
        const args = argsArray[i] || [];

        if (fn === OPS.save) {
            stateStack.push(cloneGraphicsState(state));
            continue;
        }
        if (fn === OPS.restore) {
            state = stateStack.length ? stateStack.pop() : defaultGraphicsState();
            continue;
        }
        if (fn === OPS.transform) {
            if (args.length >= 6) {
                state.ctm = multiplyMatrices(state.ctm, args);
            }
            continue;
        }
        if (fn === OPS.paintFormXObjectBegin) {
            stateStack.push(cloneGraphicsState(state));
            if (Array.isArray(args[0]) && args[0].length >= 6) {
                state.ctm = multiplyMatrices(state.ctm, args[0]);
            }
            continue;
        }
        if (fn === OPS.paintFormXObjectEnd) {
            state = stateStack.length ? stateStack.pop() : defaultGraphicsState();
            continue;
        }
        if (fn === OPS.setLineWidth) {
            if (Number.isFinite(args[0])) state.lineWidth = Math.max(0, args[0]);
            continue;
        }
        if (fn === OPS.setFillRGBColor) {
            state.fillColor = formatRGBColor(args);
            state.fillIsWhite = isNearWhiteColor(args);
            continue;
        }
        if (fn === OPS.setStrokeRGBColor) {
            state.strokeColor = formatRGBColor(args);
            state.strokeIsWhite = isNearWhiteColor(args);
            continue;
        }
        if (fn === OPS.setFillGray) {
            const g = clampByte(Math.round((Number(args[0]) || 0) * 255));
            state.fillColor = `rgb(${g},${g},${g})`;
            state.fillIsWhite = g >= 248;
            continue;
        }
        if (fn === OPS.setStrokeGray) {
            const g = clampByte(Math.round((Number(args[0]) || 0) * 255));
            state.strokeColor = `rgb(${g},${g},${g})`;
            state.strokeIsWhite = g >= 248;
            continue;
        }
        if (fn === OPS.setGState && Array.isArray(args[0])) {
            for (const pair of args[0]) {
                if (!Array.isArray(pair)) continue;
                if (pair[0] === 'ca' && Number.isFinite(pair[1])) state.fillAlpha = pair[1];
                if (pair[0] === 'CA' && Number.isFinite(pair[1])) state.strokeAlpha = pair[1];
                if (pair[0] === 'LW' && Number.isFinite(pair[1])) state.lineWidth = pair[1];
            }
            continue;
        }
        if (fn === OPS.paintImageXObject
            || fn === OPS.paintImageMaskXObject
            || fn === OPS.paintInlineImageXObject) {
            const box = transformUnitSquare(state.ctm);
            if (box) imageBoxes.push(box);
            continue;
        }
        if (fn === OPS.constructPath) {
            const decoded = decodeConstructPathOp(args, fnArray[i + 1], state);
            if (!decoded) continue;
            const [bx1, by1, bx2, by2] = decoded.bbox;
            const bw = bx2 - bx1;
            const bh = by2 - by1;
            if (!Number.isFinite(bw) || !Number.isFinite(bh)) continue;
            // Skip full-page backdrop rectangles or completely off-page artifacts.
            if (bw * bh > pageArea * 0.85) continue;
            if (bx2 < view[0] - 5 || bx1 > view[2] + 5
                || by2 < view[1] - 5 || by1 > view[3] + 5) {
                continue;
            }
            const hasFill = decoded.hasFill && state.fillAlpha > 0.05 && !state.fillIsWhite;
            const hasStroke = decoded.hasStroke && state.strokeAlpha > 0.05 && !state.strokeIsWhite;
            if (!hasFill && !hasStroke) continue;

            const ctmScale = matrixScaleFactor(state.ctm);
            const effectiveStroke = hasStroke
                ? Math.max(0.35, Math.min(6, state.lineWidth * ctmScale))
                : 0;

            const isThinH = bw >= 8 && bh <= 3.5 && decoded.segmentsCount <= 6;
            const isThinV = bh >= 8 && bw <= 3.5 && decoded.segmentsCount <= 6;
            if (isThinH) {
                horizontalLines.push({
                    x1: bx1,
                    x2: bx2,
                    y: (by1 + by2) / 2,
                    thickness: Math.max(bh, effectiveStroke || 0.5),
                });
            }
            else if (isThinV) {
                verticalLines.push({
                    x: (bx1 + bx2) / 2,
                    y1: by1,
                    y2: by2,
                    thickness: Math.max(bw, effectiveStroke || 0.5),
                });
            }

            vectorPaths.push({
                bbox: decoded.bbox,
                subpaths: decoded.subpaths,
                fill: hasFill ? state.fillColor : 'none',
                fillRule: decoded.eo ? 'evenodd' : 'nonzero',
                stroke: hasStroke ? state.strokeColor : 'none',
                strokeWidth: effectiveStroke,
                isThinH,
                isThinV,
            });
        }
    }

    return {
        pageIndex,
        view,
        rotation,
        textItems,
        horizontalLines,
        verticalLines,
        vectorPaths,
        imageBoxes,
    };
}

/**
 * Group adjacent PDF vector ink paths into connected equation/diagram clusters.
 */
export function clusterVectorPaths(vectorPaths, {
    mergeX = 14,
    mergeY = 6,
    view = null,
} = {}) {
    const items = (Array.isArray(vectorPaths) ? vectorPaths : [])
        .filter(path => {
            if (!path?.bbox) return false;
            const [x1, y1, x2, y2] = path.bbox;
            const w = x2 - x1;
            const h = y2 - y1;
            // Ignore long horizontal table/header rules during equation clustering,
            // while keeping shorter fraction bars (<= 180pt) and square-root overlines.
            if (path.isThinH && w > 180 && h <= 3.5) return false;
            if (path.isThinV && h > 90 && w <= 3.5) return false;
            if (view && (x2 < view[0] || x1 > view[2] || y2 < view[1] || y1 > view[3])) {
                return false;
            }
            return true;
        })
        .map(path => ({ bbox: [...path.bbox], paths: [path] }));

    if (!items.length) return [];

    // Union-find over inflated bounding boxes cleanly merges accents, dots, fractions,
    // limits, and multi-symbol math expressions on the same baseline.
    const parent = items.map((_, i) => i);
    const find = i => {
        while (parent[i] !== i) {
            parent[i] = parent[parent[i]];
            i = parent[i];
        }
        return i;
    };
    const unite = (a, b) => {
        const ra = find(a);
        const rb = find(b);
        if (ra !== rb) parent[rb] = ra;
    };

    for (let i = 0; i < items.length; i++) {
        const [ax1, ay1, ax2, ay2] = items[i].bbox;
        for (let j = i + 1; j < items.length; j++) {
            const [bx1, by1, bx2, by2] = items[j].bbox;
            if (bx1 <= ax2 + mergeX
                && ax1 <= bx2 + mergeX
                && by1 <= ay2 + mergeY
                && ay1 <= by2 + mergeY) {
                unite(i, j);
            }
        }
    }

    const byRoot = new Map();
    for (let i = 0; i < items.length; i++) {
        const r = find(i);
        let group = byRoot.get(r);
        if (!group) {
            group = { bbox: [...items[i].bbox], paths: [] };
            byRoot.set(r, group);
        }
        else {
            group.bbox = unionBoxes(group.bbox, items[i].bbox);
        }
        group.paths.push(items[i].paths[0]);
    }
    return [...byRoot.values()];
}

/**
 * Render vector paths + optional text stubs inside `bbox` to a crisp
 * resolution-independent SVG byte buffer (`image/svg+xml`).
 */
export function renderPathsToSVG(paths, bbox, {
    pad = 2,
    textItems = [],
    excludeTextBoxes = [],
} = {}) {
    if (!Array.isArray(paths) || !paths.length || !Array.isArray(bbox)) {
        return null;
    }
    let fullBox = [...bbox];
    for (const item of textItems) {
        if (!item) continue;
        fullBox = unionBoxes(fullBox, [
            item.x,
            item.y,
            item.x + Math.max(item.width || 0, 2),
            item.y + Math.max(item.height || 0, 8),
        ]);
    }
    const x0 = fullBox[0] - pad;
    const y0 = fullBox[1] - pad;
    const x1 = fullBox[2] + pad;
    const y1 = fullBox[3] + pad;
    const width = Math.max(4, Number((x1 - x0).toFixed(2)));
    const height = Math.max(4, Number((y1 - y0).toFixed(2)));

    const elements = [];
    for (const path of paths) {
        const d = serializeSubpathsToSVG(path.subpaths, x0, y1);
        if (!d) continue;
        const attrs = [`d="${d}"`];
        if (path.fill && path.fill !== 'none') {
            attrs.push(`fill="${path.fill}"`);
            if (path.fillRule === 'evenodd') attrs.push('fill-rule="evenodd"');
        }
        else {
            attrs.push('fill="none"');
        }
        if (path.stroke && path.stroke !== 'none' && path.strokeWidth > 0) {
            attrs.push(`stroke="${path.stroke}"`);
            attrs.push(`stroke-width="${path.strokeWidth.toFixed(2)}"`);
            attrs.push('stroke-linecap="round"');
            attrs.push('stroke-linejoin="round"');
        }
        elements.push(`<path ${attrs.join(' ')}/>`);
    }

    for (const item of textItems) {
        if (!item?.str?.trim()) continue;
        if (excludeTextBoxes.some(ex => boxesOverlap(ex, [
            item.x,
            item.y,
            item.x + item.width,
            item.y + item.height,
        ]))) {
            continue;
        }
        const tx = (item.x - x0).toFixed(2);
        const ty = (y1 - item.y).toFixed(2);
        const fontSize = Math.max(6, Math.min(24, item.height || 10)).toFixed(2);
        const label = normalizePUAText(item.str);
        elements.push(
            `<text x="${tx}" y="${ty}" font-family="STIX Two Text, Times New Roman, Georgia, serif" `
            + `font-size="${fontSize}" fill="#1c1917">${escapeXML(label)}</text>`
        );
    }

    if (!elements.length) return null;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" `
        + `viewBox="0 0 ${width} ${height}">${elements.join('')}</svg>`;
    return {
        data: new TextEncoder().encode(svg),
        mimeType: 'image/svg+xml',
        width,
        height,
    };
}

/**
 * Detect missing inline vector equations inside an SDT paragraph/list/heading node
 * where `anchor.textMap` jumps horizontally (`>= 10.5pt`) over an uncovered
 * vector ink cluster.
 */
export function detectInlineVectorGaps(nodes, pageGeometryByPage, coveredBoxesByPage, {
    allowTextMapGap = true,
} = {}) {
    if (!allowTextMapGap || !Array.isArray(nodes) || !pageGeometryByPage?.size) {
        return new Map();
    }
    const gapsByNodeIndex = new Map();
    const recordBox = (pageIndex, box) => {
        if (!coveredBoxesByPage) return;
        const list = coveredBoxesByPage.get(pageIndex) || [];
        list.push(box);
        coveredBoxesByPage.set(pageIndex, list);
    };

    for (let nodeIndex = 0; nodeIndex < nodes.length; nodeIndex++) {
        const node = nodes[nodeIndex];
        const text = node?.text || '';
        if (!text || !node?.anchor?.textMap) continue;
        const boxes = decodeSDTTextMapRuns(node.anchor.textMap);
        if (!boxes.length || boxes.length > text.length + 12) continue;

        const inserts = [];
        const lineLeftBound = Math.min(...boxes.map(b => b.rect[0])) - 6;
        const lineRightBound = Math.max(...boxes.map(b => b.rect[2])) + 6;
        for (let idx = 0; idx < boxes.length - 1; idx++) {
            const left = boxes[idx];
            const right = boxes[idx + 1];
            if (left.pageIndex !== right.pageIndex || left.vertical || right.vertical) continue;
            const lineH = Math.max(7, left.rect[3] - left.rect[1], right.rect[3] - right.rect[1]);
            const dy = left.rect[1] - right.rect[1];
            const geom = pageGeometryByPage.get(left.pageIndex);
            if (!geom?.vectorPaths?.length) continue;

            if (Math.abs(dy) > lineH * 0.65) {
                // Line wrap between `left` (upper line) and `right` (lower line):
                // check whether an inline vector glyph sits at the start of `right`'s line or end of `left`'s line.
                if (dy > lineH * 0.65 && dy < lineH * 2.8) {
                    const candidates = [];
                    if (right.rect[0] - lineLeftBound >= Math.max(10.5, lineH * 1.15)) {
                        candidates.push([
                            lineLeftBound,
                            right.rect[1] - lineH * 0.45,
                            right.rect[0] + 2,
                            right.rect[3] + lineH * 0.65,
                        ]);
                    }
                    if (lineRightBound - left.rect[2] >= Math.max(10.5, lineH * 1.15)) {
                        candidates.push([
                            left.rect[2] - 2,
                            left.rect[1] - lineH * 0.45,
                            lineRightBound,
                            left.rect[3] + lineH * 0.65,
                        ]);
                    }
                    for (const bandBox of candidates) {
                        const dxWrap = bandBox[2] - bandBox[0];
                        if (isCoveredByBoxes(bandBox, coveredBoxesByPage?.get(left.pageIndex))) continue;
                        const paths = pathsIntersectingBox(geom.vectorPaths, bandBox)
                            .filter(p => !(p.isThinH && (p.bbox[2] - p.bbox[0]) > dxWrap * 1.4));
                        if (!paths.length) continue;
                        const actualBox = unionAllPathBoxes(paths);
                        if (paths.length === 1 && (actualBox[3] - actualBox[1]) <= 3) continue;
                        recordBox(left.pageIndex, actualBox);
                        inserts.push({
                            charOffset: snapOffsetToWhitespace(text, idx + 1),
                            pageIndex: left.pageIndex,
                            bbox: actualBox,
                            paths,
                        });
                    }
                }
                continue;
            }
            const dx = right.rect[0] - left.rect[2];
            const isTrailingSpacerGap = dx <= 480 && (idx >= boxes.length - 4);
            if (dx < Math.max(10.5, lineH * 1.15) || (!isTrailingSpacerGap && dx > 240)) continue;

            const bandBox = [
                left.rect[2] - 2,
                Math.min(left.rect[1], right.rect[1]) - lineH * 0.45,
                right.rect[0] + 2,
                Math.max(left.rect[3], right.rect[3]) + lineH * 0.65,
            ];
            if (isCoveredByBoxes(bandBox, coveredBoxesByPage?.get(left.pageIndex))) continue;

            const paths = pathsIntersectingBox(geom.vectorPaths, bandBox)
                .filter(p => !(p.isThinH && (p.bbox[2] - p.bbox[0]) > dx * 1.4));
            if (!paths.length) continue;

            let actualBox = unionAllPathBoxes(paths);
            const extendedBox = [
                actualBox[0] - 2,
                actualBox[1] - 3,
                actualBox[2] + 2,
                actualBox[3] + 3,
            ];
            const allBandPaths = pathsIntersectingBox(geom.vectorPaths, extendedBox)
                .filter(p => !(p.isThinH && (p.bbox[2] - p.bbox[0]) > dx * 1.6));
            if (!allBandPaths.length) continue;
            actualBox = unionAllPathBoxes(allBandPaths);
            // Skip stray single hairlines inside inline gaps
            if (allBandPaths.length === 1 && (actualBox[3] - actualBox[1]) <= 3) continue;

            recordBox(left.pageIndex, actualBox);
            inserts.push({
                charOffset: snapOffsetToWhitespace(text, idx + 1),
                pageIndex: left.pageIndex,
                bbox: actualBox,
                paths: allBandPaths,
            });
        }

        // Cross-node inline gap (e.g. italicized word before gap, or trailing "where ")
        if (nodeIndex + 1 < nodes.length && nodes[nodeIndex + 1]?.anchor?.textMap) {
            const nextBoxes = decodeSDTTextMapRuns(nodes[nodeIndex + 1].anchor.textMap);
            const left = boxes[boxes.length - 1];
            const right = nextBoxes[0];
            if (left && right && left.pageIndex === right.pageIndex && !left.vertical && !right.vertical) {
                const lineH = Math.max(7, left.rect[3] - left.rect[1], right.rect[3] - right.rect[1]);
                const dx = right.rect[0] - left.rect[2];
                if (Math.abs(left.rect[1] - right.rect[1]) <= lineH * 0.65
                    && dx >= Math.max(10.5, lineH * 1.15)
                    && dx <= 240) {
                    const geom = pageGeometryByPage.get(left.pageIndex);
                    const bandBox = [
                        left.rect[2] - 2,
                        Math.min(left.rect[1], right.rect[1]) - lineH * 0.45,
                        right.rect[0] + 2,
                        Math.max(left.rect[3], right.rect[3]) + lineH * 0.65,
                    ];
                    if (geom?.vectorPaths?.length && !isCoveredByBoxes(bandBox, coveredBoxesByPage?.get(left.pageIndex))) {
                        const paths = pathsIntersectingBox(geom.vectorPaths, bandBox)
                            .filter(p => !(p.isThinH && (p.bbox[2] - p.bbox[0]) > dx * 1.6));
                        if (paths.length) {
                            const actualBox = unionAllPathBoxes(paths);
                            recordBox(left.pageIndex, actualBox);
                            inserts.push({
                                charOffset: text.length,
                                pageIndex: left.pageIndex,
                                bbox: actualBox,
                                paths,
                            });
                        }
                    }
                }
            }
        }

        if (inserts.length) gapsByNodeIndex.set(nodeIndex, inserts);
    }
    return gapsByNodeIndex;
}

/**
 * Recover completely dropped or stubbed display equations (e.g. `(14a)`, `(14b)`,
 * `(19a)`, `(19b)`, `.`, flush-right `■`) when SDT omitted or misclassified vector math.
 */
export function buildPageVectorRecoveryPlan(sections, pageGeometryByPage, { preClaimedBoxesByPage = null } = {}) {
    const recoveredByBlockRef = new Map();
    const insertionsAfterRef = new Map();
    const inlineGapsByBlockRef = new Map();
    if (!Array.isArray(sections) || !pageGeometryByPage?.size) {
        return { recoveredByBlockRef, insertionsAfterRef, inlineGapsByBlockRef, coveredBoxesByPage: new Map() };
    }

    const coveredBoxesByPage = new Map();
    const stepBClaimedBoxesByPage = new Map();
    const recordCovered = (pageIndex, box) => {
        if (!Number.isSafeInteger(pageIndex) || !Array.isArray(box)) return;
        const list = coveredBoxesByPage.get(pageIndex) || [];
        list.push(box);
        coveredBoxesByPage.set(pageIndex, list);
        const listB = stepBClaimedBoxesByPage.get(pageIndex) || [];
        listB.push(box);
        stepBClaimedBoxesByPage.set(pageIndex, listB);
    };
    if (preClaimedBoxesByPage instanceof Map) {
        for (const [pageIndex, boxes] of preClaimedBoxesByPage) {
            for (const box of boxes || []) {
                recordCovered(pageIndex, box);
            }
        }
    }

    const orderedBlocksByPage = new Map();
    for (let sIdx = 0; sIdx < sections.length; sIdx++) {
        const blocks = Array.isArray(sections[sIdx]) ? sections[sIdx] : [];
        for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
            const block = blocks[bIdx];
            const rects = block?.anchor?.pageRects || [];
            const refKey = sections.length === 1 ? String(bIdx) : `${sIdx}.${bIdx}`;
            const charBoxes = collectBlockCharBoxes(block);
            for (const pr of rects) {
                if (!Array.isArray(pr) || pr.length < 5) continue;
                const pageIndex = pr[0];
                const box = [pr[1], pr[2], pr[3], pr[4]];
                if (['image', 'figure', 'table', 'math'].includes(block.type)) {
                    recordCovered(pageIndex, box);
                }
                const list = orderedBlocksByPage.get(pageIndex) || [];
                list.push({
                    block,
                    refKey,
                    box,
                    text: collectBlockText(block),
                    charBoxes: charBoxes.filter(b => b.pageIndex === pageIndex),
                });
                orderedBlocksByPage.set(pageIndex, list);
            }
        }
    }

    const STUB_PATTERN = /^(?:\(\d{1,3}[a-z]{0,2}\)|[.,:;]|\(\d{1,3}[a-z]{0,2}\)\s*[.,:;]|where\s*[\u25A0\uF080\uF0A7]?|[\u25A0\uF080\uF0A7])$/iu;
    const PURE_TAG_OR_PUNCT_PATTERN = /^(?:\(\d{1,3}[a-z]{0,2}\)\s*[.,:;]?|[.,:;])$/iu;

    // Step A: Run inline vector-gap detection on normal prose/heading/list blocks FIRST
    // so inline symbols (e.g. `\Psi_t` inside `"Since all ... are the same"`) are claimed
    // by their owning paragraph before display recovery runs!
    for (let sIdx = 0; sIdx < sections.length; sIdx++) {
        const blocks = Array.isArray(sections[sIdx]) ? sections[sIdx] : [];
        for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
            const block = blocks[bIdx];
            const refKey = sections.length === 1 ? String(bIdx) : `${sIdx}.${bIdx}`;
            if (['paragraph', 'heading', 'caption', 'note'].includes(block.type)
                && Array.isArray(block.content)) {
                const txt = collectBlockText(block).trim();
                if (!PURE_TAG_OR_PUNCT_PATTERN.test(txt)) {
                    const gaps = detectInlineVectorGaps(block.content, pageGeometryByPage, stepBClaimedBoxesByPage);
                    if (gaps.size) {
                        inlineGapsByBlockRef.set(refKey, gaps);
                    }
                }
            }
        }
    }

    // Step B: Cluster remaining uncovered vector paths & recover dropped/stubbed display equations.
    for (const [pageIndex, geom] of pageGeometryByPage) {
        const pageTop = geom.view[3];
        const pageBottom = geom.view[1];
        const pageLeft = geom.view[0];
        const pageRight = geom.view[2];
        const clusters = clusterVectorPaths(geom.vectorPaths, {
            mergeX: 16,
            mergeY: 2.5,
            view: geom.view,
        });
        if (!clusters.length) continue;

        const pageBlocks = orderedBlocksByPage.get(pageIndex) || [];
        const bandClusters = mergeHorizontalEquationClusters(clusters);

        for (const cluster of bandClusters) {
            const [cx1, cy1, cx2, cy2] = cluster.bbox;
            const cw = cx2 - cx1;
            const ch = cy2 - cy1;
            if (cw < 10 && ch < 8) continue;
            // Filter out horizontal separator rules / underlines regardless of segment count
            if (ch <= 5.5 && cluster.paths.every(p => p.isThinH)) continue;
            if (cluster.paths.length < 2 && cw < 18) continue;
            if (cy1 > pageTop - 52 || cy2 < pageBottom + 48) {
                if (ch <= 4) continue;
            }
            if (isCoveredByBoxes(cluster.bbox, stepBClaimedBoxesByPage.get(pageIndex))) continue;
            if (geom.imageBoxes?.some(imgBox => boxesOverlap(cluster.bbox, imgBox, 4))) continue;

            // Check whether actual text glyphs in a long prose line cover this cluster horizontally.
            // Note: equations on a trailing `(14a)`/`(14b)` line sit in EMPTY whitespace (`!overlapsTextGlyphs`)!
            const proseCoveringCluster = pageBlocks.find(entry => {
                if (entry.block.type !== 'paragraph') return false;
                const trimmed = entry.text.trim();
                if (PURE_TAG_OR_PUNCT_PATTERN.test(trimmed)) return false;
                if (cw > 32) {
                    // Display-width vector clusters (>32pt) cannot be tiny inline words unless text glyphs straddle them.
                    return textGlyphsStraddleBox(entry.charBoxes, cluster.bbox);
                }
                return textGlyphsStraddleBox(entry.charBoxes, cluster.bbox) || (
                    cy1 >= entry.box[1] - 4 && cy2 <= entry.box[3] + 4
                    && cx1 >= entry.box[0] - 4 && cx2 <= entry.box[2] + 4
                    && trimmed.length > 24
                );
            });
            if (proseCoveringCluster) continue;

            // 1. Check if this vector equation aligns horizontally with a stub SDT paragraph
            // (e.g. `(14a)`, `.`, `(19a)`, `(19b)`).
            const cyMid = (cy1 + cy2) / 2;
            const stubCandidate = pageBlocks.find(entry => {
                if (recoveredByBlockRef.has(entry.refKey)) return false;
                if (entry.block.type !== 'paragraph') return false;
                const trimmed = entry.text.trim();
                const isPureStub = PURE_TAG_OR_PUNCT_PATTERN.test(trimmed)
                    || STUB_PATTERN.test(trimmed);
                if (!isPureStub) return false;
                const byMid = (entry.box[1] + entry.box[3]) / 2;
                return Math.abs(byMid - cyMid) <= Math.max(13, ch * 0.55);
            });

            if (stubCandidate) {
                const isPureEqRow = PURE_TAG_OR_PUNCT_PATTERN.test(stubCandidate.text.trim())
                    || stubCandidate.block.flowClass === 'auxiliary';
                if (isPureEqRow && cluster.paths.length >= 2) {
                    const proseBoxes = pageBlocks
                        .filter(entry => entry !== stubCandidate
                            && !PURE_TAG_OR_PUNCT_PATTERN.test(entry.text.trim())
                            && !STUB_PATTERN.test(entry.text.trim())
                            && entry.text.trim().length > 10)
                        .map(entry => entry.box);
                    const stubMidY = (stubCandidate.box[1] + stubCandidate.box[3]) / 2;
                    const rowTextItems = (geom.textItems || []).filter(item => {
                        const s = item?.str?.trim();
                        if (!s) return false;
                        const ix1 = item.x;
                        const ix2 = item.x + Math.max(item.width || 0, 2);
                        const iy1 = item.y;
                        const iy2 = item.y + Math.max(item.height || 8, 6);
                        const iMidY = (iy1 + iy2) / 2;
                        if (iy1 < cy1 - 5 || iy1 > cy2 + 3) return false;
                        if (ix1 < Math.min(pageLeft + 20, cx1) - 8 || ix1 > Math.min(pageRight - 20, cx2 + 45)) return false;
                        const isTagOrPunct = /^(?:\(\d{1,3}[a-z]{0,2}\)|[.,:;■∎\uF080\uF0A7])$/iu.test(s);
                        if (proseBoxes.some(pb => boxesOverlap([ix1, iy1, ix2, iy2], pb, -2))) {
                            // Keep stub label aligned tightly on stub Y, never pull another block's prose sentence
                            return isTagOrPunct && Math.abs(iMidY - stubMidY) <= 10;
                        }
                        // Also exclude standalone multi-word prose lines slightly above/below vector eq band
                        if (!isTagOrPunct && s.length > 16 && Math.abs(iMidY - stubMidY) > 10) {
                            return false;
                        }
                        return true;
                    });
                    const tagItemsOnly = rowTextItems.filter(it => (
                        Math.abs(((it.y + (it.height || 8) / 2) - stubMidY)) <= 12
                        || /^(?:\(\d{1,3}[a-z]{0,2}\)|[.,:;■∎\uF080\uF0A7])$/iu.test(it.str.trim())
                    ));
                    const bandBox = expandBoxToText([cx1 - 2, cy1 - 2, cx2 + 2, cy2 + 2], tagItemsOnly);
                    recoveredByBlockRef.set(stubCandidate.refKey, {
                        pageIndex,
                        bbox: bandBox,
                        paths: cluster.paths,
                        textItems: rowTextItems,
                        label: stubCandidate.text.trim(),
                    });
                    recordCovered(pageIndex, bandBox);
                    continue;
                }
            }

            // 2. Completely unanchored or trailing display equation (including `(14a)`, `(14b)`, `where ■` eqs)!
            if (cw < 20 && cluster.paths.length < 4) continue;

            // Find the lowest block whose top/bottom is above or matches this equation's vertical position
            // (so `block[238]` ending in `(14a)` inserts right after `[238]`, `[241]` ending in `(14b)` right after `[241]`, etc.)
            let anchorAbove = null;
            for (const entry of pageBlocks) {
                if (entry.block.flowClass === 'auxiliary' && !recoveredByBlockRef.has(entry.refKey)) {
                    continue;
                }
                const entryMidY = (entry.box[1] + entry.box[3]) / 2;
                if (entry.box[3] >= cy2 - 4 && (entry.box[1] >= cy1 - 6 || entryMidY >= cyMid - 4)) {
                    if (!anchorAbove || entry.box[1] < anchorAbove.box[1]) {
                        anchorAbove = entry;
                    }
                }
            }
            if (!anchorAbove && pageBlocks.length) {
                anchorAbove = pageBlocks[0];
            }
            if (anchorAbove) {
                const bandBox = [cx1 - 2, cy1 - 2, cx2 + 2, cy2 + 2];
                const list = insertionsAfterRef.get(anchorAbove.refKey) || [];
                list.push({
                    pageIndex,
                    bbox: bandBox,
                    paths: cluster.paths,
                    textItems: [],
                    cyMid,
                });
                list.sort((a, b) => b.cyMid - a.cyMid);
                insertionsAfterRef.set(anchorAbove.refKey, list);
                recordCovered(pageIndex, bandBox);
            }
        }
    }

    return { recoveredByBlockRef, insertionsAfterRef, inlineGapsByBlockRef, coveredBoxesByPage };
}

function unionAllPathBoxes(paths) {
    let out = [...paths[0].bbox];
    for (let k = 1; k < paths.length; k++) {
        out = unionBoxes(out, paths[k].bbox);
    }
    return out;
}

function collectBlockCharBoxes(block) {
    const out = [];
    if (!Array.isArray(block?.content)) return out;
    for (const node of block.content) {
        if (node?.anchor?.textMap) {
            out.push(...decodeSDTTextMapRuns(node.anchor.textMap));
        }
    }
    return out;
}

function textGlyphsStraddleBox(charBoxes, box) {
    if (!charBoxes?.length) return false;
    const midY = (box[1] + box[3]) / 2;
    let hasLeftOnSameLine = false;
    let hasRightOnSameLine = false;
    for (const ch of charBoxes) {
        const cy = (ch.rect[1] + ch.rect[3]) / 2;
        if (Math.abs(cy - midY) > 7) continue;
        // Glyph strictly inside box horizontally?
        if (ch.rect[0] >= box[0] + 2 && ch.rect[2] <= box[2] - 2) return true;
        if (ch.rect[2] <= box[0] + 2) hasLeftOnSameLine = true;
        if (ch.rect[0] >= box[2] - 2) hasRightOnSameLine = true;
    }
    // Check if there are multiple text words inside the span or small gap inside prose sentence
    return hasLeftOnSameLine && hasRightOnSameLine && (box[2] - box[0]) < 32;
}

function mergeHorizontalEquationClusters(clusters) {
    const sorted = [...clusters].sort((a, b) => {
        const yDiff = (b.bbox[1] + b.bbox[3]) / 2 - (a.bbox[1] + a.bbox[3]) / 2;
        return Math.abs(yDiff) > 6 ? yDiff : a.bbox[0] - b.bbox[0];
    });
    const merged = [];
    for (const c of sorted) {
        const cMidY = (c.bbox[1] + c.bbox[3]) / 2;
        const cH = c.bbox[3] - c.bbox[1];
        const prev = merged.find(m => {
            const mMidY = (m.bbox[1] + m.bbox[3]) / 2;
            const mH = m.bbox[3] - m.bbox[1];
            // Same horizontal display row within reasonable inline gap (< 95pt), e.g. "(14a)  Y = ... ,  A = ..."
            const horizGap = Math.max(0, c.bbox[0] - m.bbox[2], m.bbox[0] - c.bbox[2]);
            return Math.abs(cMidY - mMidY) <= Math.max(8, Math.min(cH, mH) * 0.6)
                && horizGap <= 95;
        });
        if (prev) {
            prev.bbox = unionBoxes(prev.bbox, c.bbox);
            prev.paths.push(...c.paths);
        }
        else {
            merged.push({ bbox: [...c.bbox], paths: [...c.paths] });
        }
    }
    return merged;
}

function decodeConstructPathOp(args, nextOp, state) {
    let subpaths = [];
    let drawOp = null;
    let bbox = null;
    let segmentsCount = 0;

    if (typeof args[0] === 'number') {
        drawOp = args[0];
        const chunks = Array.isArray(args[1]) ? args[1] : [];
        for (const chunk of chunks) {
            if (!chunk || !chunk.length) continue;
            const parsed = parsePackedSubpaths(chunk, state.ctm);
            subpaths.push(...parsed.subpaths);
            segmentsCount += parsed.segmentsCount;
            if (parsed.bbox) bbox = bbox ? unionBoxes(bbox, parsed.bbox) : parsed.bbox;
        }
    }
    else if (Array.isArray(args[0])) {
        drawOp = nextOp;
        const parsed = parseUnpackedSubpaths(args[0], args[1] || [], state.ctm);
        subpaths = parsed.subpaths;
        segmentsCount = parsed.segmentsCount;
        bbox = parsed.bbox;
    }
    else {
        return null;
    }

    if (!subpaths.length || !bbox) return null;
    const isEndPath = drawOp === OPS.endPath;
    if (isEndPath) return null;

    const hasStroke = STROKE_DRAW_OPS.has(drawOp) || BOTH_DRAW_OPS.has(drawOp);
    const hasFill = FILL_DRAW_OPS.has(drawOp) || BOTH_DRAW_OPS.has(drawOp);
    if (!hasStroke && !hasFill) return null;

    return {
        subpaths,
        bbox,
        segmentsCount,
        hasStroke,
        hasFill,
        eo: EO_DRAW_OPS.has(drawOp),
    };
}

function parsePackedSubpaths(data, ctm) {
    const subpaths = [];
    let current = [];
    let bbox = null;
    let segmentsCount = 0;
    let i = 0;
    const recordPt = (x, y) => {
        const pt = applyMatrix(ctm, x, y);
        if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) return pt;
        bbox = bbox
            ? [Math.min(bbox[0], pt[0]), Math.min(bbox[1], pt[1]), Math.max(bbox[2], pt[0]), Math.max(bbox[3], pt[1])]
            : [pt[0], pt[1], pt[0], pt[1]];
        return pt;
    };

    while (i < data.length) {
        const cmd = data[i++];
        if (cmd === DrawOPS.moveTo && i + 1 < data.length) {
            if (current.length) subpaths.push(current);
            current = [];
            const pt = recordPt(data[i++], data[i++]);
            current.push({ op: 'M', pts: [pt] });
        }
        else if (cmd === DrawOPS.lineTo && i + 1 < data.length) {
            const pt = recordPt(data[i++], data[i++]);
            current.push({ op: 'L', pts: [pt] });
            segmentsCount++;
        }
        else if (cmd === DrawOPS.curveTo && i + 5 < data.length) {
            const p1 = recordPt(data[i++], data[i++]);
            const p2 = recordPt(data[i++], data[i++]);
            const p3 = recordPt(data[i++], data[i++]);
            current.push({ op: 'C', pts: [p1, p2, p3] });
            segmentsCount++;
        }
        else if (cmd === DrawOPS.quadraticCurveTo && i + 3 < data.length) {
            const p1 = recordPt(data[i++], data[i++]);
            const p2 = recordPt(data[i++], data[i++]);
            current.push({ op: 'Q', pts: [p1, p2] });
            segmentsCount++;
        }
        else if (cmd === DrawOPS.closePath) {
            current.push({ op: 'Z', pts: [] });
        }
        else {
            break;
        }
    }
    if (current.length) subpaths.push(current);
    return { subpaths, bbox, segmentsCount };
}

function parseUnpackedSubpaths(ops, coords, ctm) {
    const subpaths = [];
    let current = [];
    let bbox = null;
    let segmentsCount = 0;
    let cIdx = 0;
    let lastPt = [0, 0];
    const recordPt = (x, y) => {
        const pt = applyMatrix(ctm, x, y);
        bbox = bbox
            ? [Math.min(bbox[0], pt[0]), Math.min(bbox[1], pt[1]), Math.max(bbox[2], pt[0]), Math.max(bbox[3], pt[1])]
            : [pt[0], pt[1], pt[0], pt[1]];
        return pt;
    };

    for (const op of ops) {
        if (op === OPS.moveTo && cIdx + 1 < coords.length) {
            if (current.length) subpaths.push(current);
            current = [];
            lastPt = recordPt(coords[cIdx++], coords[cIdx++]);
            current.push({ op: 'M', pts: [lastPt] });
        }
        else if (op === OPS.lineTo && cIdx + 1 < coords.length) {
            lastPt = recordPt(coords[cIdx++], coords[cIdx++]);
            current.push({ op: 'L', pts: [lastPt] });
            segmentsCount++;
        }
        else if (op === OPS.curveTo && cIdx + 5 < coords.length) {
            const p1 = recordPt(coords[cIdx++], coords[cIdx++]);
            const p2 = recordPt(coords[cIdx++], coords[cIdx++]);
            lastPt = recordPt(coords[cIdx++], coords[cIdx++]);
            current.push({ op: 'C', pts: [p1, p2, lastPt] });
            segmentsCount++;
        }
        else if (op === OPS.curveTo2 && cIdx + 3 < coords.length) {
            const p2 = recordPt(coords[cIdx++], coords[cIdx++]);
            const p3 = recordPt(coords[cIdx++], coords[cIdx++]);
            current.push({ op: 'C', pts: [lastPt, p2, p3] });
            lastPt = p3;
            segmentsCount++;
        }
        else if (op === OPS.curveTo3 && cIdx + 3 < coords.length) {
            const p1 = recordPt(coords[cIdx++], coords[cIdx++]);
            const p3 = recordPt(coords[cIdx++], coords[cIdx++]);
            current.push({ op: 'C', pts: [p1, p3, p3] });
            lastPt = p3;
            segmentsCount++;
        }
        else if (op === OPS.closePath) {
            current.push({ op: 'Z', pts: [] });
        }
        else if (op === OPS.rectangle && cIdx + 3 < coords.length) {
            if (current.length) subpaths.push(current);
            const rx = coords[cIdx++];
            const ry = coords[cIdx++];
            const rw = coords[cIdx++];
            const rh = coords[cIdx++];
            const p0 = recordPt(rx, ry);
            const p1 = recordPt(rx + rw, ry);
            const p2 = recordPt(rx + rw, ry + rh);
            const p3 = recordPt(rx, ry + rh);
            subpaths.push([
                { op: 'M', pts: [p0] },
                { op: 'L', pts: [p1] },
                { op: 'L', pts: [p2] },
                { op: 'L', pts: [p3] },
                { op: 'Z', pts: [] },
            ]);
            current = [];
            lastPt = p0;
            segmentsCount += 4;
        }
    }
    if (current.length) subpaths.push(current);
    return { subpaths, bbox, segmentsCount };
}

function serializeSubpathsToSVG(subpaths, originX, topY) {
    const parts = [];
    for (const sp of subpaths || []) {
        for (const cmd of sp) {
            if (cmd.op === 'Z') {
                parts.push('Z');
                continue;
            }
            const coords = cmd.pts
                .map(([x, y]) => `${(x - originX).toFixed(2)} ${(topY - y).toFixed(2)}`)
                .join(' ');
            parts.push(`${cmd.op}${coords}`);
        }
    }
    return parts.join(' ');
}

function normalizeTextItems(items) {
    const out = [];
    for (const item of items) {
        if (!item || typeof item.str !== 'string') continue;
        const tr = item.transform;
        if (!Array.isArray(tr) || tr.length < 6) continue;
        const x = Number(tr[4]) || 0;
        const y = Number(tr[5]) || 0;
        const height = Math.max(
            Number(item.height) || 0,
            Math.hypot(Number(tr[2]) || 0, Number(tr[3]) || 0)
        );
        const width = Math.max(0, Number(item.width) || 0);
        const angle = Math.round(Math.atan2(Number(tr[1]) || 0, Number(tr[0]) || 1) * 180 / Math.PI);
        out.push({
            str: item.str,
            x,
            y,
            width,
            height,
            angle,
            fontName: item.fontName || '',
            hasEOL: Boolean(item.hasEOL),
        });
    }
    return out;
}

function pathsIntersectingBox(paths, box) {
    return paths.filter(path => boxesOverlap(path.bbox, box, 1));
}

function isCoveredByBoxes(box, boxes) {
    if (!Array.isArray(boxes) || !boxes.length) return false;
    const cx = (box[0] + box[2]) / 2;
    const cy = (box[1] + box[3]) / 2;
    return boxes.some(target => (
        cx >= target[0] - 4 && cx <= target[2] + 4
        && cy >= target[1] - 4 && cy <= target[3] + 4
    ));
}

function boxesOverlap(a, b, pad = 0) {
    return a[0] <= b[2] + pad
        && a[2] + pad >= b[0]
        && a[1] <= b[3] + pad
        && a[3] + pad >= b[1];
}

function unionBoxes(a, b) {
    return [
        Math.min(a[0], b[0]),
        Math.min(a[1], b[1]),
        Math.max(a[2], b[2]),
        Math.max(a[3], b[3]),
    ];
}

function expandBoxToText(box, textItems) {
    let out = [...box];
    for (const item of textItems) {
        out = unionBoxes(out, [
            item.x,
            item.y - 2,
            item.x + Math.max(item.width || 0, 2),
            item.y + Math.max(item.height || 8, 8),
        ]);
    }
    return out;
}

function collectBlockText(block) {
    if (!block) return '';
    if (Array.isArray(block.content)) {
        return block.content.map(node => {
            if (typeof node?.text === 'string') return node.text;
            if (Array.isArray(node?.content)) return collectBlockText(node);
            return '';
        }).join('');
    }
    return '';
}

function defaultGraphicsState() {
    return {
        ctm: [1, 0, 0, 1, 0, 0],
        lineWidth: 1,
        fillColor: '#1c1917',
        strokeColor: '#1c1917',
        fillIsWhite: false,
        strokeIsWhite: false,
        fillAlpha: 1,
        strokeAlpha: 1,
    };
}

function cloneGraphicsState(state) {
    return {
        ...state,
        ctm: [...state.ctm],
    };
}

function multiplyMatrices(m1, m2) {
    return [
        m1[0] * m2[0] + m1[2] * m2[1],
        m1[1] * m2[0] + m1[3] * m2[1],
        m1[0] * m2[2] + m1[2] * m2[3],
        m1[1] * m2[2] + m1[3] * m2[3],
        m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
        m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
    ];
}

function applyMatrix(m, x, y) {
    return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function matrixScaleFactor(m) {
    const sx = Math.hypot(m[0], m[1]);
    const sy = Math.hypot(m[2], m[3]);
    return (sx + sy) / 2 || 1;
}

function transformUnitSquare(ctm) {
    const corners = [
        applyMatrix(ctm, 0, 0),
        applyMatrix(ctm, 1, 0),
        applyMatrix(ctm, 0, 1),
        applyMatrix(ctm, 1, 1),
    ];
    const xs = corners.map(pt => pt[0]);
    const ys = corners.map(pt => pt[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function normalizePageView(view) {
    if (Array.isArray(view) && view.length >= 4 && view.every(Number.isFinite)) {
        return [view[0], view[1], view[2], view[3]];
    }
    return [0, 0, 612, 792];
}

function emptyGeometry(pageIndex) {
    return {
        pageIndex,
        view: [0, 0, 612, 792],
        rotation: 0,
        textItems: [],
        horizontalLines: [],
        verticalLines: [],
        vectorPaths: [],
        imageBoxes: [],
    };
}

function formatRGBColor(args) {
    if (typeof args[0] === 'string' && args[0].startsWith('#')) return args[0];
    const r = clampByte(args[0] > 1 ? Math.round(args[0]) : Math.round((Number(args[0]) || 0) * 255));
    const g = clampByte(args[1] > 1 ? Math.round(args[1]) : Math.round((Number(args[1]) || 0) * 255));
    const b = clampByte(args[2] > 1 ? Math.round(args[2]) : Math.round((Number(args[2]) || 0) * 255));
    return `rgb(${r},${g},${b})`;
}

function isNearWhiteColor(args) {
    if (typeof args[0] === 'string') {
        const s = args[0].toLowerCase();
        return s === '#ffffff' || s === '#fff';
    }
    const r = args[0] > 1 ? args[0] : (Number(args[0]) || 0) * 255;
    const g = args[1] > 1 ? args[1] : (Number(args[1]) || 0) * 255;
    const b = args[2] > 1 ? args[2] : (Number(args[2]) || 0) * 255;
    return r >= 248 && g >= 248 && b >= 248;
}

function clampByte(n) {
    return Math.max(0, Math.min(255, Number.isFinite(n) ? n : 0));
}

function normalizePUAText(value) {
    return String(value ?? '')
        .replace(/[\uF080\uF0A7\uF06E\uF071\uF0FE]/gu, '■')
        .replace(/\uF0B7/gu, '•')
        .replace(/\uF0B4/gu, '×')
        .replace(/\uF0B1/gu, '±');
}

function snapOffsetToWhitespace(text, rawOffset) {
    const pos = Math.max(0, Math.min(text.length, rawOffset));
    if (pos === 0 || pos === text.length) return pos;
    const prevIsWord = /\p{L}/u.test(text[pos - 1]);
    const curIsWord = /\p{L}/u.test(text[pos]);
    if (!prevIsWord || !curIsWord) return pos;
    // Scan short radius around `pos` so an inline symbol never slices inside an identifier/word
    for (let delta = 1; delta <= 6; delta++) {
        if (pos + delta <= text.length && (!text[pos + delta] || /[\s.,;:()[\]]/u.test(text[pos + delta]))) {
            return pos + delta;
        }
        if (pos - delta >= 0 && (!text[pos - delta] || /[\s.,;:()[\]]/u.test(text[pos - delta]))) {
            return pos - delta + 1;
        }
    }
    return pos;
}

function escapeXML(text) {
    return String(text ?? '')
        .replace(/&/gu, '&amp;')
        .replace(/</gu, '&lt;')
        .replace(/>/gu, '&gt;')
        .replace(/"/gu, '&quot;');
}
