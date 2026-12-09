import { extractCitationContexts } from '../citations/citation-context-extractor.js';
import { canonicalPaperID } from '../cache/citation-sqlite-db.js';

const MAX_SKELETON_HEADINGS = 40;
const MAX_PASSAGES = 8;
const MAX_PASSAGE_CHARS = 700;

/**
 * Extracts a compact, token-efficient structural skeleton + keyword-ranked SDT passages
 * with `^sdt-*` anchors from a Markdown document.
 */
export function buildCompactPaperContext(markdown, { query = '', title = '', maxPassages = MAX_PASSAGES } = {}) {
    const raw = typeof markdown === 'string' ? markdown : '';
    if (!raw.trim()) return { title, headings: [], equations: [], passages: [] };

    const lines = raw.replace(/\r\n?/gu, '\n').split('\n');
    const headings = [];
    const equations = [];
    const blocks = [];
    let current = [];
    let currentAnchor = '';
    let currentHeading = '';
    let inFence = false;

    const flushBlock = () => {
        if (!current.length) return;
        const text = current.join(' ').replace(/\s+/gu, ' ').trim();
        if (text.length >= 25) {
            blocks.push({
                heading: currentHeading,
                anchor: currentAnchor,
                text: text.slice(0, MAX_PASSAGE_CHARS),
            });
        }
        current = [];
        currentAnchor = '';
    };

    for (const line of lines) {
        const trimmed = line.trim();
        if (/^(?:```|~~~)/u.test(trimmed)) {
            inFence = !inFence;
            continue;
        }
        if (inFence) continue;
        const sdtComment = /^<!--\s*sdt:\s*(sdt-[A-Za-z0-9_.-]+)\s*-->$/u.exec(trimmed);
        if (sdtComment) {
            currentAnchor = sdtComment[1].replace(/\./gu, '-');
            continue;
        }
        if (/^<!--/.test(trimmed)) continue;
        const headingMatch = /^(#{1,6})\s+(.+?)\s*$/u.exec(trimmed);
        if (headingMatch) {
            flushBlock();
            const headingText = headingMatch[2].replace(/\s+\^[A-Za-z0-9_-]+$/u, '').trim();
            currentHeading = headingText;
            if (headings.length < MAX_SKELETON_HEADINGS) {
                headings.push(`${headingMatch[1]} ${headingText}`);
            }
            continue;
        }
        if (/^\$\$[\s\S]*\$\$/u.test(trimmed) && equations.length < 15) {
            equations.push(trimmed.slice(0, 220));
        }
        if (!trimmed) {
            flushBlock();
            continue;
        }
        const trailingId = /\^([A-Za-z0-9_-]+)$/u.exec(trimmed);
        if (trailingId && !currentAnchor) currentAnchor = trailingId[1];
        current.push(trimmed.replace(/\s+\^[A-Za-z0-9_-]+$/u, ''));
    }
    flushBlock();

    const terms = String(query || '')
        .toLowerCase()
        .split(/[^a-z0-9à-öø-ÿ]+/iu)
        .filter(w => w.length >= 3);

    const scored = blocks.map((b, idx) => {
        const hay = `${b.heading} ${b.text}`.toLowerCase();
        let score = idx < 3 ? 2 : 0; // intro bias
        for (const t of terms) {
            if (hay.includes(t)) score += 3;
        }
        return { ...b, score, idx };
    });
    scored.sort((a, b) => b.score - a.score || a.idx - b.idx);

    return {
        title,
        headings,
        equations,
        passages: scored.slice(0, maxPassages).map(({ heading, anchor, text }) => ({
            heading,
            anchor: anchor ? `^${anchor}` : '',
            text,
        })),
    };
}

export function createDinhtreeResearchTools({
    zotero = null,
    citationDatabase = null,
    readSDTForItem = null,
    obsidianExporter = null,
    getVaultPath = () => '',
    saveZoteroNote = null,
    analyzeWithLLM = null,
} = {}) {
    const getPaperContext = async ({ itemID, query = '' } = {}) => {
        if (!itemID || typeof readSDTForItem !== 'function') {
            return { ok: false, error: 'Paper SDT reader unavailable' };
        }
        const doc = await readSDTForItem(itemID);
        if (!doc?.markdown) {
            return { ok: false, error: 'No cached SDT Markdown found for this item.' };
        }
        return {
            ok: true,
            itemID,
            ...buildCompactPaperContext(doc.markdown, {
                query,
                title: doc.title || '',
            }),
        };
    };

    const getCitationNetwork = async ({ nodes = [], edges = [], seeds = [] } = {}) => {
        const seedIDs = new Set((Array.isArray(seeds) ? seeds : []).map(s => s?.id).filter(Boolean));
        const inLib = (Array.isArray(nodes) ? nodes : []).filter(n => !n.external && n.local !== false);
        const bridges = (Array.isArray(nodes) ? nodes : []).filter(n => n.overlapKind === 'bridge');
        const sharedRefs = (Array.isArray(nodes) ? nodes : []).filter(n => n.overlapKind === 'shared-reference');
        const dbStats = citationDatabase?.getStats ? await citationDatabase.getStats().catch(() => null) : null;
        return {
            ok: true,
            seedCount: seedIDs.size,
            totalNodes: Array.isArray(nodes) ? nodes.length : 0,
            totalEdges: Array.isArray(edges) ? edges.length : 0,
            inLibraryCount: inLib.length,
            bridges: bridges.slice(0, 15).map(summarizeNode),
            sharedReferences: sharedRefs.slice(0, 15).map(summarizeNode),
            topNodes: (Array.isArray(nodes) ? nodes : []).slice(0, 25).map(summarizeNode),
            dbStats,
        };
    };

    const analyzeCitationAlignment = async ({ sourceNode, targetNode, sourceMarkdown = '', targetMarkdown = '' } = {}) => {
        if (!sourceNode || !targetNode) {
            return { ok: false, error: 'Source and target papers are required' };
        }
        if (citationDatabase?.getCitationAnalysis) {
            const cached = await citationDatabase.getCitationAnalysis(sourceNode, targetNode).catch(() => null);
            if (cached) {
                return { ok: true, cached: true, analysis: cached };
            }
        }
        let srcMd = sourceMarkdown;
        if (!srcMd && sourceNode.itemID && typeof readSDTForItem === 'function') {
            srcMd = (await readSDTForItem(sourceNode.itemID).catch(() => null))?.markdown || '';
        }
        let tgtMd = targetMarkdown;
        if (!tgtMd && targetNode.itemID && typeof readSDTForItem === 'function') {
            tgtMd = (await readSDTForItem(targetNode.itemID).catch(() => null))?.markdown || '';
        }
        const contexts = srcMd ? extractCitationContexts(srcMd, targetNode, { maxSnippets: 3 }) : [];
        const query = contexts.map(c => c.snippet || '').join(' ');
        const targetSkeleton = tgtMd
            ? buildCompactPaperContext(tgtMd, { query, title: targetNode.title || '' })
            : { title: targetNode.title || '', headings: [], equations: [], passages: targetNode.abstract ? [{ heading: 'Abstract', anchor: '', text: targetNode.abstract }] : [] };

        if (typeof analyzeWithLLM !== 'function') {
            return {
                ok: true,
                cached: false,
                contexts,
                targetSkeleton,
            };
        }
        const analysis = await analyzeWithLLM({
            sourceNode,
            targetNode,
            contexts,
            targetSkeleton,
        });
        if (analysis && citationDatabase?.saveCitationAnalysis) {
            await citationDatabase.saveCitationAnalysis(sourceNode, targetNode, {
                ...analysis,
                sourceKey: canonicalPaperID(sourceNode),
                targetKey: canonicalPaperID(targetNode),
            }).catch(() => {});
        }
        return {
            ok: true,
            cached: false,
            contexts,
            targetSkeleton,
            analysis,
        };
    };

    const saveReportObsidian = async ({ title = 'Dinhtree Research Report', markdown = '', ownerWindow = null } = {}) => {
        if (!markdown.trim()) return { ok: false, error: 'Report body is empty' };
        if (!obsidianExporter?.saveReport) {
            return { ok: false, error: 'Obsidian report exporter unavailable' };
        }
        const vaultPath = String(getVaultPath?.() || '').trim();
        const res = await obsidianExporter.saveReport({
            ownerWindow: ownerWindow || zotero?.getMainWindow?.(),
            title,
            markdown,
            vaultPath,
        });
        return { ok: res?.status === 'exported', ...res };
    };

    const saveReportZoteroNote = async ({ itemID, title = 'Dinhtree AI Report', markdown = '' } = {}) => {
        if (!itemID) return { ok: false, error: 'No Zotero item selected' };
        if (typeof saveZoteroNote !== 'function') {
            return { ok: false, error: 'Zotero note saver unavailable' };
        }
        const noteID = await saveZoteroNote({ itemID, title, markdown });
        return { ok: Boolean(noteID), noteID };
    };

    return {
        getPaperContext,
        getCitationNetwork,
        analyzeCitationAlignment,
        saveReportObsidian,
        saveReportZoteroNote,
    };
}

export function registerToolsWithDinhNB(dinhNbAgentApi, tools) {
    if (!dinhNbAgentApi?.registerTool || !tools) return [];
    const registered = [];
    const defs = [
        {
            spec: {
                name: 'dinhtree_get_paper_context',
                description: 'Read structured headings, equations, and SDT ^sdt-* passages from a Zotero paper in Dinhtree.',
                inputSchema: {
                    type: 'object',
                    required: ['itemID'],
                    properties: {
                        itemID: { type: 'number', description: 'Zotero item or attachment ID' },
                        query: { type: 'string', description: 'Optional topic/keywords to rank relevant passages' },
                    },
                },
                executionClass: 'read',
                workCategory: 'retrieval',
            },
            validate: args => args && Number.isFinite(Number(args.itemID))
                ? { ok: true, value: { itemID: Number(args.itemID), query: String(args.query || '') } }
                : { ok: false, error: 'itemID must be a number' },
            execute: input => tools.getPaperContext(input),
        },
        {
            spec: {
                name: 'dinhtree_save_report_obsidian',
                description: 'Save a synthesized Dinhtree markdown report directly into the Obsidian vault under Dinhtree/_Reports.',
                inputSchema: {
                    type: 'object',
                    required: ['title', 'markdown'],
                    properties: {
                        title: { type: 'string', description: 'Report title' },
                        markdown: { type: 'string', description: 'Markdown report content' },
                    },
                },
                executionClass: 'read',
                workCategory: 'writing',
            },
            validate: args => args && typeof args.title === 'string' && typeof args.markdown === 'string'
                ? { ok: true, value: { title: args.title, markdown: args.markdown } }
                : { ok: false, error: 'title and markdown are required strings' },
            execute: input => tools.saveReportObsidian(input),
        },
        {
            spec: {
                name: 'dinhtree_save_report_zotero_note',
                description: 'Save an AI synthesis or citation report as a child note on a Zotero item.',
                inputSchema: {
                    type: 'object',
                    required: ['itemID', 'markdown'],
                    properties: {
                        itemID: { type: 'number', description: 'Target Zotero item ID' },
                        title: { type: 'string', description: 'Optional note title' },
                        markdown: { type: 'string', description: 'Note body in Markdown' },
                    },
                },
                executionClass: 'read',
                workCategory: 'writing',
            },
            validate: args => args && Number.isFinite(Number(args.itemID)) && typeof args.markdown === 'string'
                ? { ok: true, value: { itemID: Number(args.itemID), title: String(args.title || 'Dinhtree AI Report'), markdown: args.markdown } }
                : { ok: false, error: 'itemID and markdown are required' },
            execute: input => tools.saveReportZoteroNote(input),
        },
    ];
    for (const def of defs) {
        try {
            dinhNbAgentApi.registerTool(def);
            registered.push(def.spec.name);
        }
        catch {}
    }
    return registered;
}

export function unregisterToolsFromDinhNB(dinhNbAgentApi, names = []) {
    if (!dinhNbAgentApi?.unregisterTool) return;
    for (const name of names) {
        try {
            dinhNbAgentApi.unregisterTool(name);
        }
        catch {}
    }
}

function summarizeNode(node) {
    return {
        id: node?.id || '',
        itemID: node?.itemID ?? null,
        title: String(node?.title || ''),
        authors: Array.isArray(node?.authors) ? node.authors.slice(0, 3) : [],
        year: node?.year || 0,
        doi: node?.doi || '',
        inTextCount: Number(node?.inTextCount) || 0,
        citationCount: node?.citationCount ?? null,
        overlapKind: node?.overlapKind || '',
    };
}
