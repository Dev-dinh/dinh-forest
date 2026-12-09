const DINH_BATCH_BASE = 'http://127.0.0.1:23119/dinh-batch/v1';
const DINH_BATCH_PREFIX = 'extensions.zotero.dinhbatch.';

export function getDinhNbAgentApi(zotero = globalThis.Zotero) {
    return zotero?.LLMForZotero?.api?.agent || null;
}

export function isDinhBatchAvailable(zotero = globalThis.Zotero) {
    try {
        const token = String(zotero?.Prefs?.get?.(`${DINH_BATCH_PREFIX}token`, true) || '').trim();
        const serverID = String(zotero?.Prefs?.get?.(`${DINH_BATCH_PREFIX}serverID`, true) || '').trim();
        return Boolean(token && serverID);
    }
    catch {
        return false;
    }
}

/**
 * Sends selected graph/reference items to `dinh-batch`'s persistent Zotero DOI capture
 * queue when installed, or falls back cleanly to Dinhtree's `fallbackImport` handler.
 */
export async function sendItemsToDinhBatch({
    zotero = globalThis.Zotero,
    fetch = globalThis.fetch,
    items = [],
    collectionName = 'Dinhtree Graph Refs',
    fallbackImport = null,
} = {}) {
    const list = (Array.isArray(items) ? items : []).filter(Boolean);
    if (!list.length) return { ok: false, count: 0, mode: 'empty' };

    const token = String(zotero?.Prefs?.get?.(`${DINH_BATCH_PREFIX}token`, true) || '').trim();
    const serverID = String(zotero?.Prefs?.get?.(`${DINH_BATCH_PREFIX}serverID`, true) || '').trim();

    if (token && serverID && typeof fetch === 'function') {
        try {
            const records = list.map(item => ({
                doi: String(item.doi || '').trim(),
                arxivID: String(item.arxivID || '').trim(),
                isbn: String(item.isbn || '').trim(),
                title: String(item.title || '').trim(),
                authors: Array.isArray(item.authors) ? item.authors : [],
                year: item.year || '',
                url: item.doi ? `https://doi.org/${item.doi}` : String(item.pdfURL || item.url || ''),
            }));
            const res = await fetch(`${DINH_BATCH_BASE}/jobs/create`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Zotero-Allowed-Request': 'true',
                    'Zotero-Server-ID': serverID,
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({
                    name: collectionName,
                    source: 'dinhtree-citation-graph',
                    records,
                }),
            });
            if (res.ok) {
                const json = await res.json().catch(() => ({}));
                return {
                    ok: true,
                    mode: 'dinh-batch',
                    count: records.length,
                    jobId: json?.jobId || json?.id || '',
                };
            }
        }
        catch {}
    }

    if (typeof fallbackImport === 'function') {
        const imported = await fallbackImport(list);
        return {
            ok: true,
            mode: 'dinhtree-import',
            count: Number(imported?.count ?? list.length),
            details: imported,
        };
    }

    return { ok: false, mode: 'unavailable', count: 0 };
}

export function createResearchAgentService({
    zotero = globalThis.Zotero,
    tools,
    gateway = null,
    getAISettings = () => ({}),
    getDinhNbApi = () => getDinhNbAgentApi(zotero),
} = {}) {
    let conversationSeq = 1;

    return {
        getEngineStatus() {
            const dinhNb = getDinhNbApi();
            if (dinhNb && typeof dinhNb.runTurn === 'function') {
                return { engine: 'dinh-nb', label: 'dinh-nb Agent' };
            }
            const ai = getAISettings() || {};
            if (ai.apiKey) {
                return { engine: 'dinhtree-ai', label: ai.model || 'Dinhtree AI' };
            }
            return { engine: 'offline', label: 'Configure AI in Settings' };
        },

        async runTurn({
            prompt,
            context = {},
            onStatus = () => {},
            onTextDelta = () => {},
            signal,
        } = {}) {
            const cleanPrompt = String(prompt || '').trim();
            if (!cleanPrompt) throw new Error('Prompt cannot be empty.');

            // Attach local SDT/graph context concisely before dispatching
            const contextBlocks = [];
            if (context.paperTitle) {
                contextBlocks.push(`Active Paper: ${context.paperTitle}${context.itemID ? ` (itemID=${context.itemID})` : ''}`);
            }
            if (context.selectionText) {
                contextBlocks.push(`Selected Text:\n"""\n${String(context.selectionText).slice(0, 2500)}\n"""`);
            }
            if (context.selectedNode) {
                const n = context.selectedNode;
                contextBlocks.push(`Selected Graph Node: ${n.title || n.id} (${n.year || 'n.d.'})${n.doi ? ` DOI:${n.doi}` : ''}${n.itemID ? ` itemID:${n.itemID}` : ''}`);
            }
            if (context.itemID && tools?.getPaperContext) {
                onStatus('Reading paper structure (SDT)...');
                const paperCtx = await tools.getPaperContext({
                    itemID: context.itemID,
                    query: cleanPrompt,
                }).catch(() => null);
                if (paperCtx?.ok) {
                    const headingsStr = paperCtx.headings.slice(0, 16).join('\n');
                    const passagesStr = paperCtx.passages
                        .map(p => `[${p.heading || 'Section'}${p.anchor ? ` ${p.anchor}` : ''}] ${p.text}`)
                        .join('\n\n');
                    contextBlocks.push(`Paper Structure:\n${headingsStr}\n\nRelevant Passages:\n${passagesStr}`);
                }
            }
            if (Array.isArray(context.nodes) && context.nodes.length && tools?.getCitationNetwork) {
                const net = await tools.getCitationNetwork({
                    nodes: context.nodes,
                    edges: context.edges,
                    seeds: context.seeds,
                }).catch(() => null);
                if (net?.ok) {
                    contextBlocks.push(`Citation Graph Summary: ${net.totalNodes} papers (${net.inLibraryCount} in Zotero, ${net.bridges.length} bridges, ${net.sharedReferences.length} shared refs).`);
                }
            }

            const fullPrompt = contextBlocks.length
                ? `${contextBlocks.join('\n\n')}\n\nUser Request:\n${cleanPrompt}`
                : cleanPrompt;

            // 1. Prefer embedded `dinh-nb` runtime when active inside Zotero
            const dinhNb = getDinhNbApi();
            if (dinhNb && typeof dinhNb.runTurn === 'function') {
                onStatus('Running with dinh-nb agent...');
                let collected = '';
                const outcome = await dinhNb.runTurn(
                    {
                        conversationKey: context.conversationKey || conversationSeq++,
                        userMessage: fullPrompt,
                        itemID: context.itemID || undefined,
                        libraryID: context.libraryID || undefined,
                    },
                    event => {
                        if (!event) return;
                        if (event.type === 'status' && event.text) {
                            onStatus(event.text);
                        }
                        else if ((event.type === 'text-delta' || event.type === 'delta') && event.text) {
                            collected += event.text;
                            onTextDelta(collected, event.text);
                        }
                        else if (event.type === 'tool-call' && event.toolName) {
                            onStatus(`Running tool: ${event.toolName}...`);
                        }
                    },
                    { signal }
                );
                const finalText = String(outcome?.text || collected || '').trim();
                return { engine: 'dinh-nb', text: finalText, outcome };
            }

            // 2. Built-in Dinhtree AI SDK Gateway fallback
            const ai = getAISettings() || {};
            if (!gateway || !ai.apiKey) {
                throw new Error('Install dinh-nb or configure an AI API key in Settings -> Dinhtree.');
            }
            onStatus(`Thinking (${ai.model || 'Dinhtree AI'})...`);
            const text = await gateway.generateText({
                ...ai,
                system: [
                    'You are Dinhtree Research Agent embedded inside Zotero.',
                    'Answer concisely in clean Markdown with exact section headings, equation references, and [[#^sdt-...|label]] anchors when provided.',
                ].join(' '),
                prompt: fullPrompt,
                signal,
                onTextDelta: delta => {
                    onTextDelta(delta);
                },
            });
            return { engine: 'dinhtree-ai', text: String(text || '').trim() };
        },
    };
}
