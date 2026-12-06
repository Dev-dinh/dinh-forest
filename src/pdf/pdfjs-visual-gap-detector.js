/**
 * Hybrid PDF.js visual gap + uncovered image/vector chart recovery detector.
 *
 * Inspired by Zotero PDF.js gap-cropping (`findHiddenVisualGapBox` /
 * `stripCaptionAndTighten`) combined with PDF.js `OPS.paintImageXObject` and
 * `OPS.constructPath` cluster analysis so figures, charts, diagrams, and
 * uncaptioned visuals dropped by Zotero SDT are restored cleanly in reading order.
 */

const VISUAL_BLOCK_TYPES = new Set(['image', 'figure', 'table', 'math']);
const CAPTION_TEXT_PATTERN = /^(?:Figure|Fig\.?|Table|Chart|Graph|Diagram|Exhibit)\s*[A-Z]?\d*(?:\s*\(continued\)|\s*cont\.?|[\s.:—-]|$)/iu;
const PROSE_REF_VERB_PATTERN = /^(?:Figure|Fig\.?|Table|Chart)\s*[A-Z]?\d*\s+(?:shows|illustrates|presents|reports|compares|displays|summarizes|depicts|plots|reveals|indicates|provides|lists|estimates|suggests|demonstrates|contains|is|are|was|were|can|also|clearly|above|below|in|from)\b/iu;

export function buildMissingVisualRecoveryPlan(
    blocks,
    pageGeometryByPage,
    pagesMeta = []
) {
    const insertionsBeforeIndex = new Map();
    const insertionsAfterIndex = new Map();
    const claimedBoxesByPage = new Map();

    if (!Array.isArray(blocks) || !pageGeometryByPage?.size) {
        return { insertionsBeforeIndex, insertionsAfterIndex, claimedBoxesByPage };
    }

    const sdtVisualsByPage = new Map();
    const sdtProseByPage = new Map();
    const visibleBlocksByPage = new Map();
    const captionBlocksByPage = new Map();

    for (let idx = 0; idx < blocks.length; idx++) {
        const block = blocks[idx];
        if (!block || block.flowClass === 'excluded') continue;
        const text = collectBlockText(block).replace(/\s+/gu, ' ').trim();
        const rects = Array.isArray(block.anchor?.pageRects) ? block.anchor.pageRects : [];
        for (const pr of rects) {
            if (!Array.isArray(pr) || pr.length < 5) continue;
            const pageIndex = pr[0];
            const rect = normalizeRect([pr[1], pr[2], pr[3], pr[4]]);
            if (!rect) continue;
            const entry = { idx, block, type: block.type, rect, text };
            pushMapList(visibleBlocksByPage, pageIndex, entry);
            if (VISUAL_BLOCK_TYPES.has(block.type)) {
                pushMapList(sdtVisualsByPage, pageIndex, rect);
                pushMapList(claimedBoxesByPage, pageIndex, rect);
            }
            else {
                pushMapList(sdtProseByPage, pageIndex, entry);
            }
            const isCaption = block.type === 'caption'
                || (block.type === 'paragraph'
                    && text.length <= 260
                    && CAPTION_TEXT_PATTERN.test(text)
                    && !PROSE_REF_VERB_PATTERN.test(text));
            if (isCaption && !VISUAL_BLOCK_TYPES.has(block.type)) {
                pushMapList(captionBlocksByPage, pageIndex, entry);
            }
        }
    }

    const addClaimed = (pageIndex, box) => {
        pushMapList(claimedBoxesByPage, pageIndex, box);
    };

    for (const [pageIndex, geom] of pageGeometryByPage) {
        const view = normalizeView(geom?.view || pagesMeta?.[pageIndex]?.viewRect);
        const pageW = Math.max(1, view[2] - view[0]);
        const pageH = Math.max(1, view[3] - view[1]);
        const pageArea = pageW * pageH;
        const sdtVisuals = sdtVisualsByPage.get(pageIndex) || [];
        const proseEntries = sdtProseByPage.get(pageIndex) || [];
        const proseBoxes = proseEntries.map(e => e.rect);
        const recoveredOnPage = [];

        // Layer 1: Uncovered raster images (`geom.imageBoxes`)
        const rawImages = (geom?.imageBoxes || [])
            .map(b => clampRect(normalizeRect(b), view))
            .filter(box => {
                if (!box) return false;
                const w = box[2] - box[0];
                const h = box[3] - box[1];
                if (w < 42 || h < 32) return false;
                if (w * h > pageArea * 0.88) return false;
                // Skip tiny publisher logos in top/bottom 5% margins
                if ((box[1] > view[3] - pageH * 0.055 || box[3] < view[1] + pageH * 0.05) && h < 48) {
                    return false;
                }
                if (isCoveredByVisuals(box, sdtVisuals)) return false;
                if (proseCoverageRatio(box, proseBoxes) > 0.72) return false;
                return true;
            });

        const mergedImages = mergeNearbyBoxes(rawImages, 24);
        for (const box of mergedImages) {
            const expanded = expandBoxWithPlotContext(box, geom, proseBoxes, view);
            const rec = {
                pageIndex,
                bbox: expanded,
                kind: 'image',
                alt: 'Figure',
                source: 'raster-gap',
            };
            recoveredOnPage.push(rec);
            addClaimed(pageIndex, expanded);
        }

        // Layer 2: Uncovered vector chart / diagram clusters (keeps axes & gridlines!)
        const chartClusters = clusterUncoveredVectorCharts(
            geom?.vectorPaths || [],
            [...sdtVisuals, ...recoveredOnPage.map(r => r.bbox)],
            proseBoxes,
            view
        );
        for (const cluster of chartClusters) {
            const [x1, y1, x2, y2] = cluster.bbox;
            const w = x2 - x1;
            const h = y2 - y1;
            if (w < 75 || h < 50) continue;
            if (cluster.paths.length < 12 && !(w >= 115 && h >= 70 && cluster.paths.length >= 6)) {
                continue;
            }
            if (proseCoverageRatio(cluster.bbox, proseBoxes) > 0.45) continue;
            const expanded = expandBoxWithPlotContext(cluster.bbox, geom, proseBoxes, view);
            const rec = {
                pageIndex,
                bbox: expanded,
                kind: 'image',
                alt: 'Figure',
                source: 'vector-chart',
            };
            recoveredOnPage.push(rec);
            addClaimed(pageIndex, expanded);
        }

        // Layer 3: Orphan Caption Vertical Gap Recovery (r7-2actions-zotero.yml pattern)
        const visibleOnPage = (visibleBlocksByPage.get(pageIndex) || [])
            .slice()
            .sort((a, b) => b.rect[3] - a.rect[3] || a.rect[0] - b.rect[0]);
        const captions = captionBlocksByPage.get(pageIndex) || [];
        for (const cap of captions) {
            const existingNear = [...sdtVisuals, ...recoveredOnPage.map(r => r.bbox)]
                .some(box => verticalDistance(box, cap.rect) <= 140 && (box[2] - box[0]) >= 60 && (box[3] - box[1]) >= 45);
            if (existingNear) continue;

            const isTableCap = /^\s*Table\b/iu.test(cap.text);
            const gapBox = findHiddenVisualGapBoxForCaption(
                cap,
                visibleOnPage,
                [...sdtVisuals, ...recoveredOnPage.map(r => r.bbox)],
                geom,
                view,
                isTableCap
            );
            if (!gapBox) continue;
            const rec = {
                pageIndex,
                bbox: gapBox,
                kind: isTableCap ? 'table' : 'image',
                alt: extractCleanCaptionLabel(cap.text, isTableCap),
                source: 'caption-gap',
                anchorCapIdx: cap.idx,
            };
            recoveredOnPage.push(rec);
            addClaimed(pageIndex, gapBox);
        }

        // Attach recovered visuals to their exact reading-order block anchor
        for (const rec of recoveredOnPage) {
            const placement = resolveInsertionAnchor(rec, capListOrEmpty(captions), visibleOnPage, blocks.length);
            if (placement.before) {
                pushMapList(insertionsBeforeIndex, placement.index, rec);
            }
            else {
                pushMapList(insertionsAfterIndex, placement.index, rec);
            }
        }
    }

    // Sort multi-insertions per anchor top-to-bottom in reading order
    for (const list of insertionsBeforeIndex.values()) {
        list.sort((a, b) => b.bbox[3] - a.bbox[3] || a.bbox[0] - b.bbox[0]);
    }
    for (const list of insertionsAfterIndex.values()) {
        list.sort((a, b) => b.bbox[3] - a.bbox[3] || a.bbox[0] - b.bbox[0]);
    }

    return { insertionsBeforeIndex, insertionsAfterIndex, claimedBoxesByPage };
}

function capListOrEmpty(list) {
    return Array.isArray(list) ? list : [];
}

function resolveInsertionAnchor(rec, captions, visibleOnPage, totalBlocks) {
    if (Number.isSafeInteger(rec.anchorCapIdx)) {
        const isTable = rec.kind === 'table';
        return { index: rec.anchorCapIdx, before: !isTable };
    }
    const recMidY = (rec.bbox[1] + rec.bbox[3]) / 2;
    // If there is a Figure caption immediately below this recovered image, insert right BEFORE that caption!
    const matchingFigCap = captions
        .filter(cap => !/^\s*Table\b/iu.test(cap.text))
        .find(cap => cap.rect[3] <= rec.bbox[1] + 22 && rec.bbox[1] - cap.rect[3] <= 110);
    if (matchingFigCap) {
        return { index: matchingFigCap.idx, before: true };
    }
    // If there is a Table caption immediately above this recovered visual, insert right AFTER that caption!
    const matchingTableCap = captions
        .filter(cap => /^\s*Table\b/iu.test(cap.text))
        .find(cap => cap.rect[1] >= rec.bbox[3] - 20 && cap.rect[1] - rec.bbox[3] <= 110);
    if (matchingTableCap) {
        return { index: matchingTableCap.idx, before: false };
    }
    // Otherwise attach right after the lowest visible block above this visual on the same page
    let aboveBlock = null;
    for (const entry of visibleOnPage) {
        const entryMidY = (entry.rect[1] + entry.rect[3]) / 2;
        if (entry.rect[1] >= rec.bbox[3] - 12 || entryMidY >= recMidY + 8) {
            if (!aboveBlock || entry.rect[1] < aboveBlock.rect[1]) {
                aboveBlock = entry;
            }
        }
    }
    if (aboveBlock) return { index: aboveBlock.idx, before: false };
    if (visibleOnPage.length) return { index: visibleOnPage[0].idx, before: true };
    return { index: Math.max(0, totalBlocks - 1), before: false };
}

function findHiddenVisualGapBoxForCaption(
    cap,
    visibleOnPage,
    occupiedVisuals,
    geom,
    view,
    isTable
) {
    const pageW = Math.max(1, view[2] - view[0]);
    const pageH = Math.max(1, view[3] - view[1]);
    const pageCeiling = view[3] - pageH * 0.065;
    const pageFloor = view[1] + pageH * 0.048;

    let gapLowY;
    let gapHighY;

    if (!isTable) {
        // Look primarily ABOVE figure caption (up to previous visible block bottom)
        const above = visibleOnPage
            .filter(e => e.idx !== cap.idx && e.rect[1] > cap.rect[3] - 2)
            .sort((a, b) => a.rect[1] - b.rect[1])[0];
        gapLowY = cap.rect[3] + 4;
        gapHighY = above ? Math.min(pageCeiling, above.rect[1] - 4) : pageCeiling;
        // Fallback below caption if gap above is too small (e.g. Fig caption on top)
        if (gapHighY - gapLowY < 65) {
            const below = visibleOnPage
                .filter(e => e.idx !== cap.idx && e.rect[3] < cap.rect[1] + 2)
                .sort((a, b) => b.rect[3] - a.rect[3])[0];
            gapHighY = cap.rect[1] - 4;
            gapLowY = below ? Math.max(pageFloor, below.rect[3] + 4) : pageFloor;
        }
    }
    else {
        // Tables usually sit BELOW their caption
        const below = visibleOnPage
            .filter(e => e.idx !== cap.idx && e.rect[3] < cap.rect[1] + 2)
            .sort((a, b) => b.rect[3] - a.rect[3])[0];
        gapHighY = cap.rect[1] - 4;
        gapLowY = below ? Math.max(pageFloor, below.rect[3] + 4) : pageFloor;
    }

    if (gapHighY - gapLowY < 65) return null;

    const rawBox = [view[0] + pageW * 0.04, gapLowY, view[2] - pageW * 0.04, gapHighY];
    if (isCoveredByVisuals(rawBox, occupiedVisuals)) return null;

    // Tighten around actual ink (images, vector paths, or non-prose text) inside the gap
    const inkBoxes = [];
    for (const ib of geom?.imageBoxes || []) {
        const nb = clampRect(normalizeRect(ib), view);
        if (nb && boxesOverlap(nb, rawBox, 4)) inkBoxes.push(nb);
    }
    for (const vp of geom?.vectorPaths || []) {
        if (!vp?.bbox) continue;
        if (boxesOverlap(vp.bbox, rawBox, 2)) inkBoxes.push(vp.bbox);
    }
    for (const ti of geom?.textItems || []) {
        if (!ti?.str?.trim()) continue;
        const tb = [ti.x, ti.y, ti.x + Math.max(ti.width || 0, 2), ti.y + Math.max(ti.height || 8, 6)];
        if (boxesOverlap(tb, rawBox, -1) && !boxesOverlap(tb, cap.rect, 2)) {
            inkBoxes.push(tb);
        }
    }
    if (inkBoxes.length < 2) return null;
    let tight = unionMany(inkBoxes);
    tight = [
        Math.max(view[0] + 6, tight[0] - 8),
        Math.max(gapLowY, tight[1] - 6),
        Math.min(view[2] - 6, tight[2] + 8),
        Math.min(gapHighY, tight[3] + 6),
    ];
    if ((tight[2] - tight[0]) < 60 || (tight[3] - tight[1]) < 45) return null;
    return tight;
}

function clusterUncoveredVectorCharts(vectorPaths, excludeBoxes, proseBoxes, view) {
    const pageW = Math.max(1, view[2] - view[0]);
    const pageH = Math.max(1, view[3] - view[1]);
    const items = (Array.isArray(vectorPaths) ? vectorPaths : [])
        .filter(path => {
            if (!path?.bbox) return false;
            const [x1, y1, x2, y2] = path.bbox;
            const w = x2 - x1;
            const h = y2 - y1;
            if (w * h > pageW * pageH * 0.8) return false;
            // Skip running header/footer rules in outer top/bottom margin
            if (path.isThinH && (y1 > view[3] - pageH * 0.07 || y2 < view[1] + pageH * 0.06)) {
                return false;
            }
            if (isCoveredByVisuals(path.bbox, excludeBoxes)) return false;
            // Do not absorb vector math/underline strokes inside normal prose lines
            if (proseCoverageRatio(path.bbox, proseBoxes) > 0.65 && h < 22) return false;
            return true;
        })
        .map(path => ({ bbox: [...path.bbox], paths: [path] }));

    if (!items.length) return [];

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

    const mergeX = 18;
    const mergeY = 12;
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

    const groups = new Map();
    for (let i = 0; i < items.length; i++) {
        const r = find(i);
        let g = groups.get(r);
        if (!g) {
            g = { bbox: [...items[i].bbox], paths: [] };
            groups.set(r, g);
        }
        else {
            g.bbox = unionBoxes(g.bbox, items[i].bbox);
        }
        g.paths.push(items[i].paths[0]);
    }
    return [...groups.values()];
}

function expandBoxWithPlotContext(box, geom, proseBoxes, view) {
    let out = [...box];
    const searchPad = 24;
    const halo = [out[0] - searchPad, out[1] - searchPad, out[2] + searchPad, out[3] + searchPad];

    // Expand to include nearby chart axes / borders
    for (const vp of geom?.vectorPaths || []) {
        if (!vp?.bbox) continue;
        if (boxesOverlap(vp.bbox, halo, 0) && proseCoverageRatio(vp.bbox, proseBoxes) < 0.35) {
            const w = vp.bbox[2] - vp.bbox[0];
            const h = vp.bbox[3] - vp.bbox[1];
            if (w < (view[2] - view[0]) * 0.92 && h < (view[3] - view[1]) * 0.92) {
                out = unionBoxes(out, vp.bbox);
            }
        }
    }

    // Expand to include short axis tick / legend labels not belonging to prose/caption blocks
    for (const item of geom?.textItems || []) {
        const str = item?.str?.trim();
        if (!str || str.length > 48) continue;
        if (/^(?:Figure|Fig\.?|Table)\s*[A-Z]?\d+\b/iu.test(str)) continue;
        const ib = [
            item.x,
            item.y,
            item.x + Math.max(item.width || 0, 2),
            item.y + Math.max(item.height || 8, 6),
        ];
        if (!boxesOverlap(ib, [out[0] - 20, out[1] - 18, out[2] + 20, out[3] + 18], 0)) continue;
        const insideProse = proseBoxes.some(pb => boxesOverlap(ib, pb, -1));
        if (!insideProse) {
            out = unionBoxes(out, ib);
        }
    }

    return clampRect([out[0] - 6, out[1] - 6, out[2] + 6, out[3] + 6], view) || box;
}

function extractCleanCaptionLabel(text, isTable) {
    const match = /\b(Figure|Fig\.?|Table|Chart|Graph)\s*([A-Z]?\d+)\b/iu.exec(String(text || ''));
    if (match) {
        return `${isTable ? 'Table' : 'Figure'} ${match[2]}`;
    }
    return isTable ? 'Table' : 'Figure';
}

function mergeNearbyBoxes(boxes, pad = 20) {
    if (boxes.length <= 1) return boxes.map(b => [...b]);
    const list = boxes.map(b => [...b]);
    let changed = true;
    while (changed) {
        changed = false;
        for (let i = 0; i < list.length; i++) {
            for (let j = i + 1; j < list.length; j++) {
                if (boxesOverlap(list[i], list[j], pad)) {
                    list[i] = unionBoxes(list[i], list[j]);
                    list.splice(j, 1);
                    changed = true;
                    break;
                }
            }
            if (changed) break;
        }
    }
    return list;
}

function isCoveredByVisuals(box, visuals) {
    const area = Math.max(1, (box[2] - box[0]) * (box[3] - box[1]));
    const cx = (box[0] + box[2]) / 2;
    const cy = (box[1] + box[3]) / 2;
    for (const target of visuals) {
        if (cx >= target[0] - 8 && cx <= target[2] + 8 && cy >= target[1] - 8 && cy <= target[3] + 8) {
            return true;
        }
        const ov = intersectionArea(box, target);
        if (ov / area >= 0.25) return true;
    }
    return false;
}

function proseCoverageRatio(box, proseBoxes) {
    const area = Math.max(1, (box[2] - box[0]) * (box[3] - box[1]));
    let covered = 0;
    for (const pb of proseBoxes) {
        covered += intersectionArea(box, pb);
    }
    return Math.min(1, covered / area);
}

function intersectionArea(a, b) {
    const w = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]));
    const h = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
    return w * h;
}

function verticalDistance(a, b) {
    if (a[1] > b[3]) return a[1] - b[3];
    if (b[1] > a[3]) return b[1] - a[3];
    return 0;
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

function unionMany(boxes) {
    let out = [...boxes[0]];
    for (let i = 1; i < boxes.length; i++) out = unionBoxes(out, boxes[i]);
    return out;
}

function normalizeRect(rect) {
    if (!Array.isArray(rect) || rect.length < 4 || !rect.every(Number.isFinite)) return null;
    const x1 = Math.min(rect[0], rect[2]);
    const y1 = Math.min(rect[1], rect[3]);
    const x2 = Math.max(rect[0], rect[2]);
    const y2 = Math.max(rect[1], rect[3]);
    return x2 > x1 && y2 > y1 ? [x1, y1, x2, y2] : null;
}

function clampRect(rect, view) {
    if (!rect) return null;
    const x1 = Math.max(view[0], Math.min(view[2], rect[0]));
    const y1 = Math.max(view[1], Math.min(view[3], rect[1]));
    const x2 = Math.max(view[0], Math.min(view[2], rect[2]));
    const y2 = Math.max(view[1], Math.min(view[3], rect[3]));
    return x2 > x1 && y2 > y1 ? [x1, y1, x2, y2] : null;
}

function normalizeView(view) {
    if (Array.isArray(view) && view.length >= 4 && view.every(Number.isFinite)) {
        return [
            Math.min(view[0], view[2]),
            Math.min(view[1], view[3]),
            Math.max(view[0], view[2]),
            Math.max(view[1], view[3]),
        ];
    }
    return [0, 0, 612, 792];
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

function pushMapList(map, key, val) {
    const arr = map.get(key) || [];
    arr.push(val);
    map.set(key, arr);
}
