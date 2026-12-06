import { convertSDTToMarkdown, convertSDTDOMToMarkdown } from '../markdown/sdt-markdown.js';
import { createZoteroSDTSource } from '../platform/zotero-sdt-source.js';
import { decodeSDTTextMapRuns } from '../pdf/pdfjs-vector-ink-detector.js';

export const ZOTERO_SDT_PARSER_PROFILE_ID = 'zotero-sdt-reader-v3-visual-gap-rotated-tables-v1';
const GEOMETRY_TRIGGER_TEXT = /(?:^(?:\(\d{1,3}[a-z]{0,2}\)\s*[.,:;]?|[.,:;]|where\s*[\u25A0\uF080\uF0A7]?|[\u25A0\uF080\uF0A7])$|:\s*$|\(\d{1,3}[a-z]{0,2}\)\s*$|\b(?:defined by|denoted|where|by|equals)\s*[.,:;]?\s*$)/iu;

export class ZoteroDocumentExtractor {
    constructor(zotero) {
        if (!zotero) {
            throw new TypeError('A Zotero runtime is required');
        }
        this.zotero = zotero;
    }

    async extract(itemID, { onProgress } = {}) {
        const item = await this.zotero.Items.getAsync(itemID);
        if (!item?.isPDFAttachment?.()) {
            throw new Error('Only PDF attachments can be converted');
        }

        const title = item.parentItem?.getDisplayTitle?.()
            || item.getDisplayTitle?.()
            || 'Untitled PDF';

        if (this.zotero.SDT?.getReader) {
            const reader = await this.zotero.SDT.getReader(itemID, {
                isPriority: true,
                onProgress,
            });
            if (reader) {
                return {
                    kind: 'structured',
                    title,
                    document: await reader.materialize(),
                    extractedPages: null,
                    totalPages: null,
                    warnings: [],
                };
            }
        }

        if (!this.zotero.PDFWorker?.getFullText) {
            throw new Error('PDF text extraction is unavailable in this Zotero version');
        }

        const result = await this.zotero.PDFWorker.getFullText(itemID, null, true);
        if (!result?.text?.trim()) {
            throw new Error('The PDF contains no extractable text; OCR may be required');
        }

        return {
            kind: 'plain',
            title,
            text: result.text,
            extractedPages: result.extractedPages ?? null,
            totalPages: result.totalPages ?? null,
            warnings: ['Structured PDF extraction was unavailable; showing plain text.'],
        };
    }
}

export class ZoteroSDTExtractor {
    constructor(zotero, {
        convert = convertSDTToMarkdown,
        target = 'reader',
        renderFigures = null,
        extractPageGeometry = null,
        localOcrClient = null,
    } = {}) {
        if (!zotero) throw new TypeError('A Zotero runtime is required');
        this.zotero = zotero;
        this.convert = convert;
        this.target = target;
        this.renderFigures = renderFigures;
        this.extractPageGeometry = extractPageGeometry;
        this.localOcrClient = localOcrClient;
    }

    async extract(itemID, { signal, onProgress } = {}) {
        throwIfAborted(signal);
        const item = await this.zotero.Items.getAsync(itemID);
        if (!item?.isPDFAttachment?.()) {
            throw sdtError('SDT_READER_UNAVAILABLE', 'A Zotero PDF attachment is required');
        }
        let reader = null;
        if (typeof this.zotero.SDT?.getReader === 'function') {
            reader = await this.zotero.SDT.getReader(itemID, {
                isPriority: true,
                onProgress,
            });
            if (!reader) {
                throw sdtError('SDT_CONTENT_UNAVAILABLE', 'Zotero Reading Mode content is unavailable');
            }
        }
        else {
            reader = this.zotero.Reader?._readers?.find(r => r?.itemID === itemID);
            if (!reader && typeof this.zotero.Reader?.open === 'function') {
                try {
                    reader = await this.zotero.Reader.open(itemID);
                }
                catch {}
            }
            if (!reader || !reader._internalReader) {
                throw sdtError('SDT_READER_UNAVAILABLE', 'Zotero Reading Mode is unavailable');
            }
        }
        throwIfAborted(signal);

        let structure = null;
        let dom = null;
        let assets = [];

        if (typeof reader.materialize === 'function') {
            structure = await reader.materialize();
        }
        else if (reader._internalReader) {
            const sdtSource = createZoteroSDTSource({
                zoteroVersion: this.zotero.version || '10.0',
            });
            const loaded = await sdtSource.load(reader, { signal });
            structure = loaded.structure;
            dom = loaded.dom;
            assets = loaded.assets || [];
        }
        else {
            throw sdtError('SDT_CONTENT_UNAVAILABLE', 'Zotero Reading Mode content is unavailable');
        }
        throwIfAborted(signal);

        const source = zoteroSource(this.zotero, item);
        let pageGeometry = null;
        if (structure && typeof this.extractPageGeometry === 'function') {
            const neededPages = collectPagesNeedingGeometry(structure);
            if (neededPages.length) {
                try {
                    const loadedGeometry = await this.extractPageGeometry(item, neededPages, { signal });
                    if (loadedGeometry instanceof Map && loadedGeometry.size) {
                        pageGeometry = loadedGeometry;
                    }
                }
                catch (error) {
                    if (error?.name === 'AbortError' || signal?.aborted) throw error;
                }
            }
        }
        throwIfAborted(signal);
        let document;
        try {
            document = structure
                ? this.convert({
                    structure,
                    source,
                    assets,
                    target: this.target || 'reader',
                    pageGeometry,
                })
                : convertSDTDOMToMarkdown({ dom, source, assets, target: this.target || 'reader' });
        }
        catch (error) {
            throw sdtError(
                'SDT_MODEL_UNSUPPORTED',
                'The Zotero Reading Mode document is unsupported',
                error
            );
        }
        if (!document?.markdown?.trim()) {
            throw sdtError('SDT_CONTENT_UNAVAILABLE', 'Zotero Reading Mode content is empty');
        }
        let markdown = document.markdown;
        const resolvedAssets = Array.isArray(document.assets) && document.assets.length
            ? [...document.assets]
            : [...assets];
        if (Array.isArray(document.generatedAssets) && document.generatedAssets.length) {
            for (const asset of document.generatedAssets) {
                if (asset?.path && asset?.data) resolvedAssets.push(asset);
            }
        }
        const requests = Array.isArray(document.figureRequests) ? document.figureRequests : [];
        if (requests.length) {
            let produced = [];
            if (typeof this.renderFigures === 'function') {
                try {
                    produced = (await this.renderFigures(item, requests, { signal })) || [];
                }
                catch (error) {
                    if (error?.name === 'AbortError' || signal?.aborted) throw error;
                    produced = [];
                }
            }
            const producedPaths = new Set();
            const producedByPath = new Map();
            for (const asset of produced) {
                if (asset?.path && asset?.data) {
                    resolvedAssets.push(asset);
                    producedByPath.set(asset.path, asset);
                    producedPaths.add(asset.path);
                }
            }
            if (this.localOcrClient && producedByPath.size
                && await this.localOcrClient.checkHealth?.({ signal })) {
                const upgradedPaths = new Set();
                for (const req of requests) {
                    throwIfAborted(signal);
                    const asset = producedByPath.get(req?.path);
                    if (!asset?.data?.byteLength
                        || !/^image\/png$/iu.test(asset.mimeType || '')) {
                        continue;
                    }
                    const label = String(req.label || req.alt || '');
                    let replacement = '';
                    if (/^equation$/iu.test(label)
                        && typeof this.localOcrClient.recognizeEquationPNG === 'function') {
                        const latex = await this.localOcrClient.recognizeEquationPNG(
                            asset.data,
                            { signal }
                        );
                        if (latex) replacement = `$$\n${latex}\n$$`;
                    }
                    else if (/^table$/iu.test(label)
                        && typeof this.localOcrClient.recognizeTablePNG === 'function') {
                        const tableHTML = await this.localOcrClient.recognizeTablePNG(
                            asset.data,
                            { signal }
                        );
                        if (tableHTML) replacement = tableHTML;
                    }
                    if (!replacement) continue;
                    const escapedPath = req.path.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
                    const imgPattern = new RegExp(`!\\[[^\\]]*\\]\\(${escapedPath}\\)`, 'gu');
                    const nextMarkdown = markdown.replace(imgPattern, () => `\n\n${replacement}\n\n`);
                    if (nextMarkdown !== markdown) {
                        markdown = nextMarkdown;
                        upgradedPaths.add(req.path);
                    }
                }
                if (upgradedPaths.size) {
                    for (let i = resolvedAssets.length - 1; i >= 0; i--) {
                        if (upgradedPaths.has(resolvedAssets[i]?.path)) {
                            resolvedAssets.splice(i, 1);
                        }
                    }
                }
            }
            for (const req of requests) {
                if (req?.path && !producedPaths.has(req.path)) {
                    const escapedPath = req.path.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
                    const imgPattern = new RegExp(`!\\[[^\\]]*\\]\\(${escapedPath}\\)`, 'gu');
                    markdown = markdown.replace(imgPattern, () => req.fallback || '');
                }
            }
        }
        const totalPages = Array.isArray(structure?.catalog?.pages)
            ? structure.catalog.pages.length
            : null;
        return {
            kind: 'markdown',
            title: source.title,
            markdown,
            sourceMap: Array.isArray(document.sourceMap)
                ? document.sourceMap
                : [],
            assets: resolvedAssets,
            assetBasePath: '',
            extractedPages: totalPages,
            totalPages,
            warnings: [],
            provider: 'zotero-sdt',
            documentStructure: 'zotero-sdt',
            parserProfile: ZOTERO_SDT_PARSER_PROFILE_ID,
        };
    }
}

function zoteroSource(zotero, item) {
    const parent = item.parentItem || item;
    const library = zotero.Libraries?.get?.(parent.libraryID);
    return {
        libraryType: library?.libraryType === 'group' ? 'group' : 'user',
        groupID: library?.groupID,
        attachmentKey: item.key,
        title: parent.getDisplayTitle?.()
            || item.getDisplayTitle?.()
            || 'Untitled PDF',
    };
}

function throwIfAborted(signal) {
    if (!signal?.aborted) return;
    const error = new Error('SDT reader preparation aborted');
    error.name = 'AbortError';
    throw error;
}

function sdtError(code, message, cause = null) {
    const error = Object.assign(new Error(message), { code });
    if (cause) error.cause = cause;
    return error;
}

export function collectPagesNeedingGeometry(structure) {
    const pages = new Set();
    const totalPages = Array.isArray(structure?.catalog?.pages)
        ? structure.catalog.pages.length
        : 0;
    // Fast full-page visual scan for standard academic articles/working papers (<= 60 pages)
    // so SDT-dropped figures, vector plots, rotated tables, and equations never slip through.
    if (totalPages > 0 && totalPages <= 60) {
        for (let p = 0; p < totalPages; p++) pages.add(p);
        return [...pages];
    }
    const recordBlockPages = block => {
        for (const pr of block?.anchor?.pageRects || []) {
            if (Array.isArray(pr) && Number.isSafeInteger(pr[0]) && pr[0] >= 0) {
                pages.add(pr[0]);
            }
        }
    };
    const visualPages = new Set();
    const scanBlocks = blocks => {
        for (const block of blocks || []) {
            if (!block || typeof block !== 'object') continue;
            if (block.type === 'image' || block.type === 'figure') {
                for (const pr of block?.anchor?.pageRects || []) {
                    if (Array.isArray(pr) && Number.isSafeInteger(pr[0])) visualPages.add(pr[0]);
                }
            }
            if (block.type === 'table') {
                const isStructuredRows = Array.isArray(block.content)
                    && block.content.length > 0
                    && block.content.every(row => row?.type === 'tablerow');
                if (!isStructuredRows) recordBlockPages(block);
            }
            else if (block.type === 'math' || block.type === 'caption') {
                recordBlockPages(block);
            }
            else if (Array.isArray(block.content)) {
                const rawText = block.content.map(n => n?.text || '').join('');
                if (GEOMETRY_TRIGGER_TEXT.test(rawText.trim())
                    || /^(?:Figure|Fig\.?|Table|Chart|Diagram|Graph|Exhibit)\s*[A-Z]?\d+/iu.test(rawText.trim())) {
                    recordBlockPages(block);
                }
                else {
                    for (const node of block.content) {
                        if (node?.anchor?.textMap) {
                            const boxes = decodeSDTTextMapRuns(node.anchor.textMap);
                            if (boxes.length > 1) {
                                const minX = Math.min(...boxes.map(b => b.rect[0]));
                                const maxX = Math.max(...boxes.map(b => b.rect[2]));
                                for (let idx = 0; idx < boxes.length - 1; idx++) {
                                    const left = boxes[idx];
                                    const right = boxes[idx + 1];
                                    if (left.pageIndex !== right.pageIndex || left.vertical || right.vertical) continue;
                                    const lineH = Math.max(7, left.rect[3] - left.rect[1], right.rect[3] - right.rect[1]);
                                    const dy = left.rect[1] - right.rect[1];
                                    const dx = right.rect[0] - left.rect[2];
                                    const sameLineGap = Math.abs(dy) <= lineH * 0.65 && dx >= Math.max(10.5, lineH * 1.15);
                                    const wrappedLineGap = dy > lineH * 0.65 && dy < lineH * 2.8 && (
                                        (right.rect[0] - minX) >= 14 || (maxX - left.rect[2]) >= 24
                                    );
                                    if (sameLineGap || wrappedLineGap) {
                                        pages.add(left.pageIndex);
                                        break;
                                    }
                                }
                            }
                        }
                        else if (Array.isArray(node?.content)) {
                            scanBlocks([node]);
                        }
                    }
                }
            }
        }
    };
    scanBlocks(structure?.content);
    return [...pages].sort((a, b) => a - b);
}
