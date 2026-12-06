import {
    createZoteroOpenPDFURI,
    obsidianSDTBlockLink,
    sdtRefBlockID,
} from './zotero-source-links.js';
import {
    detectTableCropRotation,
    reconstructSDTTableHTML,
} from './sdt-table-reconstructor.js';
import { reconstructSDTMathLaTeX } from '../pdf/pdfjs-math-reconstructor.js';
import {
    buildPageVectorRecoveryPlan,
    renderPathsToSVG,
} from '../pdf/pdfjs-vector-ink-detector.js';
import { buildMissingVisualRecoveryPlan } from '../pdf/pdfjs-visual-gap-detector.js';

const SAFE_EXTERNAL_URL = /^(?:https?|zotero):\/\//iu;
const PUBLISHER_WATERMARK_PARAGRAPH = /(?:Downloaded from https?:\/\/[^\s]*(?:onlinelibrary\.wiley\.com|academic\.oup\.com|jstor\.org|tandfonline\.com|sciencedirect\.com)|Wiley Online Library on \[[\d/]+\]\.\s*See the Terms and Conditions|This content downloaded from [\d.]+ on )/iu;
const PUA_GLYPH_MAP = new Map([
    ['\uF080', '■'],
    ['\uF0A7', '■'],
    ['\uF06E', '■'],
    ['\uF071', '■'],
    ['\uF0FE', '■'],
    ['\uF0B7', '•'],
    ['\uF0B4', '×'],
    ['\uF0B1', '±'],
    ['\uF0A3', '≤'],
    ['\uF0B3', '≥'],
    ['\uF0B9', '≠'],
    ['\uF0BB', '≈'],
    ['\uF0AE', '→'],
    ['\uF0DE', '⇒'],
]);
const PUA_GLYPH_REGEX = /[\uF080\uF0A7\uF06E\uF071\uF0FE\uF0B7\uF0B4\uF0B1\uF0A3\uF0B3\uF0B9\uF0BB\uF0AE\uF0DE]/gu;

export function normalizeSDTPrivateUseGlyphs(value) {
    if (typeof value !== 'string' || !value) return '';
    return value
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu, '')
        .replace(PUA_GLYPH_REGEX, ch => PUA_GLYPH_MAP.get(ch) || ch);
}

export function convertSDTToMarkdown({
    structure,
    source,
    assets = [],
    target = 'obsidian',
    pageGeometry = null,
}) {
    validateStructure(structure);
    const context = createContext(structure, source, assets, target, pageGeometry);
    const sections = [];
    if (target !== 'reader') {
        const toc = renderOutline(structure.catalog.outline, context);
        if (toc) sections.push({ markdown: '## Contents\n\n' + toc });
    }
    const mergedParts = target === 'reader'
        ? buildMergedPartMap(structure.content, context.pageGeometry)
        : null;
    context.mergedParts = mergedParts;
    for (let index = 0; index < structure.content.length; index += 1) {
        let block = structure.content[index];
        if (block?.flowClass === 'excluded' || context.noteRefs.has(String(index))) {
            continue;
        }
        let mergedAnchors = null;
        let chainIndices = [index];
        if (mergedParts?.continuationIndices.has(index)) {
            continue;
        }
        if (mergedParts?.roots.has(index)) {
            const merged = mergedParts.roots.get(index);
            block = merged.block;
            mergedAnchors = merged.anchors;
            if (Array.isArray(merged.chainIndices)) {
                chainIndices = merged.chainIndices;
            }
        }
        emitMissingVisualInsertions(
            context.visualPlan?.insertionsBeforeIndex?.get(index),
            sections,
            context,
            `pre-${index}`
        );
        const rendered = renderBlock(block, [index], context, 0, mergedAnchors);
        if (rendered) sections.push({ markdown: rendered, block });
        emitMissingVisualInsertions(
            context.visualPlan?.insertionsAfterIndex?.get(index),
            sections,
            context,
            `post-${index}`
        );
        if (context.vectorPlan?.insertionsAfterRef?.size) {
            for (const cIdx of chainIndices) {
                const insertions = context.vectorPlan.insertionsAfterRef.get(String(cIdx));
                if (!insertions?.length) continue;
                for (let uIdx = 0; uIdx < insertions.length; uIdx++) {
                    const ins = insertions[uIdx];
                    const svg = renderPathsToSVG(ins.paths, ins.bbox, {
                        textItems: ins.textItems || [],
                    });
                    if (!svg) continue;
                    const svgPath = registerGeneratedSVG(
                        context,
                        `assets/sdt-eq-${cIdx}-${uIdx}.svg`,
                        svg,
                        'display-math'
                    );
                    sections.push({
                        markdown: `![display-math](${svgPath})`,
                        block: {
                            type: 'math',
                            anchor: { pageRects: [[ins.pageIndex, ...ins.bbox]] },
                        },
                    });
                }
            }
        }
    }
    if (context.footnotes.length) {
        sections.push(...context.footnotes);
    }
    const assembled = assembleSDTSections(sections, structure);
    return {
        markdown: assembled.markdown,
        sourceMap: assembled.sourceMap,
        assets: context.assets || [],
        generatedAssets: context.generatedAssets || [],
        figureRequests: context.figureRequests || [],
        outline: structure.catalog.outline,
        diagnostics: context.diagnostics,
    };
}

export function convertSDTDOMToMarkdown({
    dom,
    source,
    assets = [],
    target = 'obsidian',
}) {
    if (!dom?.childNodes) {
        throw new Error('A cloned SDT document is required');
    }
    const diagnostics = { unresolvedRefs: 0, unsafeLinks: 0, missingPages: 0 };
    const context = {
        source,
        diagnostics,
        currentPage: 1,
        lastEmittedPage: null,
        target,
        assets: Array.isArray(assets) ? [...assets] : [],
        assetCursor: 0,
    };
    const markdown = [...dom.childNodes]
        .map(node => renderDOMNode(node, context, 0))
        .filter(Boolean)
        .join('\n\n')
        .replace(/\n{3,}/gu, '\n\n')
        .trim();
    return {
        markdown: markdown ? markdown + '\n' : '',
        assets: context.assets,
        diagnostics,
    };
}

function createContext(
    structure,
    source,
    assets = [],
    target = 'obsidian',
    pageGeometry = null
) {
    const nodeByRef = new Map();
    indexBlocks(structure.content, [], nodeByRef);
    const noteRefs = new Set();
    if (target !== 'reader') {
        for (const [key, node] of nodeByRef) {
            if (node?.type === 'note' && Array.isArray(node.backRefs)
                && node.backRefs.length) {
                noteRefs.add(key);
            }
        }
    }
    const referencedAnchors = new Set();
    collectOutlineAnchors(structure.catalog.outline, referencedAnchors);
    collectTextRefAnchors(nodeByRef, referencedAnchors);

    const geomMap = pageGeometry instanceof Map ? pageGeometry : null;
    const inlineGapsByNode = new WeakMap();
    let visualPlan = null;
    let vectorPlan = null;
    if (target === 'reader' && geomMap?.size) {
        visualPlan = buildMissingVisualRecoveryPlan(
            structure.content,
            geomMap,
            structure.catalog?.pages || []
        );
        vectorPlan = buildPageVectorRecoveryPlan([structure.content], geomMap, {
            preClaimedBoxesByPage: visualPlan.claimedBoxesByPage,
        });
        for (const [blockRef, gapsByNodeIndex] of vectorPlan.inlineGapsByBlockRef || []) {
            const block = structure.content[Number(blockRef)];
            if (!Array.isArray(block?.content)) continue;
            for (const [nodeIndex, gaps] of gapsByNodeIndex) {
                const nodeObj = block.content[nodeIndex];
                if (nodeObj && gaps?.length) {
                    inlineGapsByNode.set(nodeObj, gaps);
                }
            }
        }
    }

    return {
        structure,
        source,
        target,
        lastEmittedPage: null,
        assets: Array.isArray(assets) ? [...assets] : [],
        generatedAssets: [],
        assetCursor: 0,
        figureRequests: [],
        pageGeometry: geomMap,
        visualPlan,
        vectorPlan,
        inlineGapsByNode,
        nodeByRef,
        noteRefs,
        referencedAnchors,
        renderedFootnotes: new Set(),
        footnotes: [],
        headingLevels: outlineHeadingLevels(structure.catalog.outline),
        diagnostics: {
            unresolvedRefs: 0,
            unsafeLinks: 0,
            missingPages: 0,
        },
    };
}

function emitMissingVisualInsertions(insertions, sections, context, prefix) {
    if (!Array.isArray(insertions) || !insertions.length) return;
    for (let idx = 0; idx < insertions.length; idx++) {
        const ins = insertions[idx];
        const syntheticBlock = {
            type: ins.kind || 'image',
            anchor: { pageRects: [[ins.pageIndex, ...ins.bbox]] },
        };
        const anchor = `sdt-rec-${prefix}-${idx}`;
        const label = ins.alt || (ins.kind === 'table' ? 'Table' : 'Figure');
        const fallback = `> 🖼️ **${escapeMarkdown(label)}**`;
        const cropped = requestSDTCrop(syntheticBlock, anchor, label, fallback, context, { pad: 2 });
        if (cropped) {
            sections.push({ markdown: cropped, block: syntheticBlock });
        }
    }
}

function registerGeneratedSVG(context, path, svg, alt = 'display-math') {
    context.generatedAssets.push({
        path,
        mimeType: 'image/svg+xml',
        data: svg.data,
        alt,
    });
    return path;
}

function collectOutlineAnchors(items, referencedAnchors) {
    for (const item of items || []) {
        const id = Array.isArray(item?.ref) ? sdtRefBlockID(item.ref) : '';
        if (id) referencedAnchors.add(id);
        if (Array.isArray(item?.children)) {
            collectOutlineAnchors(item.children, referencedAnchors);
        }
    }
}

function collectTextRefAnchors(nodeByRef, referencedAnchors) {
    for (const block of nodeByRef.values()) {
        if (Array.isArray(block?.content)) {
            for (const node of block.content) {
                for (const targetRef of Array.isArray(node?.refs) ? node.refs : []) {
                    const targetID = sdtRefBlockID(targetRef);
                    if (targetID) referencedAnchors.add(targetID);
                }
            }
        }
    }
}

function buildMergedPartMap(blocks, pageGeometry = null) {
    const continuationIndices = new Set();
    const roots = new Map();
    if (!Array.isArray(blocks)) return { continuationIndices, roots };
    for (let index = 0; index < blocks.length; index += 1) {
        const block = blocks[index];
        if (!block || block.flowClass === 'excluded') continue;
        // Merge fragmented same-page unstructured `table` blocks (often created by 90-deg landscape tables).
        if (block.type === 'table' && !continuationIndices.has(index) && !isTableRows(block.content)) {
            const firstRect = block.anchor?.pageRects?.[0];
            if (Array.isArray(firstRect) && firstRect.length >= 5) {
                const pageIndex = firstRect[0];
                const isNarrowOrRotated = (firstRect[3] - firstRect[1]) < 140
                    || ((firstRect[4] - firstRect[2]) > (firstRect[3] - firstRect[1]) * 1.35)
                    || detectTableCropRotation(block, pageGeometry) > 0;
                if (isNarrowOrRotated) {
                    const chainIndices = [index];
                    const mergedContent = [...(Array.isArray(block.content) ? block.content : [])];
                    const mergedPageRects = [...(block.anchor?.pageRects || [])];
                    const anchors = [sdtRefBlockID([index])].filter(Boolean);
                    for (let nextIdx = index + 1; nextIdx < blocks.length; nextIdx++) {
                        const cand = blocks[nextIdx];
                        if (!cand || cand.flowClass === 'excluded') continue;
                        if (cand.type !== 'table' || isTableRows(cand.content)) break;
                        const candRect = cand.anchor?.pageRects?.[0];
                        if (!Array.isArray(candRect) || candRect[0] !== pageIndex) break;
                        chainIndices.push(nextIdx);
                        continuationIndices.add(nextIdx);
                        const a = sdtRefBlockID([nextIdx]);
                        if (a) anchors.push(a);
                        if (Array.isArray(cand.content)) {
                            if (mergedContent.length && cand.content.length) mergedContent.push({ text: ' ' });
                            mergedContent.push(...cand.content);
                        }
                        if (Array.isArray(cand.anchor?.pageRects)) {
                            mergedPageRects.push(...cand.anchor.pageRects);
                        }
                    }
                    if (chainIndices.length > 1) {
                        const samePageRects = mergedPageRects.filter(r => r[0] === pageIndex);
                        const unionRect = [
                            pageIndex,
                            Math.min(...samePageRects.map(r => r[1])),
                            Math.min(...samePageRects.map(r => r[2])),
                            Math.max(...samePageRects.map(r => r[3])),
                            Math.max(...samePageRects.map(r => r[4])),
                        ];
                        roots.set(index, {
                            anchors,
                            chainIndices,
                            block: {
                                ...block,
                                content: mergedContent,
                                anchor: {
                                    ...(block.anchor || {}),
                                    pageRects: [unionRect],
                                },
                            },
                        });
                        continue;
                    }
                }
            }
        }
        if (Array.isArray(block.previousPart)) continue;
        if (!Array.isArray(block.nextPart)) continue;
        if (block.type !== 'paragraph' && block.type !== 'heading') continue;
        const chainIndices = [index];
        const seen = new Set([index]);
        let cursor = block;
        while (Array.isArray(cursor?.nextPart) && cursor.nextPart.length === 1) {
            const nextIdx = cursor.nextPart[0];
            if (!Number.isSafeInteger(nextIdx) || nextIdx < 0
                || nextIdx >= blocks.length || seen.has(nextIdx)) {
                break;
            }
            const nextBlock = blocks[nextIdx];
            if (!nextBlock || nextBlock.flowClass === 'excluded'
                || nextBlock.type !== block.type) {
                break;
            }
            seen.add(nextIdx);
            chainIndices.push(nextIdx);
            cursor = nextBlock;
        }
        if (chainIndices.length <= 1) continue;
        const mergedContent = [];
        const mergedPageRects = [];
        const anchors = [];
        for (let partPos = 0; partPos < chainIndices.length; partPos += 1) {
            const partIdx = chainIndices[partPos];
            if (partPos > 0) continuationIndices.add(partIdx);
            const partAnchor = sdtRefBlockID([partIdx]);
            if (partAnchor) anchors.push(partAnchor);
            const part = blocks[partIdx];
            const nodes = Array.isArray(part.content) ? part.content : [];
            if (mergedContent.length && nodes.length) {
                const prevText = lastPartText(mergedContent);
                const nextText = firstPartText(nodes);
                if (prevText.endsWith('\u00ad')) {
                    stripLastSoftHyphen(mergedContent);
                }
                else if (prevText && nextText && !/[\s\u00ad-]$/u.test(prevText)
                    && !/^\s/u.test(nextText)) {
                    mergedContent.push({ text: ' ' });
                }
            }
            for (const node of nodes) mergedContent.push(node);
            for (const rect of part?.anchor?.pageRects || []) mergedPageRects.push(rect);
        }
        roots.set(index, {
            anchors,
            chainIndices,
            block: {
                ...block,
                content: mergedContent,
                anchor: {
                    ...(block.anchor || {}),
                    pageRects: mergedPageRects,
                },
            },
        });
    }
    return { continuationIndices, roots };
}

function lastPartText(nodes) {
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
        if (typeof nodes[i]?.text === 'string' && nodes[i].text.length) {
            return nodes[i].text;
        }
    }
    return '';
}

function firstPartText(nodes) {
    for (let i = 0; i < nodes.length; i += 1) {
        if (typeof nodes[i]?.text === 'string' && nodes[i].text.length) {
            return nodes[i].text;
        }
    }
    return '';
}

function stripLastSoftHyphen(nodes) {
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
        if (typeof nodes[i]?.text === 'string' && nodes[i].text.endsWith('\u00ad')) {
            nodes[i] = { ...nodes[i], text: nodes[i].text.slice(0, -1) };
            return;
        }
    }
}

function validateStructure(structure) {
    if (!structure || typeof structure !== 'object'
        || !/^1\./u.test(String(structure.schemaVersion || ''))
        || structure.metadata?.processor?.type !== 'pdf'
        || !Array.isArray(structure.catalog?.outline)
        || !Array.isArray(structure.catalog?.pages)
        || !Array.isArray(structure.content)) {
        throw new Error('A supported PDF SDT document is required');
    }
}

function indexBlocks(blocks, parentRef, index) {
    for (let offset = 0; offset < blocks.length; offset += 1) {
        const block = blocks[offset];
        if (!block || typeof block !== 'object') continue;
        const ref = [...parentRef, offset];
        index.set(ref.join('.'), block);
        if (block.type === 'list') {
            for (let itemIndex = 0; itemIndex < block.content.length; itemIndex += 1) {
                const item = block.content[itemIndex];
                const itemRef = [...ref, itemIndex];
                index.set(itemRef.join('.'), item);
                if (isBlockArray(item.content)) {
                    indexBlocks(item.content, itemRef, index);
                }
            }
        }
        else if (block.type === 'blockquote' && Array.isArray(block.content)) {
            indexBlocks(block.content, ref, index);
        }
        else if (block.type === 'table' && isTableRows(block.content)) {
            for (let rowIndex = 0; rowIndex < block.content.length; rowIndex += 1) {
                const row = block.content[rowIndex];
                for (let cellIndex = 0; cellIndex < row.content.length; cellIndex += 1) {
                    indexBlocks(
                        row.content[cellIndex].content || [],
                        [...ref, rowIndex, cellIndex],
                        index
                    );
                }
            }
        }
    }
}

function sdtBlockLink(ref, label, context, { escapeLabel = true } = {}) {
    if (context?.target === 'reader') {
        const blockID = sdtRefBlockID(ref);
        const text = escapeLabel ? escapeMarkdown(label || '') : String(label || '');
        return blockID && text ? `[${text}](#${blockID})` : text;
    }
    return obsidianSDTBlockLink(ref, label) || label;
}

function emitReaderPageMarker(block, context) {
    const pageIndex = firstPageIndex(block?.anchor);
    if (pageIndex === null) return '';
    const page = pageIndex + 1;
    if (page !== context.lastEmittedPage) {
        context.lastEmittedPage = page;
        const label = context.structure.catalog.pages[pageIndex]?.label || page;
        return `<!-- zotero-page: ${escapeMarkdown(String(label))} -->`;
    }
    return '';
}

function emitDOMReaderPageMarker(context) {
    if (context.currentPage && context.currentPage !== context.lastEmittedPage) {
        context.lastEmittedPage = context.currentPage;
        return `<!-- zotero-page: ${context.currentPage} -->`;
    }
    return '';
}

function renderOutline(items, context, depth = 0) {
    const lines = [];
    for (const item of items || []) {
        const link = item?.ref
            ? sdtBlockLink(item.ref, item.title, context)
            : '';
        if (link) lines.push(`${'  '.repeat(depth)}- ${link}`);
        const children = renderOutline(item?.children, context, depth + 1);
        if (children) lines.push(children);
    }
    return lines.join('\n');
}

function outlineHeadingLevels(items, depth = 2, result = new Map()) {
    for (const item of items || []) {
        if (Array.isArray(item?.ref)) {
            const key = item.ref.join('.');
            result.set(key, Math.min(result.get(key) || 6, depth));
        }
        outlineHeadingLevels(item?.children, Math.min(6, depth + 1), result);
    }
    return result;
}

function renderBlock(block, ref, context, depth, mergedAnchors = null) {
    if (!block || block.flowClass === 'excluded') return '';
    const key = ref.join('.');
    const anchor = sdtRefBlockID(ref);
    let content = '';
    const stubRecovery = depth === 0 && context.target === 'reader'
        ? context.vectorPlan?.recoveredByBlockRef?.get(key)
        : null;
    if (stubRecovery) {
        const svg = renderPathsToSVG(stubRecovery.paths, stubRecovery.bbox, {
            textItems: stubRecovery.textItems || [],
        });
        if (svg) {
            const svgPath = registerGeneratedSVG(
                context,
                `assets/sdt-stub-${anchor || key}.svg`,
                svg,
                'display-math'
            );
            content = `![display-math](${svgPath})`;
        }
    }
    if (!content) {
        switch (block.type) {
            case 'heading': {
                const level = context.headingLevels.get(key) || 2;
                content = `${'#'.repeat(level)} ${renderText(block.content, context)}`;
                break;
            }
            case 'paragraph':
            case 'caption':
            case 'note':
                if (context.target === 'reader'
                    && PUBLISHER_WATERMARK_PARAGRAPH.test(plainText(block.content))) {
                    return '';
                }
                if (context.target === 'reader' && depth === 0 && isSDTFootnoteBlock(block)) {
                    content = renderReaderFootnoteBlock(block, context);
                }
                else {
                    content = renderText(block.content, context, {
                        inCaption: block.type === 'caption',
                    });
                }
                break;
            case 'math': {
                const math = normalizeSDTPrivateUseGlyphs(plainText(block.content)).trim();
                const fallback = math ? `$$\n${math}\n$$` : '';
                if (context.target === 'reader') {
                    const reconstructed = context.pageGeometry?.size
                        ? reconstructSDTMathLaTeX(block, context.pageGeometry)
                        : null;
                    if (reconstructed?.latex) {
                        content = `$$\n${reconstructed.latex}\n$$`;
                        break;
                    }
                    const vectorMath = renderMathBlockVectorSVG(block, anchor || key, context);
                    if (vectorMath) {
                        content = vectorMath;
                        break;
                    }
                    const cropped = requestSDTCrop(block, anchor, 'Equation', fallback, context, { pad: 6 });
                    if (cropped) {
                        content = cropped;
                        break;
                    }
                }
                content = fallback;
                break;
            }
            case 'figure':
            case 'image': {
                const rawLabel = plainText(block.content).trim();
                const isAxisGarbage = /^[\d\s.,:;–—-]+$/.test(rawLabel) && rawLabel.length > 15;
                let asset = null;
                if (context.assetCursor < context.assets.length) {
                    asset = context.assets[context.assetCursor++];
                }
                const label = context.target === 'reader'
                    ? 'Figure'
                    : ((!isAxisGarbage && rawLabel) || asset?.alt || 'Figure');
                if (asset?.path) {
                    content = `![${escapeMarkdown(label)}](${asset.path})`;
                }
                else {
                    const fallback = (!isAxisGarbage && rawLabel && context.target !== 'reader')
                        ? `> 🖼️ **${escapeMarkdown(rawLabel)}**`
                        : '> 🖼️ **Figure**';
                    content = requestSDTCrop(block, anchor, label, fallback, context, { pad: 4 }) || fallback;
                }
                break;
            }
            case 'preformatted':
                content = fencedCode(plainText(block.content));
                break;
            case 'blockquote': {
                const raw = block.content.map((child, index) => renderBlock(
                    child,
                    [...ref, index],
                    context,
                    depth + 1
                )).filter(Boolean).join('\n\n').trim();
                const isAxisGarbage = /^[\d\s.,:;–—-]+$/.test(raw) && raw.length > 15;
                if (isAxisGarbage) {
                    content = '';
                } else {
                    content = raw.split('\n').map(line => `> ${line}`).join('\n');
                }
                break;
            }
            case 'list':
                content = renderList(block, ref, context, depth);
                break;
            case 'table':
                if (context.target === 'reader' && !isTableRows(block.content)) {
                    const htmlTable = reconstructSDTTableHTML(block, context.pageGeometry);
                    if (htmlTable) {
                        content = htmlTable;
                        break;
                    }
                    const fallback = renderTable(block, ref, context);
                    const cropRotation = detectTableCropRotation(block, context.pageGeometry);
                    content = requestSDTCrop(block, anchor, 'Table', fallback, context, { pad: 6, cropRotation }) || fallback;
                }
                else {
                    content = renderTable(block, ref, context);
                }
                break;
            default:
                context.diagnostics.unresolvedRefs++;
                return '';
        }
    }
    if (!content) return '';
    if (context.target === 'reader') {
        const pageMarker = emitReaderPageMarker(block, context);
        const candidateAnchors = mergedAnchors?.length ? mergedAnchors : (anchor ? [anchor] : []);
        const activeAnchors = candidateAnchors.filter((id, idx) => (
            (idx === 0 && block.type === 'heading') || context.referencedAnchors?.has(id)
        ));
        const anchorSep = content.startsWith('<!--') ? '\n\n' : '\n';
        const anchorTags = activeAnchors.length
            ? activeAnchors.map(id => `<!-- sdt: ${id} -->`).join('\n') + anchorSep
            : '';
        const body = `${anchorTags}${content}`;
        return pageMarker ? `${pageMarker}\n\n${body}` : body;
    }
    const pageLink = sourceLinkForBlock(block, context);
    const suffix = [anchor ? `^${anchor}` : '', pageLink].filter(Boolean).join(' · ');
    return suffix ? `${content}\n\n${suffix}` : content;
}

function isSDTFootnoteBlock(block) {
    if (block?.type === 'note') return true;
    if (block?.type !== 'paragraph' || block?.flowClass !== 'auxiliary') return false;
    const nodes = Array.isArray(block.content) ? block.content : [];
    const first = nodes.find(n => typeof n?.text === 'string' && n.text.trim().length > 0);
    if (!first?.style?.sup) return false;
    return /^(?:\d{1,3}|[*∗†‡§¶])$/u.test(first.text.trim());
}

const UNICODE_DIGITS = Object.freeze(['⁰', '¹', '²', '³', '⁴', '⁵', '⁶', '⁷', '⁸', '⁹']);

function toFootnoteMark(raw) {
    const trimmed = String(raw || '').trim();
    if (/^\d+$/u.test(trimmed)) {
        return [...trimmed].map(ch => UNICODE_DIGITS[Number(ch)] || ch).join('');
    }
    if (trimmed === '*' || trimmed === '∗') return '\\*';
    return trimmed;
}

function renderReaderFootnoteBlock(block, context) {
    const nodes = Array.isArray(block.content) ? block.content : [];
    const firstIndex = nodes.findIndex(n => typeof n?.text === 'string' && n.text.trim().length > 0);
    if (firstIndex < 0) return '';
    const first = nodes[firstIndex];
    let prefix = '';
    let restStart = firstIndex;
    if (first?.style?.sup && /^(?:\d{1,3}|[*∗†‡§¶])$/u.test(first.text.trim())) {
        prefix = toFootnoteMark(first.text) + ' ';
        restStart = firstIndex + 1;
    }
    const rest = renderText(nodes.slice(restStart), context).trim();
    const body = `${prefix}${rest}`.trim();
    if (!body) return '';
    const quoted = body.split('\n').map(line => `> ${line}`).join('\n');
    return `<!-- mktero-note: footnote -->\n\n${quoted}`;
}

function padBBox(bbox, pad) {
    if (!Array.isArray(bbox) || bbox.length !== 4 || !(pad > 0)) return bbox;
    const x0 = Math.max(0, Math.min(998, bbox[0] - pad));
    const y0 = Math.max(0, Math.min(998, bbox[1] - pad));
    const x1 = Math.max(x0 + 1, Math.min(1000, bbox[2] + pad));
    const y1 = Math.max(y0 + 1, Math.min(1000, bbox[3] + pad));
    return [x0, y0, x1, y1];
}

function requestSDTCrop(block, anchor, label, fallback, context, { pad = 4, cropRotation = 0 } = {}) {
    if (!anchor || !context?.structure?.catalog?.pages) return '';
    const locations = sourceLocationsForBlock(block, context.structure.catalog.pages);
    if (!locations.length) return '';
    const lines = [];
    for (let i = 0; i < locations.length; i += 1) {
        const loc = locations[i];
        const page = context.structure.catalog.pages[loc.pageIndex];
        const rotation = ((Number(page?.rotation || 0) % 360) + 360) % 360;
        const path = locations.length === 1
            ? `images/${anchor}.png`
            : `images/${anchor}-p${i + 1}.png`;
        context.figureRequests.push({
            path,
            pageIndex: loc.pageIndex,
            bbox: padBBox(loc.bbox, pad),
            rotation,
            ...(cropRotation ? { cropRotation } : {}),
            alt: label || 'Figure',
            kind: block.type,
            fallback: i === 0 ? (fallback || '') : '',
        });
        lines.push(`![${escapeMarkdown(label || 'Figure')}](${path})`);
    }
    return lines.join('\n\n');
}

function renderMathBlockVectorSVG(block, key, context) {
    if (!context.pageGeometry?.size) return '';
    const rects = Array.isArray(block?.anchor?.pageRects) ? block.anchor.pageRects : [];
    const primary = rects.find(r => Array.isArray(r) && r.length >= 5);
    if (!primary) return '';
    const [pageIndex, x1, y1, x2, y2] = primary;
    const geom = context.pageGeometry.get(pageIndex);
    if (!geom?.vectorPaths?.length) return '';
    const box = [x1 - 4, y1 - 4, x2 + 4, y2 + 4];
    const hasRaster = (geom.imageBoxes || []).some(ib => (
        ib[2] >= box[0] && ib[0] <= box[2] && ib[3] >= box[1] && ib[1] <= box[3]
    ));
    if (hasRaster) return '';
    const paths = geom.vectorPaths.filter(p => (
        p?.bbox && p.bbox[2] >= box[0] && p.bbox[0] <= box[2] && p.bbox[3] >= box[1] && p.bbox[1] <= box[3]
    ));
    const nonThin = paths.filter(p => !p.isThinH && !p.isThinV);
    if (nonThin.length < 3) return '';
    const boxW = x2 - x1;
    const textItems = (geom.textItems || []).filter(item => {
        if (!item?.str?.trim()) return false;
        const ixMid = item.x + (item.width || 0) / 2;
        const iyMid = item.y + (item.height || 8) / 2;
        return ixMid >= box[0] - 4 && ixMid <= box[2] + (boxW > 20 ? 12 : 4)
            && iyMid >= box[1] - 3 && iyMid <= box[3] + 3;
    });
    const svg = renderPathsToSVG(paths, [x1, y1, x2, y2], { textItems });
    if (!svg) return '';
    const svgPath = registerGeneratedSVG(
        context,
        `assets/sdt-math-${key || context.generatedAssets.length + 1}.svg`,
        svg,
        'display-math'
    );
    return `![display-math](${svgPath})`;
}

function renderSingleInlineNodeText(node, context, rawOverride = null) {
    const normalizedRaw = rawOverride !== null
        ? rawOverride
        : normalizeSDTPrivateUseGlyphs(node?.text || '');
    if (!normalizedRaw) return { raw: '', text: '' };
    const inlineGaps = rawOverride === null ? context.inlineGapsByNode?.get(node) : null;
    if (!inlineGaps?.length) {
        return {
            raw: normalizedRaw,
            text: styleInlineSegment(normalizedRaw, node?.style),
        };
    }
    const sortedGaps = [...inlineGaps].sort((a, b) => a.charOffset - b.charOffset);
    let cursor = 0;
    const chunks = [];
    for (const gap of sortedGaps) {
        const offset = Math.max(cursor, Math.min(normalizedRaw.length, gap.charOffset));
        const slice = normalizedRaw.slice(cursor, offset);
        if (slice) chunks.push(styleInlineSegment(slice, node.style));
        const svg = renderPathsToSVG(gap.paths, gap.bbox);
        if (svg) {
            const isLargeDisplay = svg.width > 165 || svg.height > 40;
            const alt = isLargeDisplay ? 'display-math' : 'inline-math';
            const svgPath = registerGeneratedSVG(
                context,
                `assets/sdt-${isLargeDisplay ? 'eq-inline' : 'inline'}-${context.generatedAssets.length + 1}.svg`,
                svg,
                alt
            );
            chunks.push(isLargeDisplay ? `\n\n![display-math](${svgPath})\n\n` : `![inline-math](${svgPath})`);
        }
        cursor = offset;
    }
    const tail = normalizedRaw.slice(cursor);
    if (tail) chunks.push(styleInlineSegment(tail, node.style));
    return {
        raw: normalizedRaw,
        text: chunks.join(''),
    };
}

function hasUnclosedOpenParen(text) {
    let depth = 0;
    for (const ch of String(text || '')) {
        if (ch === '(') depth += 1;
        else if (ch === ')' && depth > 0) depth -= 1;
    }
    return depth > 0;
}

function renderText(nodes, context, { inCaption = false } = {}) {
    const list = Array.isArray(nodes) ? nodes : [];
    const output = [];
    let trimLeadingCloseParenIndex = -1;

    for (let i = 0; i < list.length; i++) {
        const node = list[i];
        let rawSource = normalizeSDTPrivateUseGlyphs(node?.text || '');
        if (i === trimLeadingCloseParenIndex && rawSource.startsWith(')')) {
            rawSource = rawSource.slice(1);
        }
        if (!rawSource) continue;

        if (node.target?.url) {
            const single = renderSingleInlineNodeText(node, context, rawSource);
            if (!single.text) continue;
            if (SAFE_EXTERNAL_URL.test(node.target.url)) {
                output.push(`[${single.text}](${node.target.url})`);
            }
            else {
                context.diagnostics.unsafeLinks++;
                output.push(single.text);
            }
            continue;
        }

        const targetRef = Array.isArray(node.refs) ? node.refs[0] : null;
        if (!targetRef) {
            const single = renderSingleInlineNodeText(node, context, rawSource);
            if (single.text) output.push(single.text);
            continue;
        }

        const targetKey = targetRef.join('.');
        const target = context.nodeByRef.get(targetKey);
        if (!target) {
            const single = renderSingleInlineNodeText(node, context, rawSource);
            context.diagnostics.unresolvedRefs++;
            if (single.text) output.push(single.text);
            continue;
        }

        const first = renderSingleInlineNodeText(node, context, rawSource);
        const textParts = first.text ? [first.text] : [];
        const rawParts = [rawSource];
        while (i + 1 < list.length) {
            const next = list[i + 1];
            const nextRef = !next?.target?.url && Array.isArray(next?.refs) ? next.refs[0] : null;
            if (!nextRef || nextRef.join('.') !== targetKey) break;
            i++;
            const nextRendered = renderSingleInlineNodeText(next, context);
            if (nextRendered.raw) rawParts.push(nextRendered.raw);
            if (nextRendered.text) textParts.push(nextRendered.text);
        }

        const combinedText = textParts.join('');
        const combinedRaw = rawParts.join('');
        if (!combinedText) continue;

        if (target.type === 'note' && context.noteRefs.has(targetKey)) {
            const footnoteID = sdtRefBlockID(targetRef);
            addFootnote(target, targetRef, footnoteID, context);
            output.push(`${combinedText}[^${footnoteID}]`);
            continue;
        }

        if (inCaption && /^(?:sources?|notes?|data\s+sources?)\s*:/iu.test(combinedRaw.trim())) {
            output.push(combinedText);
            continue;
        }

        let finalLinkText = combinedText;
        if (hasUnclosedOpenParen(combinedRaw) && i + 1 < list.length) {
            const next = list[i + 1];
            const nextRef = !next?.target?.url && Array.isArray(next?.refs) ? next.refs[0] : null;
            const nextRaw = normalizeSDTPrivateUseGlyphs(next?.text || '');
            if (!nextRef && !next?.target?.url && nextRaw.startsWith(')')) {
                finalLinkText += ')';
                trimLeadingCloseParenIndex = i + 1;
            }
        }

        output.push(
            sdtBlockLink(targetRef, finalLinkText, context, { escapeLabel: false })
            || finalLinkText
        );
    }

    return output.join('');
}

function styleInlineSegment(rawSegment, style = {}) {
    let text = escapeMarkdown(rawSegment);
    if (!text) return '';
    if (style.monospace) text = inlineCode(text);
    if (style.sub) text = `<sub>${text}</sub>`;
    if (style.sup) text = `<sup>${text}</sup>`;
    if (style.italic) text = `*${text}*`;
    const isSupNumericMark = style.sup && /^\d{1,3}$/u.test(rawSegment.trim());
    if (style.bold && !isSupNumericMark) text = `**${text}**`;
    return text;
}

function addFootnote(note, ref, footnoteID, context) {
    if (!footnoteID || context.renderedFootnotes.has(footnoteID)) return;
    context.renderedFootnotes.add(footnoteID);
    const body = renderText(note.content, context).trim();
    const source = sourceLinkForBlock(note, context);
    context.footnotes.push({
        markdown: `[^${footnoteID}]: ${[body, source].filter(Boolean).join(' ')}`,
        block: note,
    });
}

function assembleSDTSections(sections, structure) {
    let markdown = '';
    const sourceMap = [];
    for (const section of sections) {
        const value = String(section?.markdown || '')
            .replace(/\n{3,}/gu, '\n\n')
            .trim();
        if (!value) continue;
        if (markdown) markdown += '\n\n';
        const markdownFrom = markdown.length;
        markdown += value;
        const markdownTo = markdown.length;
        const locations = sourceLocationsForBlock(
            section.block,
            structure.catalog.pages
        );
        if (locations.length) {
            sourceMap.push({
                type: sourceMapBlockType(section.block?.type),
                markdownFrom,
                markdownTo,
                locations,
            });
        }
    }
    return {
        markdown: markdown ? markdown + '\n' : '',
        sourceMap,
    };
}

function sourceLocationsForBlock(block, pages) {
    const byPage = new Map();
    for (const value of block?.anchor?.pageRects || []) {
        if (!Array.isArray(value) || value.length !== 5
            || !value.every(Number.isFinite)) {
            continue;
        }
        const [pageIndex, x1, y1, x2, y2] = value;
        if (!Number.isSafeInteger(pageIndex) || pageIndex < 0) continue;
        const bbox = pdfRectToNormalizedBBox(
            [x1, y1, x2, y2],
            pages?.[pageIndex]
        );
        if (!bbox) continue;
        const previous = byPage.get(pageIndex);
        byPage.set(pageIndex, previous ? unionBBox(previous, bbox) : bbox);
    }
    return [...byPage]
        .sort((left, right) => left[0] - right[0])
        .map(([pageIndex, bbox]) => ({ pageIndex, bbox }));
}

export function pdfRectToNormalizedBBox(rect, page) {
    const viewRect = page?.viewRect;
    if (!Array.isArray(rect) || rect.length !== 4
        || !rect.every(Number.isFinite)
        || !Array.isArray(viewRect) || viewRect.length !== 4
        || !viewRect.every(Number.isFinite)) {
        return null;
    }
    const left = Math.min(viewRect[0], viewRect[2]);
    const right = Math.max(viewRect[0], viewRect[2]);
    const bottom = Math.min(viewRect[1], viewRect[3]);
    const top = Math.max(viewRect[1], viewRect[3]);
    const width = right - left;
    const height = top - bottom;
    const rotation = ((Number(page?.rotation || 0) % 360) + 360) % 360;
    if (!(width > 0) || !(height > 0)
        || ![0, 90, 180, 270].includes(rotation)) {
        return null;
    }
    const points = [
        [rect[0], rect[1]],
        [rect[0], rect[3]],
        [rect[2], rect[1]],
        [rect[2], rect[3]],
    ].map(([x, y]) => rotateNormalizedPoint(
        (x - left) / width,
        (y - bottom) / height,
        rotation
    ));
    const xs = points.map(point => point[0]);
    const ys = points.map(point => point[1]);
    const bbox = [
        normalizedCoordinate(Math.min(...xs)),
        normalizedCoordinate(Math.min(...ys)),
        normalizedCoordinate(Math.max(...xs)),
        normalizedCoordinate(Math.max(...ys)),
    ];
    return bbox[0] < bbox[2] && bbox[1] < bbox[3] ? bbox : null;
}

function rotateNormalizedPoint(x, y, rotation) {
    if (rotation === 90) return [y, x];
    if (rotation === 180) return [1 - x, y];
    if (rotation === 270) return [1 - y, 1 - x];
    return [x, 1 - y];
}

function normalizedCoordinate(value) {
    return Math.max(0, Math.min(1000, Math.round(value * 1000)));
}

function unionBBox(left, right) {
    return [
        Math.min(left[0], right[0]),
        Math.min(left[1], right[1]),
        Math.max(left[2], right[2]),
        Math.max(left[3], right[3]),
    ];
}

function sourceMapBlockType(type) {
    if (type === 'image') return 'image';
    if (type === 'table') return 'table';
    if (type === 'math') return 'equation';
    return 'text';
}

function renderList(block, ref, context, depth) {
    const ordered = block.ordered === true;
    const start = Number.isSafeInteger(block.startIndex) && block.startIndex > 0
        ? block.startIndex
        : 1;
    return block.content.map((item, index) => {
        const marker = ordered ? `${start + index}.` : '-';
        const itemRef = [...ref, index];
        const itemAnchor = sdtRefBlockID(itemRef);
        const body = isBlockArray(item.content)
            ? item.content.map((child, childIndex) => renderBlock(
                child,
                [...itemRef, childIndex],
                context,
                depth + 1
            )).filter(Boolean).join('\n\n')
            : renderText(item.content, context);
        if (context?.target === 'reader'
            && (!body.trim() || PUBLISHER_WATERMARK_PARAGRAPH.test(plainText(item.content) || body))) {
            return '';
        }
        const lines = body.split('\n');
        const anchorSuffix = (context?.target === 'reader' && itemAnchor
            && context.referencedAnchors?.has(itemAnchor))
            ? ` <!-- sdt: ${itemAnchor} -->`
            : '';
        return `${'  '.repeat(depth)}${marker} ${lines[0]}${anchorSuffix}${lines.slice(1)
            .map(line => `\n${'  '.repeat(depth + 1)}${line}`).join('')}`;
    }).filter(Boolean).join('\n');
}

function renderTable(block, ref, context) {
    if (!isTableRows(block.content)) return plainText(block.content).trim();
    if (context?.target === 'reader') {
        return renderHTMLTable(block.content, context);
    }
    const maxCols = Math.max(...block.content.map(row => row.content.length));
    if (!Number.isFinite(maxCols) || maxCols <= 0) return '';
    const normalizedRows = block.content.map(row => {
        const cells = row.content.map(cell => (
            cell.content.map(child => blockPlainText(child)).join(' ')
                .replace(/\|/gu, '\\|')
                .replace(/\s+/gu, ' ')
                .trim()
        ));
        while (cells.length < maxCols) cells.push('');
        return cells;
    });
    if (!normalizedRows.length) return '';
    const header = normalizedRows[0];
    const separator = Array.from({ length: maxCols }, () => '---');
    return [
        `| ${header.join(' | ')} |`,
        `| ${separator.join(' | ')} |`,
        ...normalizedRows.slice(1).map(row => `| ${row.join(' | ')} |`),
    ].join('\n');
}

function escapeHTML(value) {
    return String(value ?? '')
        .replace(/&/gu, '&amp;')
        .replace(/</gu, '&lt;')
        .replace(/>/gu, '&gt;')
        .replace(/"/gu, '&quot;');
}

function renderInlineNodesHTML(nodes, context) {
    return (Array.isArray(nodes) ? nodes : []).map(node => {
        let html = escapeHTML(node?.text || '');
        if (!html) return '';
        const style = node.style || {};
        if (style.monospace) html = `<code>${html}</code>`;
        if (style.sub) html = `<sub>${html}</sub>`;
        if (style.sup) html = `<sup>${html}</sup>`;
        if (style.italic) html = `<em>${html}</em>`;
        if (style.bold) html = `<strong>${html}</strong>`;
        if (node.target?.url && SAFE_EXTERNAL_URL.test(node.target.url)) {
            return `<a href="${escapeHTML(node.target.url)}">${html}</a>`;
        }
        const targetRef = Array.isArray(node.refs) ? node.refs[0] : null;
        if (targetRef) {
            const targetID = sdtRefBlockID(targetRef);
            if (targetID) return `<a href="#${escapeHTML(targetID)}">${html}</a>`;
        }
        return html;
    }).join('');
}

function renderCellBlocksHTML(blocks, context) {
    return (Array.isArray(blocks) ? blocks : []).map(child => {
        if (!child) return '';
        if (typeof child.text === 'string') return renderInlineNodesHTML([child], context);
        if (Array.isArray(child.content)) {
            if (child.content.every(item => typeof item?.text === 'string')) {
                return renderInlineNodesHTML(child.content, context);
            }
            return renderCellBlocksHTML(child.content, context);
        }
        return '';
    }).filter(Boolean).join('<br>');
}

function renderHTMLTable(rows, context) {
    if (!rows.length) return '';
    const hasExplicitHeader = rows.some(row => row.content.some(cell => cell?.header));
    const headRows = [];
    const bodyRows = [];
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
        const row = rows[rowIndex];
        const isHeaderRow = hasExplicitHeader
            ? row.content.length > 0 && row.content.every(cell => cell?.header)
            : rowIndex === 0 && rows.length > 1;
        const cellsHTML = row.content.map(cell => {
            const tag = (cell?.header || isHeaderRow) ? 'th' : 'td';
            const attrs = [];
            const colspan = Number(cell?.colspan || cell?.colSpan || 1);
            const rowspan = Number(cell?.rowspan || cell?.rowSpan || 1);
            if (Number.isSafeInteger(colspan) && colspan > 1) attrs.push(`colspan="${colspan}"`);
            if (Number.isSafeInteger(rowspan) && rowspan > 1) attrs.push(`rowspan="${rowspan}"`);
            const inner = renderCellBlocksHTML(cell?.content, context);
            const attrStr = attrs.length ? ' ' + attrs.join(' ') : '';
            return `<${tag}${attrStr}>${inner}</${tag}>`;
        }).join('');
        const tr = `<tr>${cellsHTML}</tr>`;
        if (isHeaderRow && bodyRows.length === 0) headRows.push(tr);
        else bodyRows.push(tr);
    }
    const parts = [];
    if (headRows.length) parts.push(`<thead>${headRows.join('')}</thead>`);
    if (bodyRows.length) parts.push(`<tbody>${bodyRows.join('')}</tbody>`);
    return `<table>${parts.join('')}</table>`;
}

function sourceLinkForBlock(block, context) {
    const pageIndex = firstPageIndex(block?.anchor);
    if (pageIndex === null) {
        context.diagnostics.missingPages++;
        return '';
    }
    try {
        const page = pageIndex + 1;
        const href = createZoteroOpenPDFURI({ ...context.source, page });
        const label = context.structure.catalog.pages[pageIndex]?.label || page;
        return `[Zotero p.${escapeMarkdown(String(label))}](${href})`;
    }
    catch {
        context.diagnostics.missingPages++;
        return '';
    }
}

function firstPageIndex(anchor) {
    const indexes = (Array.isArray(anchor?.pageRects) ? anchor.pageRects : [])
        .map(rect => Array.isArray(rect) ? rect[0] : null)
        .filter(value => Number.isSafeInteger(value) && value >= 0);
    return indexes.length ? Math.min(...indexes) : null;
}

function plainText(nodes) {
    return (Array.isArray(nodes) ? nodes : [])
        .map(node => typeof node?.text === 'string' ? node.text : '')
        .join('');
}

function blockPlainText(block) {
    if (!block || !Array.isArray(block.content)) return '';
    if (block.content.every(node => typeof node?.text === 'string')) {
        return plainText(block.content);
    }
    return block.content.map(blockPlainText).join(' ');
}

function isBlockArray(value) {
    return Array.isArray(value)
        && value.length > 0
        && typeof value[0]?.type === 'string'
        && value[0].type !== 'text';
}

function isTableRows(value) {
    return Array.isArray(value) && value.length > 0
        && value.every(row => row?.type === 'tablerow'
            && Array.isArray(row.content));
}

function escapeMarkdown(value) {
    return String(value ?? '').replace(/([\\`*_[\]<>])/gu, '\\$1');
}

function inlineCode(value) {
    const fence = value.includes('`') ? '``' : '`';
    return `${fence}${value}${fence}`;
}

function fencedCode(value) {
    const fence = value.includes('```') ? '````' : '```';
    return `${fence}\n${value}\n${fence}`;
}

function renderDOMNode(node, context, depth) {
    if (node.nodeType === 3) return escapeMarkdown(node.textContent || '');
    if (node.nodeType !== 1) return '';
    const tag = String(node.tagName || '').toLowerCase();
    const cls = String(node.className || '');
    if (['script', 'style', 'noscript'].includes(tag)) return '';
    updateDOMPage(node, context);
    const children = () => [...node.childNodes]
        .map(child => renderDOMNode(child, context, depth))
        .join('');
    let value = '';
    if (/^h[1-6]$/u.test(tag)) {
        value = `${'#'.repeat(Number(tag.slice(1)))} ${children().trim()}`;
    }
    else if (tag === 'p' || tag === 'section' || tag === 'article') {
        value = children().trim();
    }
    else if (tag === 'strong' || tag === 'b') value = `**${children()}**`;
    else if (tag === 'em' || tag === 'i') value = `*${children()}*`;
    else if (tag === 'code') value = inlineCode(children());
    else if (tag === 'pre') value = fencedCode(node.textContent || '');
    else if (tag === 'sub') value = `<sub>${children()}</sub>`;
    else if (tag === 'sup') value = `<sup>${children()}</sup>`;
    else if (tag === 'blockquote') {
        const raw = children().trim();
        const isAxisGarbage = /^[\d\s.,:;–—-]+$/.test(raw) && raw.length > 15;
        if (isAxisGarbage) value = '';
        else value = raw.split('\n').map(line => `> ${line}`).join('\n');
    }
    else if (tag === 'ul' || tag === 'ol') {
        value = [...node.children].map((child, index) => {
            const marker = tag === 'ol' ? `${index + 1}.` : '-';
            return `${'  '.repeat(depth)}${marker} ${renderDOMNode(
                child,
                context,
                depth + 1
            ).trim()}`;
        }).join('\n');
    }
    else if (tag === 'li') value = children().trim();
    else if (tag === 'a') {
        const label = children().trim() || escapeMarkdown(node.textContent || '');
        const href = String(node.getAttribute?.('href') || '');
        if (/^#sdt-[0-9]+(?:\.[0-9]+)*$/u.test(href)) {
            const ref = href.slice(5).split('.').map(Number);
            value = sdtBlockLink(ref, label, context, { escapeLabel: false }) || label;
        }
        else if (SAFE_EXTERNAL_URL.test(href)) value = `[${label}](${href})`;
        else {
            if (href) context.diagnostics.unsafeLinks++;
            value = label;
        }
    }
    else if (tag === 'table') value = renderDOMTable(node, context);
    else if (tag === 'figure' || cls.includes('sdt-source-crop') || cls.includes('sdt-figure')) {
        const img = node.querySelector?.('img') || (tag === 'img' ? node : null);
        let assetPath = node.getAttribute?.('data-asset-path')
            || img?.getAttribute?.('data-asset-path')
            || img?.getAttribute?.('src')
            || '';
        let alt = node.getAttribute?.('aria-label')
            || img?.getAttribute?.('alt')
            || node.querySelector?.('figcaption')?.textContent?.trim()
            || '';
        const rawText = (node.textContent || '').trim();
        const isAxisGarbage = /^[\d\s.,:;–—-]+$/.test(rawText) && rawText.length > 15;
        if (!assetPath && context.assets && context.assetCursor < context.assets.length) {
            const asset = context.assets[context.assetCursor++];
            assetPath = asset.path;
            if (!alt) alt = asset.alt;
        }
        if (!alt) alt = isAxisGarbage ? 'Figure' : (rawText || 'Figure');
        if (assetPath) {
            value = context.target === 'reader'
                ? `![${escapeMarkdown(alt)}](${assetPath})`
                : `![${escapeMarkdown(alt)}](${assetPath})\n\n*${escapeMarkdown(alt)}*`;
        }
        else {
            const cleanAlt = alt.replace(/\s+/gu, ' ').trim() || 'Figure';
            value = `> 🖼️ **${escapeMarkdown(cleanAlt)}**`;
        }
    }
    else value = children();
    const ref = domRefPath(node);
    if (!ref || !isDOMBlock(tag)) return value;
    const blockID = sdtRefBlockID(ref);
    if (context.target === 'reader') {
        const pageMarker = emitDOMReaderPageMarker(context);
        const isHeading = /^h[1-6]$/i.test(tag);
        const anchorTag = (blockID && isHeading) ? `<!-- sdt: ${blockID} -->\n` : '';
        const body = anchorTag ? `${anchorTag}${value}` : value;
        return pageMarker ? `${pageMarker}\n\n${body}` : body;
    }
    const sourceLink = domSourceLink(context);
    return `${value}\n\n${[`^${blockID}`, sourceLink].filter(Boolean).join(' · ')}`;
}

function renderDOMCellHTML(cell) {
    const walk = node => {
        if (!node) return '';
        if (node.nodeType === 3) return escapeHTML(node.textContent || '');
        if (node.nodeType !== 1) return '';
        const tag = String(node.tagName || '').toLowerCase();
        if (tag === 'br') return '<br>';
        const inner = [...(node.childNodes || [])].map(walk).join('');
        if (tag === 'strong' || tag === 'b') return `<strong>${inner}</strong>`;
        if (tag === 'em' || tag === 'i') return `<em>${inner}</em>`;
        if (tag === 'code') return `<code>${inner}</code>`;
        if (tag === 'sub') return `<sub>${inner}</sub>`;
        if (tag === 'sup') return `<sup>${inner}</sup>`;
        if (tag === 'p' || tag === 'div') return inner ? `${inner}<br>` : '';
        if (tag === 'a') {
            const href = String(node.getAttribute?.('href') || '');
            if (SAFE_EXTERNAL_URL.test(href) || /^#sdt-[0-9]+(?:\.[0-9]+)*$/u.test(href)) {
                return `<a href="${escapeHTML(href)}">${inner}</a>`;
            }
            return inner;
        }
        return inner;
    };
    return [...(cell?.childNodes || [])].map(walk).join('').replace(/(?:<br>)+$/u, '').trim();
}

function renderDOMTable(table, context) {
    const rowElements = [...table.querySelectorAll?.('tr') || []];
    if (context?.target === 'reader') {
        const headRows = [];
        const bodyRows = [];
        rowElements.forEach((tr, rowIndex) => {
            const cellEls = [...tr.querySelectorAll?.(':scope > th, :scope > td') || []];
            if (!cellEls.length) return;
            const inThead = tr.parentNode?.tagName?.toLowerCase() === 'thead';
            const allTh = cellEls.every(c => c.tagName?.toLowerCase() === 'th');
            const isHeaderRow = inThead || allTh || (rowIndex === 0 && rowElements.length > 1 && cellEls.some(c => c.tagName?.toLowerCase() === 'th'));
            const cellsHTML = cellEls.map(cell => {
                const tag = cell.tagName?.toLowerCase() === 'th' ? 'th' : 'td';
                const attrs = [];
                const colspan = Number(cell.getAttribute?.('colspan') || 1);
                const rowspan = Number(cell.getAttribute?.('rowspan') || 1);
                if (Number.isSafeInteger(colspan) && colspan > 1) attrs.push(`colspan="${colspan}"`);
                if (Number.isSafeInteger(rowspan) && rowspan > 1) attrs.push(`rowspan="${rowspan}"`);
                const attrStr = attrs.length ? ' ' + attrs.join(' ') : '';
                return `<${tag}${attrStr}>${renderDOMCellHTML(cell)}</${tag}>`;
            }).join('');
            const rowHTML = `<tr>${cellsHTML}</tr>`;
            if (isHeaderRow && bodyRows.length === 0) headRows.push(rowHTML);
            else bodyRows.push(rowHTML);
        });
        if (!headRows.length && !bodyRows.length) return '';
        const parts = [];
        if (headRows.length) parts.push(`<thead>${headRows.join('')}</thead>`);
        if (bodyRows.length) parts.push(`<tbody>${bodyRows.join('')}</tbody>`);
        return `<table>${parts.join('')}</table>`;
    }
    const rows = rowElements.map(row => (
        [...row.querySelectorAll?.(':scope > th, :scope > td') || []]
            .map(cell => String(cell.textContent || '')
                .replace(/\|/gu, '\\|')
                .replace(/\s+/gu, ' ')
                .trim())
    )).filter(row => row.length);
    if (!rows.length) return '';
    const maxCols = Math.max(...rows.map(row => row.length));
    if (!Number.isFinite(maxCols) || maxCols <= 0) return '';
    const normalizedRows = rows.map(row => {
        const cells = [...row];
        while (cells.length < maxCols) cells.push('');
        return cells;
    });
    const header = normalizedRows[0];
    const separator = Array.from({ length: maxCols }, () => '---');
    return [
        `| ${header.join(' | ')} |`,
        `| ${separator.join(' | ')} |`,
        ...normalizedRows.slice(1).map(row => `| ${row.join(' | ')} |`),
    ].join('\n');
}

function updateDOMPage(element, context) {
    const pageNumber = Number(element.getAttribute?.('data-page-number')
        || element.getAttribute?.('data-page'));
    const pageIndex = Number(element.getAttribute?.('data-page-index'));
    if (Number.isSafeInteger(pageNumber) && pageNumber > 0) {
        context.currentPage = pageNumber;
    }
    else if (Number.isSafeInteger(pageIndex) && pageIndex >= 0) {
        context.currentPage = pageIndex + 1;
    }
}

function domSourceLink(context) {
    try {
        const href = createZoteroOpenPDFURI({
            ...context.source,
            page: context.currentPage,
        });
        return `[Zotero p.${context.currentPage}](${href})`;
    }
    catch {
        context.diagnostics.missingPages++;
        return '';
    }
}

function domRefPath(element) {
    const value = element.getAttribute?.('data-ref-path')
        || String(element.id || '').replace(/^sdt-/u, '');
    if (!/^\d+(?:\.\d+)*$/u.test(value || '')) return null;
    return value.split('.').map(Number);
}

function isDOMBlock(tag) {
    return /^(?:h[1-6]|p|blockquote|ul|ol|table|figure|aside|pre)$/u.test(tag);
}
