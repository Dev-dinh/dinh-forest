const CONTROL_CHAR_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu;
const BOILERPLATE_ITEM_PATTERN = /(?:This content downloaded from|All use subject to|https?:\/\/about\.jstor\.org)/iu;
const CORRUPTED_CMAP_PATTERN = /[ðÞþÐ¤]|(?:\s|^)5(?:\s|$)(?=[^=]*\()|\b[A-Za-z]\s+5\s+[A-Za-z(]/u;
const PUA_GLYPH_PATTERN = /[\uE000-\uF8FF]/gu;
const TAG_ONLY_PATTERN = /^(?:\(\d{1,3}[a-z]{0,2}\)|[.,:;=\s()[\]]|\(\d{1,3}[a-z]{0,2}\)\s*[.,:;]?)*$/iu;
const RIGHT_LEFT_TAG_PATTERN = /^\(([A-Za-z0-9]{1,5}(?:\.[A-Za-z0-9]{1,3})?)\)$/;

const GREEK_TO_TEX = new Map([
    ['α', '\\alpha'], ['β', '\\beta'], ['γ', '\\gamma'], ['δ', '\\delta'],
    ['ε', '\\varepsilon'], ['ϵ', '\\epsilon'], ['ζ', '\\zeta'], ['η', '\\eta'],
    ['θ', '\\theta'], ['ϑ', '\\vartheta'], ['ι', '\\iota'], ['κ', '\\kappa'],
    ['λ', '\\lambda'], ['μ', '\\mu'], ['ν', '\\nu'], ['ξ', '\\xi'],
    ['π', '\\pi'], ['ϖ', '\\varpi'], ['ρ', '\\rho'], ['ϱ', '\\varrho'],
    ['σ', '\\sigma'], ['ς', '\\varsigma'], ['τ', '\\tau'], ['υ', '\\upsilon'],
    ['φ', '\\varphi'], ['ϕ', '\\phi'], ['χ', '\\chi'], ['ψ', '\\psi'],
    ['ω', '\\omega'],
    ['Γ', '\\Gamma'], ['Δ', '\\Delta'], ['Θ', '\\Theta'], ['Λ', '\\Lambda'],
    ['Ξ', '\\Xi'], ['Π', '\\Pi'], ['Σ', '\\Sigma'], ['Υ', '\\Upsilon'],
    ['Φ', '\\Phi'], ['Ψ', '\\Psi'], ['Ω', '\\Omega'],
]);

const SYMBOL_TO_TEX = new Map([
    ['−', '-'], ['–', '-'], ['—', '-'],
    ['×', '\\times'], ['·', '\\cdot'], ['∙', '\\cdot'], ['÷', '\\div'],
    ['±', '\\pm'], ['∓', '\\mp'],
    ['≤', '\\le'], ['⩽', '\\le'], ['≥', '\\ge'], ['⩾', '\\ge'],
    ['≠', '\\neq'], ['≈', '\\approx'], ['≡', '\\equiv'], ['∼', '\\sim'], ['≃', '\\simeq'],
    ['≅', '\\cong'], ['∝', '\\propto'],
    ['∈', '\\in'], ['∉', '\\notin'], ['⊂', '\\subset'], ['⊆', '\\subseteq'],
    ['⊃', '\\supset'], ['⊇', '\\supseteq'], ['∪', '\\cup'], ['∩', '\\cap'],
    ['∅', '\\emptyset'], ['∀', '\\forall'], ['∃', '\\exists'], ['¬', '\\neg'],
    ['∧', '\\land'], ['∨', '\\lor'], ['∇', '\\nabla'], ['∂', '\\partial'],
    ['∞', '\\infty'], ['∑', '\\sum'], ['∏', '\\prod'], ['∫', '\\int'],
    ['∬', '\\iint'], ['∮', '\\oint'], ['√', '\\sqrt'],
    ['→', '\\to'], ['←', '\\leftarrow'], ['↔', '\\leftrightarrow'],
    ['⇒', '\\Rightarrow'], ['⇐', '\\Leftarrow'], ['⇔', '\\Leftrightarrow'],
    ['↦', '\\mapsto'], ['↑', '\\uparrow'], ['↓', '\\downarrow'],
    ['⟨', '\\langle'], ['⟩', '\\rangle'],
    ['〈', '<'], ['〉', '>'],
    ['ʹ', "'"], ['′', "'"], ['″', "''"], ['∗', '*'],
    ['…', '\\dots'], ['⋯', '\\cdots'], ['⋮', '\\vdots'],
    ['‖', '\\|'], ['∥', '\\|'], ['\{', '\\{'], ['\}', '\\}'],
    ['■', '\\blacksquare'], ['∎', '\\blacksquare'],
]);

const COMBINING_ACCENTS = new Map([
    ['\u0307', '\\dot'], ['˙', '\\dot'],
    ['\u0302', '\\hat'], ['ˆ', '\\hat'],
    ['\u0304', '\\bar'], ['¯', '\\bar'],
    ['\u0303', '\\tilde'], ['˜', '\\tilde'],
    ['\u20D7', '\\vec'],
]);

const OPERATOR_FUNCTIONS = [
    'argmax', 'argmin', 'limsup', 'liminf',
    'exp', 'log', 'ln', 'max', 'min', 'sup', 'inf', 'lim',
    'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'det', 'dim', 'ker', 'Pr', 'cov', 'var',
];

const NON_THIN_PATH_EPS = 1.6;

/**
 * Pure-JS 2D PDF math -> LaTeX reconstructor (MaxTract-style heuristics).
 *
 * Returns `{ latex, display: true }` when structural confidence is high and the
 * emitted LaTeX has balanced braces/commands, or `null` when the block is
 * corrupted CMap text, empty/tag-only, or contains uncovered vector curves so
 * the caller falls back cleanly to crisp vector SVG / image crop.
 */
export function reconstructSDTMathLaTeX(block, pageGeometryOrMap = null) {
    if (!block || block.type !== 'math') return null;

    // If the PDF encodes math symbols (`=`, `β`, `−`, `{`) at low ASCII control
    // codepoints (`\u0000–\u001F`), text-layer extraction drops those symbols;
    // return `null` so the caller renders the formula as a crisp high-DPI crop.
    const rawWithControls = (Array.isArray(block?.content) ? block.content : [])
        .map(n => (typeof n?.text === 'string' ? n.text : ''))
        .join('');
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/u.test(rawWithControls)) {
        return null;
    }

    const rawText = collectCleanRawText(block);
    if (!rawText || rawText.length < 2) return null;
    if (TAG_ONLY_PATTERN.test(rawText)) return null;
    if (CORRUPTED_CMAP_PATTERN.test(rawText)) return null;

    const puaCount = (rawText.match(PUA_GLYPH_PATTERN) || []).length;
    if (puaCount > 0 && puaCount / Math.max(1, rawText.replace(/\s+/gu, '').length) > 0.15) {
        return null;
    }

    const pageRects = Array.isArray(block.anchor?.pageRects) ? block.anchor.pageRects : [];
    const primaryRect = pageRects.find(r => Array.isArray(r) && r.length >= 5) || null;
    const geom = resolvePageGeometry(pageGeometryOrMap, primaryRect?.[0]);

    // If vector paths inside this math block cannot be explained by simple fraction/table rules,
    // abort LaTeX synthesis so the caller falls back to full-fidelity vector SVG!
    if (primaryRect && geom && hasSignificantVectorInk(primaryRect, geom)) {
        return null;
    }
    if (primaryRect && geom?.textItems?.length && hasControlCharInRegion(primaryRect, geom)) {
        return null;
    }

    let synthesized = null;
    if (primaryRect && geom?.textItems?.length) {
        synthesized = synthesizeFromPageGeometry(block, primaryRect, geom);
    }
    if (!synthesized) {
        synthesized = synthesizeFromSDTNodes(block);
    }

    const cleaned = finalizeLaTeX(synthesized);
    if (!cleaned || cleaned.length < 2) return null;
    if (!hasBalancedBracesAndParens(cleaned)) return null;
    // Reject output that collapsed to only a tag or punctuation
    const withoutTag = cleaned.replace(/\\tag\{[^}]*\}/gu, '').trim();
    if (!withoutTag || /^[.,:;()[\]\s\\tag{}]*$/u.test(withoutTag)) return null;

    return { latex: cleaned, display: true };
}

function collectCleanRawText(block) {
    const raw = (Array.isArray(block?.content) ? block.content : [])
        .map(n => (typeof n?.text === 'string' ? n.text : ''))
        .join('')
        .replace(CONTROL_CHAR_PATTERN, '');
    // Strip trailing/embedded JSTOR download notices sometimes caught at page bottom
    const stripped = raw
        .replace(/This content downloaded from[\s\S]*$/iu, '')
        .replace(/\s+/gu, ' ')
        .trim();
    return stripped;
}

function hasControlCharInRegion(rect, geom) {
    const box = [rect[1], rect[2], rect[3], rect[4]];
    for (const rawItem of geom?.textItems || []) {
        const str = typeof rawItem?.str === 'string' ? rawItem.str : '';
        if (!/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/u.test(str)) continue;
        const x1 = Number(rawItem.x) || 0;
        const width = Math.max(Number(rawItem.width) || 0, 1.5);
        const height = Math.max(Number(rawItem.height) || 0, 4);
        const y1 = Number(rawItem.y) || 0;
        const xMid = x1 + width / 2;
        if (xMid >= box[0] - 4 && xMid <= box[2] + 6
            && y1 + height >= box[1] - 3 && y1 <= box[3] + 4) {
            return true;
        }
    }
    return false;
}

function resolvePageGeometry(pageGeometryOrMap, pageIndex) {
    if (!pageGeometryOrMap || !Number.isSafeInteger(pageIndex)) return null;
    if (pageGeometryOrMap instanceof Map) return pageGeometryOrMap.get(pageIndex) || null;
    return pageGeometryOrMap.pageIndex === pageIndex ? pageGeometryOrMap : null;
}

function hasSignificantVectorInk(rect, geom) {
    const box = [rect[1], rect[2], rect[3], rect[4]];
    const paths = (geom.vectorPaths || []).filter(p => (
        p?.bbox
        && p.bbox[2] >= box[0] - 2 && p.bbox[0] <= box[2] + 2
        && p.bbox[3] >= box[1] - 2 && p.bbox[1] <= box[3] + 2
    ));
    if (!paths.length) return false;
    const nonThin = paths.filter(p => !p.isThinH && !p.isThinV);
    // Tall vertical/piecewise brace paths (e.g. piecewise cases `{` in Springer PDFs)
    // require vector SVG / crop rendering rather than flat linear text extraction.
    const tallBracesOrCurves = paths.filter(p => (
        (p.bbox[3] - p.bbox[1]) >= 18
        && (p.bbox[2] - p.bbox[0]) <= 36
    ));
    return nonThin.length >= 4 || tallBracesOrCurves.length >= 2;
}

function synthesizeFromPageGeometry(block, rect, geom) {
    const box = [rect[1], rect[2], rect[3], rect[4]];
    const items = [];
    for (const rawItem of geom.textItems) {
        const rawStr0 = typeof rawItem?.str === 'string' ? rawItem.str : '';
        if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/u.test(rawStr0)) {
            const x1t = Number(rawItem.x) || 0;
            const wt = Math.max(Number(rawItem.width) || 0, 1.5);
            const ht = Math.max(Number(rawItem.height) || 0, 4);
            const y1t = Number(rawItem.y) || 0;
            if (x1t + wt / 2 >= box[0] - 4 && x1t + wt / 2 <= box[2] + 6 && y1t + ht >= box[1] - 3 && y1t <= box[3] + 4) {
                return null;
            }
        }
        const cleanedStr = rawStr0.replace(CONTROL_CHAR_PATTERN, '');
        if (!cleanedStr || !cleanedStr.trim()) continue;
        if (BOILERPLATE_ITEM_PATTERN.test(cleanedStr)) continue;
        const x1 = Number(rawItem.x) || 0;
        const width = Math.max(Number(rawItem.width) || 0, 1.5);
        const height = Math.max(Number(rawItem.height) || 0, 4);
        const y1 = Number(rawItem.y) || 0;
        const xMid = x1 + width / 2;
        const yMid = y1 + height / 2;
        // Require item midpoint inside the math block's vertical and horizontal footprint
        // (with small padding, while excluding stray page headers/footers outside box).
        if (xMid < box[0] - 4 || xMid > box[2] + 6) continue;
        if (y1 + height < box[1] - 3 || y1 > box[3] + 4) continue;
        // Reject corrupted glyphs inside items
        if (CORRUPTED_CMAP_PATTERN.test(cleanedStr)) return null;
        items.push({
            str: cleanedStr.trim(),
            rawStr: cleanedStr,
            x1,
            x2: x1 + width,
            xMid,
            y: y1,
            yTop: y1 + height,
            yMid,
            height,
            isAccent: COMBINING_ACCENTS.has(cleanedStr.trim()),
            isUnderscoreBar: /^_+$/u.test(cleanedStr.trim()),
        });
    }
    if (items.length < 2) return null;

    // Filter out JSTOR watermark lines and Springer/publisher bottom page numbers (e.g. `"123"`)
    const viewBottom = Number(geom?.view?.[1]) || 0;
    const cleanItems = items.filter(it => {
        if (it.y < box[1] - 1 || /UTC$/u.test(it.str)) return false;
        if (/^\d{1,4}$/u.test(it.str) && it.y <= viewBottom + 58) return false;
        return true;
    });
    if (cleanItems.length < 2) return null;

    // Strip isolated trailing publisher mark/page number at far right/bottom edge of formula
    if (cleanItems.length >= 3) {
        const sortedRight = [...cleanItems].sort((a, b) => a.x1 - b.x1);
        const last = sortedRight[sortedRight.length - 1];
        const prev = sortedRight[sortedRight.length - 2];
        if (/^(?:123|\d{1,3})$/u.test(last.str)
            && !/^\(\d/.test(last.str)
            && ((last.x1 - prev.x2 >= 28 && last.y <= prev.y - 3) || last.y <= box[1] + 2 && last.x1 > box[2] - 26)) {
            const idx = cleanItems.indexOf(last);
            if (idx >= 0) cleanItems.splice(idx, 1);
        }
    }

    // Recover vector-drawn `=` operators (two parallel short horizontal strokes stacked inside a gap)
    const boxPaths = (geom.horizontalLines || []).filter(l => (
        l.x2 >= box[0] - 2 && l.x1 <= box[2] + 2
        && l.y >= box[1] - 2 && l.y <= box[3] + 2
        && (l.x2 - l.x1) >= 4.5 && (l.x2 - l.x1) <= 16
    ));
    const usedBarsForEquals = new Set();
    for (let aIdx = 0; aIdx < boxPaths.length; aIdx++) {
        const a = boxPaths[aIdx];
        if (usedBarsForEquals.has(a)) continue;
        const b = boxPaths.find((cand, bIdx) => (
            bIdx > aIdx
            && !usedBarsForEquals.has(cand)
            && Math.abs(cand.x1 - a.x1) <= 1.8
            && Math.abs((cand.x2 - cand.x1) - (a.x2 - a.x1)) <= 2.2
            && Math.abs(cand.y - a.y) >= 1.4 && Math.abs(cand.y - a.y) <= 5.2
        ));
        if (!b) continue;
        const eqX1 = Math.min(a.x1, b.x1);
        const eqX2 = Math.max(a.x2, b.x2);
        const eqY1 = Math.min(a.y, b.y) - 1;
        const eqY2 = Math.max(a.y, b.y) + 1;
        const alreadyHasChar = cleanItems.some(it => (
            it.xMid >= eqX1 - 2 && it.xMid <= eqX2 + 2
            && it.yMid >= eqY1 - 4 && it.yMid <= eqY2 + 4
        ));
        if (!alreadyHasChar) {
            usedBarsForEquals.add(a);
            usedBarsForEquals.add(b);
            cleanItems.push({
                str: '=',
                rawStr: '=',
                x1: eqX1,
                x2: eqX2,
                xMid: (eqX1 + eqX2) / 2,
                y: eqY1,
                yTop: eqY2 + 4,
                yMid: (eqY1 + eqY2) / 2,
                height: 8,
                isAccent: false,
                isUnderscoreBar: false,
            });
        }
    }

    // Collect explicit horizontal fraction bars inside block box from PDF vector rules
    const hBars = (geom.horizontalLines || [])
        .filter(l => (
            l.x2 >= box[0] - 2 && l.x1 <= box[2] + 2
            && l.y >= box[1] - 2 && l.y <= box[3] + 2
            && (l.x2 - l.x1) >= 4
            && (l.x2 - l.x1) <= (box[2] - box[0]) * 0.85
        ))
        .map(l => ({ x1: l.x1, x2: l.x2, y: l.y, fromVector: true }));

    // Add PDF underscore-text fraction bars (used heavily in Classic TeX/AEA PDFs like Akcigit).
    // Note: the ink stroke of `_` sits just BELOW the text item baseline (`it.y - it.height * 0.1`),
    // separating the numerator immediately above from the denominator below.
    for (const it of cleanItems) {
        if (it.isUnderscoreBar) {
            hBars.push({
                x1: it.x1,
                x2: it.x2,
                y: it.y - it.height * 0.12,
                fromVector: false,
                sourceItem: it,
            });
        }
    }

    // Extract any left/right isolated equation tag like `(1)`, `(2)`, `(12)`
    const tagInfo = extractMarginEquationTag(cleanItems, box);
    const bodyItems = tagInfo ? cleanItems.filter(it => !tagInfo.usedItems.has(it)) : cleanItems;
    if (!bodyItems.length) return null;

    // Cluster into horizontal formula lines (separated vertically where no fraction/tall paren bridges them)
    const rowGroups = splitFormulaRows(bodyItems, hBars);
    const renderedRows = rowGroups.map(row => (
        render2DExpression(row.items, row.bars)
    )).filter(Boolean);
    if (!renderedRows.length) return null;

    let bodyLatex = renderedRows.length > 1
        ? `\\begin{aligned}\n${renderedRows.join(' \\\\\n')}\n\\end{aligned}`
        : renderedRows[0];

    if (tagInfo?.tag) {
        bodyLatex = `${bodyLatex} \\tag{${escapeTag(tagInfo.tag)}}`;
    }
    return bodyLatex;
}

function extractMarginEquationTag(items, box) {
    if (!items.length) return null;
    const sortedX = [...items].sort((a, b) => a.x1 - b.x1);
    // Check right-margin tag: `(12)` alone near right end
    const rightCandidates = [];
    for (let i = sortedX.length - 1; i >= 0 && i >= sortedX.length - 5; i--) {
        rightCandidates.unshift(sortedX[i]);
        const joined = rightCandidates.map(t => t.str).join('');
        const match = RIGHT_LEFT_TAG_PATTERN.exec(joined);
        if (match) {
            const groupLeft = Math.min(...rightCandidates.map(t => t.x1));
            const prev = sortedX[i - 1];
            const prevGap = prev ? groupLeft - prev.x2 : 0;
            if (prevGap >= 14 || groupLeft > (box[0] + box[2]) * 0.65) {
                return { tag: match[1], usedItems: new Set(rightCandidates) };
            }
        }
    }
    // Check left-margin tag: `(1)`, `(2)`, etc.
    const leftCandidates = [];
    for (let i = 0; i < Math.min(5, sortedX.length); i++) {
        leftCandidates.push(sortedX[i]);
        const joined = leftCandidates.map(t => t.str).join('');
        const match = RIGHT_LEFT_TAG_PATTERN.exec(joined);
        if (match) {
            const groupRight = Math.max(...leftCandidates.map(t => t.x2));
            const next = sortedX[i + 1];
            const nextGap = next ? next.x1 - groupRight : 0;
            if (nextGap >= 14) {
                return { tag: match[1], usedItems: new Set(leftCandidates) };
            }
        }
    }
    return null;
}

function splitFormulaRows(items, bars) {
    // Split distinct horizontal equation rows cleanly using core glyph Y intervals
    // (ignoring tall extensible delimiter chars like large `(` / `[` which bridge rows vertically).
    const heights = items.filter(t => !t.isUnderscoreBar).map(t => t.height).sort((a, b) => a - b);
    const baseH = heights.length ? heights[Math.floor(heights.length * 0.65)] : 10;

    // Exclude orphan tall-paren / empty control fragments at mismatched baseline before row clustering
    const sorted = [...items].sort((a, b) => b.y - a.y || a.x1 - b.x1);
    const intervals = [];
    for (const it of sorted) {
        const isStretchParen = /^[()[\]{}|]+$/u.test(it.str) && items.some(other => (
            other !== it && Math.abs(other.x1 - it.x1) < 16 && Math.abs(other.y - it.y) > 4
        ));
        if (isStretchParen) continue;
        const nearBar = bars.find(b => (
            it.xMid >= b.x1 - 2 && it.xMid <= b.x2 + 2
            && Math.abs((it.y + it.height * 0.35) - b.y) <= Math.max(11, baseH * 1.3)
        ));
        const yMin = nearBar ? Math.min(it.y - 0.5, nearBar.y - baseH * 0.75) : it.y - 0.5;
        const yMax = nearBar ? Math.max(it.yTop + 0.5, nearBar.y + baseH * 0.75) : it.yTop + 0.5;
        const match = intervals.find(iv => yMin <= iv.yMax + baseH * 0.12 && yMax >= iv.yMin - baseH * 0.12);
        if (match) {
            match.yMin = Math.min(match.yMin, yMin);
            match.yMax = Math.max(match.yMax, yMax);
            match.items.push(it);
        }
        else {
            intervals.push({ yMin, yMax, items: [it] });
        }
    }
    if (!intervals.length) {
        return [{ items, bars }];
    }
    // Re-attach delimiter tokens to nearest row interval
    for (const it of sorted) {
        if (intervals.some(iv => iv.items.includes(it))) continue;
        const ivMid = iv => (iv.yMin + iv.yMax) / 2;
        const itMid = (it.y + it.yTop) / 2;
        const nearest = [...intervals].sort((a, b) => Math.abs(ivMid(a) - itMid) - Math.abs(ivMid(b) - itMid))[0];
        if (nearest) nearest.items.push(it);
    }
    intervals.sort((a, b) => b.yMax - a.yMax);

    // Assign each bar to the row interval containing it
    return intervals.map(iv => ({
        items: iv.items,
        bars: bars.filter(b => b.y >= iv.yMin - 2 && b.y <= iv.yMax + 2),
    }));
}

function render2DExpression(items, bars = []) {
    const workingItems = items.filter(it => !it.isUnderscoreBar);
    if (!workingItems.length) return '';

    const normalH = workingItems.map(t => t.height).sort((a, b) => a - b);
    const baseH = normalH.length ? normalH[Math.floor(normalH.length * 0.65)] : 10;

    // 1. Pair combining accents (`˙`, `ˆ`, `¯`, `˜`) onto their base item first (prefer horizontal containment + larger glyph)
    const accents = workingItems.filter(it => it.isAccent);
    const nonAccents = workingItems.filter(it => !it.isAccent);
    const accentCmdByItem = new Map();
    for (const acc of accents) {
        let best = null;
        let bestScore = Infinity;
        for (const base of nonAccents) {
            if (acc.xMid >= base.x1 - 3 && acc.xMid <= base.x2 + 2
                && acc.y >= base.y - 2 && acc.y <= base.yTop + base.height * 0.95) {
                const score = Math.abs(base.xMid - acc.xMid) + Math.abs(base.yTop - acc.y) * 0.4 - base.height * 0.6;
                if (score < bestScore) {
                    bestScore = score;
                    best = base;
                }
            }
        }
        if (best) {
            accentCmdByItem.set(best, COMBINING_ACCENTS.get(acc.str));
        }
    }

    // 2. Detect valid fraction bars that genuinely separate numerator items above from denominator items below
    const claimedItems = new Set();
    const fractions = [];

    const sortedBars = [...bars].sort((a, b) => (b.x2 - b.x1) - (a.x2 - a.x1));
    for (const bar of sortedBars) {
        if (bar.sourceItem && claimedItems.has(bar.sourceItem)) continue;
        const barLen = bar.x2 - bar.x1;
        if (barLen < 3) continue;
        const xPad = Math.min(2.5, Math.max(1.0, barLen * 0.08));
        const yWindow = Math.max(14, Math.min(24, baseH * 2.2));
        const candidates = nonAccents.filter(it => (
            !claimedItems.has(it)
            && it.xMid >= bar.x1 - xPad
            && it.xMid <= bar.x2 + xPad
            && (it.x2 - it.x1) <= barLen * 1.8 + 6
            && it.y >= bar.y - yWindow
            && it.y <= bar.y + yWindow
        ));
        // Only treat items strictly above / below the bar (not on-baseline delimiters/commas)
        const numItems = candidates.filter(it => it.y + it.height * 0.15 > bar.y + 0.4);
        const denItems = candidates.filter(it => it.y + it.height * 0.35 <= bar.y + 0.4);
        if (!numItems.length || !denItems.length) continue;

        const fracBox = [
            Math.min(bar.x1, ...numItems.map(t => t.x1), ...denItems.map(t => t.x1)),
            bar.y,
            Math.max(bar.x2, ...numItems.map(t => t.x2), ...denItems.map(t => t.x2)),
            Math.max(...numItems.map(t => t.yTop)),
        ];
        if ((fracBox[2] - fracBox[0]) > barLen * 2.1 + 8) continue;

        for (const it of [...numItems, ...denItems]) claimedItems.add(it);
        if (bar.sourceItem) claimedItems.add(bar.sourceItem);

        const subBars = bars.filter(b => b !== bar && b.x1 >= fracBox[0] - 2 && b.x2 <= fracBox[2] + 2);
        const numTex = renderLinearOrStacked(numItems, subBars.filter(b => b.y > bar.y + 1), accentCmdByItem);
        const denTex = renderLinearOrStacked(denItems, subBars.filter(b => b.y < bar.y - 1), accentCmdByItem);
        fractions.push({
            kind: 'fraction',
            x1: fracBox[0],
            x2: fracBox[2],
            xMid: (fracBox[0] + fracBox[2]) / 2,
            y: bar.y - 3,
            yTop: Math.max(...numItems.map(t => t.yTop)),
            height: Math.max(10, Math.max(...numItems.map(t => t.yTop)) - Math.min(...denItems.map(t => t.y))),
            tex: `\\frac{${numTex || ' '}}{${denTex || ' '}}`,
        });
    }

    // 3. Detect stacked barless two-item fractions ONLY for tight 1-2 char math symbols
    // (where Elsevier omitted short hline in PDF, e.g. `W` directly centered above `T`).
    const leftoverAfterBars = nonAccents.filter(it => !claimedItems.has(it));
    for (const top of leftoverAfterBars) {
        if (claimedItems.has(top) || !/^[A-Za-zΑ-Ωα-ω]{1,2}$/u.test(top.str)) continue;
        if (top.height < baseH * 0.85) continue;
        const bottom = leftoverAfterBars.find(cand => (
            cand !== top
            && !claimedItems.has(cand)
            && /^[A-Za-zΑ-Ωα-ω]{1,2}$/u.test(cand.str)
            && cand.height >= baseH * 0.85
            && Math.abs(cand.xMid - top.xMid) <= 2.6
            && (top.y - cand.y) >= baseH * 1.15
            && (top.y - cand.y) <= baseH * 1.9
        ));
        if (bottom) {
            claimedItems.add(top);
            claimedItems.add(bottom);
            const fracBox = [
                Math.min(top.x1, bottom.x1),
                bottom.y,
                Math.max(top.x2, bottom.x2),
                top.yTop,
            ];
            fractions.push({
                kind: 'fraction',
                x1: fracBox[0],
                x2: fracBox[2],
                xMid: (fracBox[0] + fracBox[2]) / 2,
                y: (top.y + bottom.y) / 2 - 2,
                yTop: fracBox[3],
                height: Math.max(10, fracBox[3] - fracBox[1]),
                tex: `\\frac{${formatTokenTeX(top, accentCmdByItem)}}{${formatTokenTeX(bottom, accentCmdByItem)}}`,
            });
        }
    }

    const remaining = nonAccents.filter(it => !claimedItems.has(it));
    return renderMixedSequence([...remaining, ...fractions], accentCmdByItem);
}

function renderLinearOrStacked(items, bars, accentCmdByItem) {
    if (!items.length) return '';
    // Check for nested fraction bars
    if (bars.length) {
        const accents = []; // already mapped
        const fakeBarItems = [...items];
        const nestedFracs = [];
        const used = new Set();
        for (const bar of bars) {
            const xPad = 4;
            const cands = fakeBarItems.filter(it => !used.has(it) && it.xMid >= bar.x1 - xPad && it.xMid <= bar.x2 + xPad);
            const num = cands.filter(it => it.y > bar.y);
            const den = cands.filter(it => it.y <= bar.y);
            if (num.length && den.length) {
                for (const it of [...num, ...den]) used.add(it);
                nestedFracs.push({
                    kind: 'fraction',
                    x1: Math.min(bar.x1, ...cands.map(t => t.x1)),
                    x2: Math.max(bar.x2, ...cands.map(t => t.x2)),
                    xMid: (bar.x1 + bar.x2) / 2,
                    y: bar.y - 2,
                    yTop: Math.max(...num.map(t => t.yTop)),
                    height: 10,
                    tex: `\\frac{${renderMixedSequence(num, accentCmdByItem)}}{${renderMixedSequence(den, accentCmdByItem)}}`,
                });
            }
        }
        return renderMixedSequence([...fakeBarItems.filter(it => !used.has(it)), ...nestedFracs], accentCmdByItem);
    }
    return renderMixedSequence(items, accentCmdByItem);
}

function renderMixedSequence(tokens, accentCmdByItem) {
    if (!tokens.length) return '';
    const sorted = [...tokens].sort((a, b) => a.x1 - b.x1 || b.y - a.y);

    // Estimate main baseline Y from normal-sized (top 60% tallest) tokens excluding fractions and big integrals
    const normalHeights = sorted
        .filter(t => t.kind !== 'fraction' && !isBigOp(t.str))
        .map(t => t.height)
        .sort((a, b) => a - b);
    const maxNormalH = normalHeights.length ? normalHeights[normalHeights.length - 1] : 10;
    const baselineCandidates = sorted
        .filter(t => t.kind !== 'fraction' && !isBigOp(t.str) && t.height >= maxNormalH * 0.78)
        .map(t => t.y)
        .sort((a, b) => a - b);
    const mainBaselineY = baselineCandidates.length
        ? baselineCandidates[Math.floor(baselineCandidates.length / 2)]
        : sorted[0].y;
    const baseFontH = baselineCandidates.length ? maxNormalH : 10;

    // Classify each token relative to `mainBaselineY` as `'base'`, `'sup'`, or `'sub'`
    const tagged = [];
    for (const tok of sorted) {
        if (tok.kind === 'fraction') {
            tagged.push({ role: 'base', tok });
            continue;
        }
        const sizeRatio = tok.height / Math.max(1, baseFontH);
        const dy = tok.y - mainBaselineY;
        // Full-height non-script tokens (`sizeRatio >= 0.86`) stay on baseline unless immediately
        // stacked vertically as upper/lower limit on an integral/sum/product.
        if (isBigOp(tok.str) || (/^[()[\]{}|]+$/u.test(tok.str) && sizeRatio >= 0.86)) {
            tagged.push({ role: 'base', tok });
            continue;
        }
        let role = 'base';
        if (sizeRatio < 0.86) {
            if (dy >= baseFontH * 0.22) role = 'sup';
            else if (dy <= -baseFontH * 0.14) role = 'sub';
            else if (tok.height <= baseFontH * 0.76 && tagged.length) {
                role = dy > baseFontH * 0.1 ? 'sup' : 'sub';
            }
        }
        tagged.push({ role, tok });
    }

    // Group contiguous sub/sup tokens and attach sub before sup to the preceding base (handling ∫_0^1 where x of sup ≈ x of sub!)
    const parts = [];
    let i = 0;
    while (i < tagged.length) {
        const cur = tagged[i];
        if (cur.role === 'base') {
            const baseTex = formatTokenTeX(cur.tok, accentCmdByItem);
            let subToks = [];
            let supToks = [];
            let j = i + 1;
            while (j < tagged.length && tagged[j].role !== 'base') {
                if (tagged[j].role === 'sub') subToks.push(tagged[j].tok);
                else supToks.push(tagged[j].tok);
                j++;
            }
            let out = baseTex;
            if (subToks.length) {
                const subStr = renderScriptGroup(subToks, accentCmdByItem);
                if (subStr) out += `_{${subStr}}`;
            }
            if (supToks.length) {
                const supStr = renderScriptGroup(supToks, accentCmdByItem);
                if (supStr) {
                    // Primes stay cleaner directly if only primes
                    if (/^'+$/u.test(supStr)) out += supStr;
                    else out += `^{${supStr}}`;
                }
            }
            parts.push({ tex: out, raw: cur.tok.str || '' });
            i = j;
        }
        else {
            // Leading sub/sup with no preceding base (rare) -> render as normal token
            parts.push({ tex: formatTokenTeX(cur.tok, accentCmdByItem), raw: cur.tok.str || '' });
            i++;
        }
    }

    return joinTeXParts(parts);
}

function renderScriptGroup(toks, accentCmdByItem) {
    if (!toks.length) return '';
    // Handle nested sub-scripts inside a superscript (e.g. `e^{-\rho n_{ijt}}`!)
    const sorted = [...toks].sort((a, b) => a.x1 - b.x1);
    const maxH = Math.max(...sorted.map(t => t.height));
    const normalYs = sorted.filter(t => t.height >= maxH * 0.85).map(t => t.y).sort((a, b) => a - b);
    const scriptBaseY = normalYs.length ? normalYs[0] : sorted[0].y;

    const pieces = [];
    for (let i = 0; i < sorted.length; i++) {
        const tok = sorted[i];
        const dy = tok.y - scriptBaseY;
        const baseTex = formatTokenTeX(tok, accentCmdByItem);
        if (tok.height < maxH * 0.82 && pieces.length && dy <= -maxH * 0.14) {
            const nested = [tok];
            while (i + 1 < sorted.length && sorted[i + 1].height < maxH * 0.82 && (sorted[i + 1].y - scriptBaseY) <= -maxH * 0.14) {
                i++;
                nested.push(sorted[i]);
            }
            const sub = nested.map(n => formatTokenTeX(n, accentCmdByItem)).join('');
            pieces[pieces.length - 1].tex += `_{${sub}}`;
        }
        else {
            pieces.push({ tex: baseTex, raw: tok.str || '' });
        }
    }
    return joinTeXParts(pieces);
}

function formatTokenTeX(tok, accentCmdByItem) {
    if (tok.kind === 'fraction') return tok.tex;
    const raw = tok.str;
    let out = convertStringToTeX(raw);
    const acc = accentCmdByItem?.get(tok);
    if (acc && out) {
        out = `${acc}{${out}}`;
    }
    return out;
}

function convertStringToTeX(text) {
    let out = '';
    for (const ch of String(text || '')) {
        if (GREEK_TO_TEX.has(ch)) {
            out += `${GREEK_TO_TEX.get(ch)} `;
        }
        else if (SYMBOL_TO_TEX.has(ch)) {
            const sym = SYMBOL_TO_TEX.get(ch);
            out += sym.startsWith('\\') ? `${sym} ` : sym;
        }
        else if (ch === '{' || ch === '}' || ch === '$' || ch === '%' || ch === '&' || ch === '#') {
            out += `\\${ch}`;
        }
        else if (ch === '^' || ch === '_') {
            out += ch;
        }
        else {
            out += ch;
        }
    }
    // Convert known math function names like `exp`, `ln`, `max` when written as bare letters
    out = replaceMathOperatorNames(out);
    return out.trim();
}

function replaceMathOperatorNames(text) {
    let res = text;
    for (const fn of OPERATOR_FUNCTIONS) {
        // Match standalone operator function name, OR `ln` immediately glued before single variable like `lnY` or `lny`
        if (fn === 'ln' || fn === 'exp' || fn === 'log') {
            const gluedRe = new RegExp(`(?<!\\\\|[A-Za-z])(${fn})(?=[A-Za-z0-9(\\[{])`, 'gu');
            res = res.replace(gluedRe, `\\${fn} `);
        }
        const wordRe = new RegExp(`(?<!\\\\)\\b(${fn})\\b`, 'gu');
        res = res.replace(wordRe, `\\${fn}`);
    }
    res = res.replace(/(?<!\\|\w)\b(for|if|and|or|with|where|when|otherwise)\b(?!\s*\})/gu, ' \\text{ $1 } ');
    return res;
}

function joinTeXParts(parts) {
    let out = '';
    for (let i = 0; i < parts.length; i++) {
        const cur = parts[i].tex;
        if (!cur) continue;
        if (!out) {
            out = cur;
            continue;
        }
        const prevChar = out[out.length - 1];
        const nextChar = cur[0];
        const needsSpace = (/[A-Za-z]$/u.test(out) && /^[A-Za-z]/u.test(cur))
            || (/\\(?:int|sum|prod|in|le|ge|neq|equiv|approx|times|cdot|to|Rightarrow|alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|theta|iota|kappa|lambda|mu|nu|xi|pi|rho|sigma|tau|phi|varphi|chi|psi|omega|ln|exp|log|max|min|sup|inf|lim)$/u.test(out)
                && /^[A-Za-z0-9\\]/u.test(cur));
        if (needsSpace && prevChar !== ' ' && nextChar !== ' ') {
            out += ' ' + cur;
        }
        else {
            out += cur;
        }
    }
    return out;
}

function synthesizeFromSDTNodes(block) {
    const nodes = Array.isArray(block.content) ? block.content : [];
    const tokens = [];
    for (const node of nodes) {
        const text = typeof node?.text === 'string'
            ? node.text.replace(CONTROL_CHAR_PATTERN, '')
            : '';
        if (!text || BOILERPLATE_ITEM_PATTERN.test(text)) continue;
        const clean = convertStringToTeX(text);
        if (!clean) continue;
        if (node.style?.sup) tokens.push({ role: 'sup', tex: clean });
        else if (node.style?.sub) tokens.push({ role: 'sub', tex: clean });
        else tokens.push({ role: 'base', tex: clean });
    }
    if (!tokens.length) return '';

    let out = '';
    for (let i = 0; i < tokens.length; i++) {
        const cur = tokens[i];
        if (cur.role === 'base') {
            out += (out && !/[_\^{(\s]$/.test(out) ? ' ' : '') + cur.tex;
        }
        else {
            const sym = cur.role === 'sub' ? '_' : '^';
            out += `${sym}{${cur.tex}}`;
        }
    }
    // Extract trailing `(N)` or leading `(N)` equation tag cleanly
    out = out.trim();
    const leadTag = /^\(([A-Za-z0-9]{1,5})\)\s+([\s\S]+)$/.exec(out);
    if (leadTag) {
        return `${leadTag[2].trim()} \\tag{${escapeTag(leadTag[1])}}`;
    }
    const trailTag = /^([\s\S]+?)\s+\(([A-Za-z0-9]{1,5})\)$/.exec(out);
    if (trailTag) {
        return `${trailTag[1].trim()} \\tag{${escapeTag(trailTag[2])}}`;
    }
    return out;
}

function finalizeLaTeX(tex) {
    if (typeof tex !== 'string') return '';
    let out = tex
        .replace(CONTROL_CHAR_PATTERN, '')
        .replace(/This content downloaded from[\s\S]*$/iu, '')
        .replace(/\s+/gu, ' ')
        .replace(/([_^])\{\s*\}/gu, '')
        // Balance simple double subscripts like `a_{i}_{t}` -> `a_{it}` if adjacent
        .replace(/([_^])\{([^{}]+)\}\s*\1\{([^{}]+)\}/gu, '$1{$2 $3}')
        .trim();

    // Prevent KaTeX `Double subscript` / `Double superscript` parse errors by grouping adjacent scripts safely
    out = out.replace(/([A-Za-z0-9})\]])(_\{[^{}]+\})\s*(_\{[^{}]+\})/gu, '{$1$2}$3');
    out = out.replace(/([A-Za-z0-9})\]])(\^\{[^{}]+\})\s*(\^\{[^{}]+\})/gu, '{$1$2}$3');
    return out;
}

function hasBalancedBracesAndParens(tex) {
    let braceDepth = 0;
    for (let i = 0; i < tex.length; i++) {
        if (tex[i] === '\\') {
            i++;
            continue;
        }
        if (tex[i] === '{') braceDepth++;
        else if (tex[i] === '}') braceDepth--;
        if (braceDepth < 0) return false;
    }
    return braceDepth === 0;
}

function isBigOp(str) {
    return /^[∫∬∮∑∏]$/.test(String(str || '').trim());
}

function escapeTag(tag) {
    return String(tag || '').replace(/[{}]/g, '');
}
