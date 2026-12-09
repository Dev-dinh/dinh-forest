import {
    annotateSeedOverlaps,
    buildCitationGraph,
    citationPaperNodeID,
    computeCrossEdges,
} from './citation-graph-builder.js';
import {
    normalizeArxivID,
    normalizeDOI,
    normalizeOpenAlexID,
} from './citation-identifiers.js';
import { createRuntimeAbortController } from '../platform/abort-controller.js';

const DEFAULT_REQUEST_WINDOW_MS = 15_000;
const DEFAULT_CIRCUIT_FAILURE_THRESHOLD = 2;
const DEFAULT_CIRCUIT_OPEN_MS = 5 * 60 * 1_000;
const MAX_MERGED_REFERENCES = 1_000;
const ENRICH_BATCH_CAP = 100;

export class CitationGraph {
    constructor({
        library,
        providers,
        cache,
        createCacheKey,
        now = Date.now,
        defer = deferToNextTask,
        createAbortController = createRuntimeAbortController,
        setTimer = globalThis.setTimeout?.bind(globalThis),
        clearTimer = globalThis.clearTimeout?.bind(globalThis),
        requestWindowMs = DEFAULT_REQUEST_WINDOW_MS,
        circuitFailureThreshold = DEFAULT_CIRCUIT_FAILURE_THRESHOLD,
        circuitOpenMs = DEFAULT_CIRCUIT_OPEN_MS,
        onCacheError = () => {},
    }) {
        if (typeof library?.listPapers !== 'function') {
            throw new TypeError('A citation library adapter is required');
        }
        if (!Array.isArray(providers) || !providers.length) {
            throw new TypeError('Citation providers are required');
        }
        const providerIDs = new Set();
        for (const provider of providers) {
            if (!/^[a-z][a-z0-9-]{0,63}$/.test(provider?.id || '')
                || providerIDs.has(provider.id)
                || typeof provider?.client?.supports !== 'function'
                || typeof provider?.client?.fetchReferences !== 'function'
                || typeof provider?.getAPIKey !== 'function') {
                throw new TypeError('A valid unique citation provider is required');
            }
            providerIDs.add(provider.id);
        }
        if (typeof cache?.get !== 'function'
            || typeof cache?.put !== 'function') {
            throw new TypeError('A citation cache is required');
        }
        if (typeof createCacheKey !== 'function') {
            throw new TypeError('A citation cache key factory is required');
        }
        if (typeof defer !== 'function') {
            throw new TypeError('A citation refresh scheduler is required');
        }
        if (typeof createAbortController !== 'function') {
            throw new TypeError('An AbortController factory is required');
        }
        if (typeof setTimer !== 'function' || typeof clearTimer !== 'function') {
            throw new TypeError('Timer adapters are required');
        }
        this.library = library;
        this.providers = [...providers];
        this.cache = cache;
        this.createCacheKey = createCacheKey;
        this.now = now;
        this.defer = defer;
        this.createAbortController = createAbortController;
        this.setTimer = setTimer;
        this.clearTimer = clearTimer;
        this.requestWindowMs = boundedInteger(
            requestWindowMs,
            1_000,
            60_000,
            DEFAULT_REQUEST_WINDOW_MS
        );
        this.circuitFailureThreshold = boundedInteger(
            circuitFailureThreshold,
            1,
            10,
            DEFAULT_CIRCUIT_FAILURE_THRESHOLD
        );
        this.circuitOpenMs = boundedInteger(
            circuitOpenMs,
            1_000,
            60 * 60 * 1_000,
            DEFAULT_CIRCUIT_OPEN_MS
        );
        this.onCacheError = onCacheError;
        this.providerFailures = new Map();
    }

    async getLibraryGraph({
        libraryID,
        focusItemID = null,
        forceRefresh = false,
        signal,
        onProgress = () => {},
    } = {}) {
        throwIfAborted(signal);
        const papers = await this.library.listPapers(libraryID);
        throwIfAborted(signal);
        for (const paper of papers) {
            paper.id = paper.id || citationPaperNodeID(paper);
        }
        const focus = papers.find(paper => sameItemID(
            paper.itemID,
            focusItemID
        ));
        const providerRecords = new Map();
        const refreshStates = [];
        const warnings = [];
        if (focus) {
            for (const provider of this.providers) {
                if (!providerSupports(provider, focus)) continue;
                const cacheKey = await this.createCacheKey(focus, {
                    providerID: provider.id,
                    scopeIdentifiers: this.includeExternal
                        ? []
                        : providerCacheScope(
                            provider,
                            papers,
                            focus
                        ),
                });
                let cached = null;
                try {
                    cached = await this.cache.get(cacheKey);
                }
                catch (error) {
                    this.#cacheError(error);
                    warnings.push({
                        code: 'cache-read-failed',
                        itemID: focus.itemID,
                        providerID: provider.id,
                    });
                }
                if (cached?.record) {
                    providerRecords.set(
                        provider.id,
                        recordWithProvider(cached.record, provider.id)
                    );
                }
                if (cached?.stale) {
                    warnings.push({
                        code: 'stale-cache',
                        itemID: focus.itemID,
                        providerID: provider.id,
                    });
                }
                if (forceRefresh || !cached || cached.stale) {
                    refreshStates.push({ provider, cacheKey });
                }
            }
        }
        const progress = {
            completed: 0,
            total: refreshStates.length,
            failed: 0,
        };
        const snapshot = createSnapshot({
            libraryID,
            papers,
            focus,
            providerRecords,
            selectedItemID: focusItemID,
            includeExternal: Boolean(this.includeExternal),
            warnings,
            status: refreshStates.length ? 'refreshing' : 'complete',
            progress,
            servedFromDB: refreshStates.length === 0,
            now: this.now,
        });
        if (!refreshStates.length || !focus) {
            return { snapshot, completion: Promise.resolve(snapshot) };
        }
        const completion = this.defer(signal).then(() => this.#refresh({
            libraryID,
            papers,
            focus,
            providerRecords,
            refreshStates,
            selectedItemID: focusItemID,
            includeExternal: Boolean(this.includeExternal),
            warnings,
            progress,
            signal,
            onProgress,
        }));
        return { snapshot, completion };
    }

    async getMultiSeedGraph({
        libraryID,
        seedItemIDs = [],
        seedPapers = [],
        forceRefresh = false,
        signal,
        onProgress = () => {},
    } = {}) {
        throwIfAborted(signal);
        const papers = await this.library.listPapers(libraryID);
        throwIfAborted(signal);
        for (const paper of papers) {
            paper.id = paper.id || citationPaperNodeID(paper);
        }
        const seedFocusList = [];
        for (const itemID of Array.isArray(seedItemIDs) ? seedItemIDs : []) {
            const found = papers.find(p => sameItemID(p.itemID, itemID));
            if (found && !seedFocusList.some(f => f.id === found.id)) {
                seedFocusList.push(found);
            }
        }
        const extraSeedPapers = [];
        for (const extPaper of Array.isArray(seedPapers) ? seedPapers : []) {
            if (!extPaper?.id) continue;
            const existing = papers.find(p => p.id === extPaper.id)
                || seedFocusList.find(f => f.id === extPaper.id);
            if (existing) {
                if (!seedFocusList.some(f => f.id === existing.id)) seedFocusList.push(existing);
            }
            else {
                const synthetic = {
                    ...extPaper,
                    local: false,
                    external: true,
                    isSeed: true,
                };
                extraSeedPapers.push(synthetic);
                seedFocusList.push(synthetic);
            }
        }
        const allPapers = [...papers, ...extraSeedPapers];
        const allRecords = new Map();
        const providerStats = {};
        const warnings = [];
        const allTasks = [];

        for (const focus of seedFocusList) {
            const perSeedRecords = new Map();
            allRecords.set(focus.id, perSeedRecords);
            for (const provider of this.providers) {
                if (!providerSupports(provider, focus)) continue;
                allTasks.push({ focus, provider, perSeedRecords });
            }
        }

        const mergedRecordsMap = () => {
            const map = new Map();
            for (const [nodeID, perSeed] of allRecords.entries()) {
                const m = mergeProviderRecords(perSeed);
                if (m) map.set(nodeID, m);
            }
            return map;
        };

        const seedNodeIDs = seedFocusList.map(f => f.id);
        const progress = { completed: 0, total: 0, failed: 0 };
        const refreshQueue = [];

        for (const task of allTasks) {
            const { focus, provider, perSeedRecords } = task;
            const cacheKey = await this.createCacheKey(focus, {
                providerID: provider.id,
                scopeIdentifiers: this.includeExternal
                    ? []
                    : providerCacheScope(provider, allPapers, focus),
            }).catch(() => '');
            let cached = null;
            if (cacheKey) {
                try {
                    cached = await this.cache.get(cacheKey);
                }
                catch {
                    cached = null;
                }
            }
            if (cached?.record) {
                perSeedRecords.set(provider.id, recordWithProvider(cached.record, provider.id));
                updateProviderStat(providerStats, provider.id, cached.record);
            }
            if (forceRefresh || !cached || cached.stale) {
                refreshQueue.push({ focus, provider, perSeedRecords, cacheKey });
            }
        }
        progress.total = refreshQueue.length;

        const buildMultiSnapshot = (status, extraWarnings = []) => {
            const graph = buildCitationGraph({
                papers: allPapers,
                records: mergedRecordsMap(),
                selectedItemID: seedFocusList[0]?.itemID ?? null,
                includeExternal: true,
                focusNodeID: seedFocusList[0]?.id || null,
                focusNodeIDs: seedNodeIDs,
                warnings: [...warnings, ...extraWarnings],
            });
            return {
                libraryID,
                ...graph,
                seedNodeIDs,
                providerStats: { ...providerStats },
                status,
                progress: { ...progress },
                servedFromDB: refreshQueue.length === 0,
                fetchedAt: this.now(),
                generatedAt: this.now(),
            };
        };

        const initialSnapshot = buildMultiSnapshot(refreshQueue.length ? 'refreshing' : 'complete');
        if (!refreshQueue.length || !seedFocusList.length) {
            return { snapshot: initialSnapshot, completion: Promise.resolve(initialSnapshot) };
        }

        const completion = this.defer(signal).then(async () => {
            await Promise.allSettled(refreshQueue.map(item => this.#refreshProvider({
                state: { provider: item.provider, cacheKey: item.cacheKey },
                papers: allPapers,
                focus: item.focus,
                providerRecords: item.perSeedRecords,
                providerStats,
                warnings,
                progress,
                includeExternal: true,
                signal,
                publish: extraWarnings => emitProgress(onProgress, buildMultiSnapshot('refreshing', extraWarnings)),
                publishSettled: () => emitProgress(
                    onProgress,
                    buildMultiSnapshot(progress.completed === progress.total ? (progress.failed ? 'partial' : 'complete') : 'refreshing')
                ),
            })));
            throwIfAborted(signal);
            const enrichedSnapshot = buildMultiSnapshot(progress.failed ? 'partial' : 'complete');
            await this.#enrichExternalNodes(enrichedSnapshot, { signal });
            computeCrossEdges({
                nodes: enrichedSnapshot.nodes,
                edges: enrichedSnapshot.edges,
                seedSet: new Set(seedNodeIDs),
            });
            annotateSeedOverlaps(enrichedSnapshot.nodes, enrichedSnapshot.edges, seedNodeIDs);
            return enrichedSnapshot;
        });
        return { snapshot: initialSnapshot, completion };
    }

    async expandNode(targetNode, currentSnapshot, { signal } = {}) {
        throwIfAborted(signal);
        if (!targetNode?.id) return currentSnapshot;
        const focus = {
            id: targetNode.id,
            itemID: targetNode.itemID ?? null,
            libraryID: targetNode.libraryID ?? currentSnapshot?.libraryID ?? 1,
            key: targetNode.key || String(targetNode.id).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 32),
            doi: normalizeDOI(targetNode.doi),
            arxivID: normalizeArxivID(targetNode.arxivID),
            title: String(targetNode.title || ''),
            year: normalizedYear(targetNode.year),
            authors: Array.isArray(targetNode.authors) ? targetNode.authors : [],
        };
        const perNodeRecords = new Map();
        const providerStats = { ...(currentSnapshot?.providerStats || {}) };
        const warnings = [];
        const progress = { completed: 0, total: 0, failed: 0 };
        const eligible = this.providers.filter(p => providerSupports(p, focus));
        progress.total = eligible.length;

        await Promise.allSettled(eligible.map(provider => this.#refreshProvider({
            state: { provider, cacheKey: '' },
            papers: [focus],
            focus,
            providerRecords: perNodeRecords,
            providerStats,
            warnings,
            progress,
            includeExternal: true,
            signal,
            skipCacheWrite: true,
            publish: () => {},
            publishSettled: () => {},
        })));
        throwIfAborted(signal);

        const merged = mergeProviderRecords(perNodeRecords);
        const existingNodes = Array.isArray(currentSnapshot?.nodes)
            ? currentSnapshot.nodes.map(n => ({ ...n, inDegree: 0, outDegree: 0, degree: 0 }))
            : [];
        const byID = new Map(existingNodes.map(n => [n.id, n]));
        const focusExisting = byID.get(targetNode.id) || { ...targetNode, inDegree: 0, outDegree: 0, degree: 0 };
        if (!byID.has(focusExisting.id)) {
            existingNodes.push(focusExisting);
            byID.set(focusExisting.id, focusExisting);
        }
        focusExisting.expanded = true;
        if (merged?.focusAbstract && !focusExisting.abstract) focusExisting.abstract = merged.focusAbstract;
        if (merged?.focusVenue && !focusExisting.venue) focusExisting.venue = merged.focusVenue;
        if (Number.isSafeInteger(merged?.focusCitationCount) && focusExisting.citationCount === null) {
            focusExisting.citationCount = merged.focusCitationCount;
        }

        const existingEdges = Array.isArray(currentSnapshot?.edges) ? [...currentSnapshot.edges] : [];
        const edgeKeys = new Set(existingEdges.map(e => `${e.source}\u0000${e.target}`));

        for (const edge of Array.isArray(currentSnapshot?.edges) ? currentSnapshot.edges : []) {
            edgeKeys.add(`${edge.source}\u0000${edge.target}`);
        }
        const normalizedISBN = val => String(val || '').replace(/[^0-9Xx]/gu, '').toUpperCase();
        const findOrCreateNeighbor = (entry, relation) => {
            const doi = normalizeDOI(entry?.doi || entry?.identifiers?.doi);
            const isbn = normalizedISBN(entry?.isbn || entry?.identifiers?.isbn);
            const arxivID = normalizeArxivID(entry?.arxivID || entry?.identifiers?.arxivID);
            const paperID = boundedString(entry?.paperID, 4_096);
            let node = existingNodes.find(n => (
                (doi && n.doi === doi)
                || (isbn && n.isbn === isbn)
                || (arxivID && n.arxivID === arxivID)
                || (paperID && (n.paperID === paperID || n.openAlexID === paperID))
            ));
            if (!node) {
                const nid = doi ? `ext:doi:${doi}` : (isbn ? `ext:isbn:${isbn}` : (arxivID ? `ext:arxiv:${arxivID}` : (paperID ? `ext:id:${paperID}` : `ext:t:${String(entry?.title || '').toLowerCase().replace(/[^a-z0-9]+/gu, '-').slice(0, 48)}:${Number(entry?.year) || 0}`)));
                if (!nid || nid === focusExisting.id) return null;
                node = {
                    id: nid,
                    itemID: null,
                    local: false,
                    external: true,
                    title: String(entry?.title || doi || isbn || arxivID || '').trim() || 'Untitled paper',
                    authors: Array.isArray(entry?.authors) ? entry.authors : [],
                    year: normalizedYear(entry?.year),
                    doi,
                    arxivID,
                    ...(isbn ? { isbn } : {}),
                    ...(entry?.itemType ? { itemType: entry.itemType } : {}),
                    paperID: paperID.toLowerCase(),
                    ...(normalizedOpenAlex(entry) ? { openAlexID: normalizedOpenAlex(entry) } : {}),
                    ...(Array.isArray(entry?.referencedWorks) && entry.referencedWorks.length ? { referencedWorks: entry.referencedWorks } : {}),
                    venue: String(entry?.venue || '').trim(),
                    abstract: String(entry?.abstract || '').trim(),
                    pdfURL: String(entry?.pdfURL || '').trim(),
                    citationCount: Number.isSafeInteger(entry?.citationCount) ? entry.citationCount : null,
                    sources: Array.isArray(entry?.sources) ? [...entry.sources] : [],
                    relation,
                    inDegree: 0,
                    outDegree: 0,
                    degree: 0,
                };
                existingNodes.push(node);
                byID.set(node.id, node);
            }
            return node;
        };

        for (const ref of (merged?.references || []).slice(0, 25)) {
            const neighbor = findOrCreateNeighbor(ref, 'reference');
            if (!neighbor || neighbor.id === focusExisting.id) continue;
            const k = `${focusExisting.id}\u0000${neighbor.id}`;
            if (!edgeKeys.has(k)) {
                edgeKeys.add(k);
                existingEdges.push({
                    source: focusExisting.id,
                    target: neighbor.id,
                    ...(Array.isArray(ref.sources) && ref.sources.length ? { sources: ref.sources } : {}),
                });
            }
        }
        for (const cite of (merged?.citations || []).slice(0, 25)) {
            const neighbor = findOrCreateNeighbor(cite, 'cited-by');
            if (!neighbor || neighbor.id === focusExisting.id) continue;
            const k = `${neighbor.id}\u0000${focusExisting.id}`;
            if (!edgeKeys.has(k)) {
                edgeKeys.add(k);
                existingEdges.push({
                    source: neighbor.id,
                    target: focusExisting.id,
                    ...(Array.isArray(cite.sources) && cite.sources.length ? { sources: cite.sources } : {}),
                });
            }
        }

        const expandedNodeIDs = [...new Set([
            ...(Array.isArray(currentSnapshot?.expandedNodeIDs) ? currentSnapshot.expandedNodeIDs : []),
            focusExisting.id,
        ])];
        const seedIDs = Array.isArray(currentSnapshot?.seedNodeIDs) ? currentSnapshot.seedNodeIDs : [];
        const updatedSnapshot = {
            ...currentSnapshot,
            nodes: existingNodes,
            edges: existingEdges,
            expandedNodeIDs,
            providerStats,
            generatedAt: this.now(),
        };
        await this.#enrichExternalNodes(updatedSnapshot, { signal });
        computeCrossEdges({ nodes: updatedSnapshot.nodes, edges: updatedSnapshot.edges, seedSet: new Set(seedIDs) });
        if (seedIDs.length > 1) {
            annotateSeedOverlaps(updatedSnapshot.nodes, updatedSnapshot.edges, seedIDs);
        }
        for (const e of updatedSnapshot.edges) {
            const src = byID.get(e.source);
            const tgt = byID.get(e.target);
            if (src) src.outDegree++;
            if (tgt) tgt.inDegree++;
        }
        for (const n of updatedSnapshot.nodes) n.degree = n.inDegree + n.outDegree;
        return updatedSnapshot;
    }

    async #enrichExternalNodes(snapshot, { signal } = {}) {
        const nodes = Array.isArray(snapshot?.nodes) ? snapshot.nodes : [];
        let needEnrich = nodes.filter(n => (
            n.external
            && (!n.abstract || n.citationCount === null || n.citationCount === undefined || !n.referencedWorks?.length)
        )).slice(0, ENRICH_BATCH_CAP);
        if (!needEnrich.length) return;

        const applyWork = (node, work) => {
            if (!node || !work) return;
            if (work.abstract && (!node.abstract || work.abstract.length > node.abstract.length)) {
                node.abstract = work.abstract;
            }
            if (work.venue && !node.venue) node.venue = work.venue;
            if (work.pdfURL && !node.pdfURL) node.pdfURL = work.pdfURL;
            if (work.openAlexID && !node.openAlexID) node.openAlexID = work.openAlexID;
            if (Number.isSafeInteger(work.citationCount)
                && (node.citationCount === null || node.citationCount === undefined || work.citationCount > node.citationCount)) {
                node.citationCount = work.citationCount;
            }
            if (Array.isArray(work.referencedWorks) && work.referencedWorks.length && !node.referencedWorks?.length) {
                node.referencedWorks = work.referencedWorks;
            }
        };

        // Step 1: Hydrate external nodes from the permanent local Citation Database first (0 API calls).
        if (typeof this.cache?.getPapersByIdentifiers === 'function') {
            try {
                const dbHits = await this.cache.getPapersByIdentifiers(needEnrich);
                if (dbHits instanceof Map) {
                    for (const n of needEnrich) {
                        const hit = dbHits.get(n.id);
                        if (hit) applyWork(n, hit);
                    }
                }
            }
            catch (error) {
                if (signal?.aborted) throw error;
            }
            needEnrich = needEnrich.filter(n => (
                !n.abstract || n.citationCount === null || n.citationCount === undefined || !n.referencedWorks?.length
            ));
            if (!needEnrich.length) return;
        }

        const oaProvider = this.providers.find(p => p.id === 'openalex' || typeof p.client?.fetchWorksByIDs === 'function');
        const oaClient = oaProvider?.client;
        const oaKey = String(oaProvider?.getAPIKey?.() || '').trim();
        const newlyEnriched = [];
        if (oaClient) {
            const byOA = new Map();
            const byDOI = new Map();
            const oaIDs = [];
            const dois = [];
            for (const n of needEnrich) {
                const oid = normalizeOpenAlexID(n.openAlexID || n.paperID);
                if (oid) {
                    byOA.set(oid, n);
                    oaIDs.push(oid);
                }
                else if (n.doi) {
                    byDOI.set(n.doi, n);
                    dois.push(n.doi);
                }
            }
            try {
                if (oaIDs.length && typeof oaClient.fetchWorksByIDs === 'function') {
                    const works = await oaClient.fetchWorksByIDs(oaIDs, { apiKey: oaKey, signal });
                    for (const w of works) {
                        const target = byOA.get(normalizeOpenAlexID(w.openAlexID || w.paperID));
                        applyWork(target, w);
                        if (target) newlyEnriched.push(target);
                    }
                }
                if (dois.length && typeof oaClient.fetchWorksByDOIs === 'function') {
                    const works = await oaClient.fetchWorksByDOIs(dois, { apiKey: oaKey, signal });
                    for (const w of works) {
                        const target = byDOI.get(normalizeDOI(w.doi));
                        applyWork(target, w);
                        if (target) newlyEnriched.push(target);
                    }
                }
            }
            catch (error) {
                if (signal?.aborted) throw error;
            }
        }

        // Semantic Scholar batch fallback for any nodes still missing abstracts
        const stillMissing = needEnrich.filter(n => !n.abstract && (n.doi || n.arxivID || n.paperID));
        const s2Provider = this.providers.find(p => p.id === 'semantic-scholar' || typeof p.client?.fetchBatchPapers === 'function');
        if (stillMissing.length && s2Provider?.client?.fetchBatchPapers) {
            const s2Key = String(s2Provider.getAPIKey?.() || '').trim();
            const idToNode = new Map();
            const queryIDs = [];
            for (const n of stillMissing) {
                const qid = n.doi ? `DOI:${n.doi}` : (n.arxivID ? `ARXIV:${n.arxivID}` : n.paperID);
                if (qid && !idToNode.has(qid)) {
                    idToNode.set(qid, n);
                    queryIDs.push(qid);
                }
            }
            try {
                const papers = await s2Provider.client.fetchBatchPapers(queryIDs, { apiKey: s2Key, signal });
                for (const p of papers) {
                    const target = (p.doi && stillMissing.find(n => n.doi === normalizeDOI(p.doi)))
                        || (p.arxivID && stillMissing.find(n => n.arxivID === normalizeArxivID(p.arxivID)))
                        || (p.paperID && stillMissing.find(n => n.paperID === p.paperID));
                    if (!target) continue;
                    applyWork(target, p);
                    newlyEnriched.push(target);
                }
            }
            catch (error) {
                if (signal?.aborted) throw error;
            }
        }

        if (newlyEnriched.length && typeof this.cache?.upsertPapers === 'function') {
            await this.cache.upsertPapers(newlyEnriched).catch(() => {});
        }
    }

    async #refresh({
        libraryID,
        papers,
        focus,
        providerRecords,
        refreshStates,
        selectedItemID,
        warnings,
        progress,
        includeExternal = false,
        signal,
        onProgress,
    }) {
        throwIfAborted(signal);
        const providerStats = {};
        for (const [pid, rec] of providerRecords.entries()) {
            updateProviderStat(providerStats, pid, rec);
        }
        const snapshot = (status, extraWarnings = []) => createSnapshot({
            libraryID,
            papers,
            focus,
            providerRecords,
            providerStats,
            selectedItemID,
            includeExternal,
            warnings: [...warnings, ...extraWarnings],
            status,
            progress,
            now: this.now,
        });
        const tasks = refreshStates.map(state => this.#refreshProvider({
            state,
            papers,
            focus,
            providerRecords,
            providerStats,
            warnings,
            progress,
            includeExternal,
            signal,
            publish: extraWarnings => emitProgress(
                onProgress,
                snapshot('refreshing', extraWarnings)
            ),
            publishSettled: () => emitProgress(
                onProgress,
                snapshot(
                    progress.completed === progress.total
                        ? progress.failed ? 'partial' : 'complete'
                        : 'refreshing'
                )
            ),
        }));
        await Promise.allSettled(tasks);
        throwIfAborted(signal);
        const mergedSnapshot = snapshot(progress.failed ? 'partial' : 'complete');
        if (includeExternal) {
            await this.#enrichExternalNodes(mergedSnapshot, { signal });
            computeCrossEdges({
                nodes: mergedSnapshot.nodes,
                edges: mergedSnapshot.edges,
                seedSet: new Set([focus.id]),
            });
            for (const n of mergedSnapshot.nodes) {
                n.inDegree = 0;
                n.outDegree = 0;
            }
            const byID = new Map(mergedSnapshot.nodes.map(n => [n.id, n]));
            for (const e of mergedSnapshot.edges) {
                if (byID.get(e.source)) byID.get(e.source).outDegree++;
                if (byID.get(e.target)) byID.get(e.target).inDegree++;
            }
            for (const n of mergedSnapshot.nodes) n.degree = n.inDegree + n.outDegree;
        }
        return mergedSnapshot;
    }

    async #refreshProvider({
        state,
        papers,
        focus,
        providerRecords,
        providerStats = {},
        warnings,
        progress,
        includeExternal = false,
        skipCacheWrite = false,
        signal,
        requestSignal = null,
        deadlineExpired = () => false,
        publish,
        publishSettled,
    }) {
        const { provider, cacheKey } = state;
        const providerController = this.createAbortController();
        let providerTimedOut = false;
        const relayOuter = () => providerController.abort(signal?.reason);
        const relayReq = () => providerController.abort(requestSignal?.reason);
        signal?.addEventListener('abort', relayOuter, { once: true });
        requestSignal?.addEventListener('abort', relayReq, { once: true });
        const timeoutID = this.setTimer(() => {
            providerTimedOut = true;
            providerController.abort();
        }, this.requestWindowMs);
        const effectiveSignal = providerController.signal;

        try {
            if (this.#isCircuitOpen(provider.id)) {
                progress.failed++;
                providerStats[provider.id] = { status: 'rate-limited', count: 0 };
                warnings.push({
                    code: 'provider-circuit-open',
                    itemID: focus.itemID,
                    providerID: provider.id,
                });
                return;
            }
            const apiKey = String(provider.getAPIKey() || '').trim();
            const firstAuthorSurname = extractFirstAuthorSurname(focus.authors);

            const skipLibraryWideRefs = includeExternal
                && typeof provider.client.fetchWorkReferences === 'function';

            const refPromise = skipLibraryWideRefs
                ? Promise.resolve(null)
                : provider.client.fetchReferences({
                    doi: focus.doi,
                    arxivID: focus.arxivID,
                    title: focus.title,
                    year: focus.year,
                    firstAuthorSurname,
                    paper: focus,
                    papers,
                    apiKey,
                    signal: effectiveSignal,
                    onRetry: retry => publish([{
                        ...retry,
                        itemID: focus.itemID,
                        providerID: provider.id,
                        pending: true,
                    }]),
                });
            const workRefsPromise = (includeExternal && typeof provider.client.fetchWorkReferences === 'function')
                ? provider.client.fetchWorkReferences({
                    doi: focus.doi,
                    title: focus.title,
                    year: focus.year,
                    apiKey,
                    signal: effectiveSignal,
                })
                : Promise.resolve(null);
            const citesPromise = (typeof provider.client.fetchCitations === 'function')
                ? provider.client.fetchCitations({
                    doi: focus.doi,
                    arxivID: focus.arxivID,
                    title: focus.title,
                    year: focus.year,
                    firstAuthorSurname,
                    paper: focus,
                    papers,
                    apiKey,
                    signal: effectiveSignal,
                })
                : Promise.resolve(null);

            const [refSettled, workRefsSettled, citesSettled] = await Promise.allSettled([
                refPromise,
                workRefsPromise,
                citesPromise,
            ]);
            if (signal?.aborted) throw abortReason(signal);
            if (effectiveSignal?.aborted) throw abortReason(effectiveSignal);
            const primarySettled = skipLibraryWideRefs ? workRefsSettled : refSettled;
            if (primarySettled.status === 'rejected' && !workRefsSettled.value && !citesSettled.value) {
                throw primarySettled.reason;
            }

            const rawRefResult = refSettled.status === 'fulfilled' ? refSettled.value : null;
            const workRefs = workRefsSettled.status === 'fulfilled' ? workRefsSettled.value : null;
            const citeResult = citesSettled.status === 'fulfilled' ? citesSettled.value : null;

            const extraReferences = Array.isArray(workRefs?.references) ? workRefs.references : [];
            const citations = Array.isArray(citeResult?.citations) && citeResult.citations.length
                ? citeResult.citations
                : (Array.isArray(rawRefResult?.citations) ? rawRefResult.citations : []);
            let focusAbstract = boundedString(
                workRefs?.focusAbstract || citeResult?.focusAbstract || rawRefResult?.focusAbstract || rawRefResult?.abstract || '',
                4_000
            );
            let focusVenue = boundedString(
                workRefs?.focusVenue || citeResult?.focusVenue || rawRefResult?.focusVenue || rawRefResult?.venue || '',
                256
            );
            let focusCitationCount = pickBestCount(
                workRefs?.focusCitationCount,
                citeResult?.focusCitationCount,
                rawRefResult?.focusCitationCount,
                rawRefResult?.citationCount
            );
            const focusReferencedWorks = Array.isArray(workRefs?.focusReferencedWorks)
                ? workRefs.focusReferencedWorks
                : (Array.isArray(citeResult?.focusReferencedWorks) ? citeResult.focusReferencedWorks : []);
            const focusPaperID = boundedString(
                workRefs?.paperID || citeResult?.paperID || rawRefResult?.paperID || '',
                4_096
            );
            const extraTruncated = Boolean(
                rawRefResult?.truncated || workRefs?.truncated || citeResult?.truncated
            );

            if (!focusAbstract && typeof provider.client.fetchWorkMetadata === 'function') {
                try {
                    const meta = await provider.client.fetchWorkMetadata({
                        doi: focus.doi,
                        title: focus.title,
                        apiKey,
                        signal: effectiveSignal,
                    });
                    if (meta) {
                        focusAbstract ||= boundedString(meta.abstract || '', 4_000);
                        focusVenue ||= boundedString(meta.venue || '', 256);
                        if (focusCitationCount === null && Number.isSafeInteger(meta.citationCount)) {
                            focusCitationCount = meta.citationCount;
                        }
                    }
                }
                catch (err) {
                    if (signal?.aborted) throw err;
                }
            }

            const combinedRefs = [
                ...(Array.isArray(rawRefResult?.references) ? rawRefResult.references : []),
                ...extraReferences,
            ];
            const hasGraphData = Boolean(
                combinedRefs.length || citations.length || focusAbstract
            );
            const wasRateLimited = Boolean(
                rawRefResult?.rateLimited || workRefs?.rateLimited || citeResult?.rateLimited
            );
            const authRequired = rawRefResult?.status === 'auth-required' && !citations.length;

            if (wasRateLimited && !hasGraphData) {
                progress.failed++;
                providerStats[provider.id] = { status: 'rate-limited', count: 0 };
                warnings.push({
                    code: 'rate-limited',
                    itemID: focus.itemID,
                    providerID: provider.id,
                });
                return;
            }
            if (authRequired) {
                providerStats[provider.id] = { status: 'auth-required', count: 0, reason: rawRefResult?.skippedReason || 'inst-token-required' };
            }

            const record = recordWithProvider(
                {
                    status: (rawRefResult?.status === 'fetched' || workRefs?.status === 'fetched' || citeResult?.status === 'fetched' || hasGraphData)
                        ? 'fetched'
                        : 'unindexed',
                    paperID: focusPaperID,
                    references: combinedRefs,
                    citations,
                    focusAbstract,
                    focusVenue,
                    focusCitationCount,
                    focusReferencedWorks,
                    truncated: extraTruncated,
                    fetchedAt: Math.max(
                        Number(rawRefResult?.fetchedAt) || 0,
                        Number(workRefs?.fetchedAt) || 0,
                        Number(citeResult?.fetchedAt) || 0
                    ) || this.now(),
                },
                provider.id
            );
            providerRecords.set(provider.id, record);
            updateProviderStat(providerStats, provider.id, record);
            this.providerFailures.delete(provider.id);
            if (record.truncated) {
                warnings.push({
                    code: 'references-truncated',
                    itemID: focus.itemID,
                    providerID: provider.id,
                });
            }
            publish([]);
            if (!skipCacheWrite && cacheKey && !wasRateLimited) {
                if (signal?.aborted) throw abortReason(signal);
                if (effectiveSignal?.aborted) throw abortReason(effectiveSignal);
                try {
                    await waitForPromise(
                        this.cache.put(cacheKey, record, {
                            paperID: focus?.id || focus?.doi || '',
                            providerID: provider.id,
                        }),
                        effectiveSignal
                    );
                    if (typeof this.cache.upsertPapersAndEdges === 'function') {
                        await waitForPromise(
                            this.cache.upsertPapersAndEdges({
                                focus,
                                references: record.references,
                                citations: record.citations,
                                providerID: provider.id,
                            }),
                            effectiveSignal
                        );
                    }
                }
                catch (error) {
                    if (signal?.aborted) throw abortReason(signal, error);
                    if (effectiveSignal?.aborted && (providerTimedOut || deadlineExpired())) return;
                    this.#cacheError(error);
                    warnings.push({
                        code: 'cache-write-failed',
                        itemID: focus.itemID,
                        providerID: provider.id,
                    });
                }
            }
        }
        catch (error) {
            if (signal?.aborted) throw abortReason(signal, error);
            progress.failed++;
            const timedOut = (providerTimedOut || deadlineExpired()) && isAbortError(error);
            providerStats[provider.id] = {
                status: error?.status === 429 ? 'rate-limited' : (timedOut ? 'timeout' : 'error'),
                count: 0,
            };
            warnings.push({
                code: timedOut ? 'request-timeout' : requestWarningCode(error),
                itemID: focus.itemID,
                providerID: provider.id,
            });
            this.#recordProviderFailure(provider.id);
        }
        finally {
            this.clearTimer(timeoutID);
            signal?.removeEventListener('abort', relayOuter);
            requestSignal?.removeEventListener('abort', relayReq);
            if (!providerController.signal?.aborted) providerController.abort();
            progress.completed++;
            publishSettled();
        }
    }

    #isCircuitOpen(providerID) {
        const state = this.providerFailures.get(providerID);
        if (!state?.openUntil) return false;
        if (this.now() < state.openUntil) return true;
        this.providerFailures.delete(providerID);
        return false;
    }

    #recordProviderFailure(providerID) {
        const previous = this.providerFailures.get(providerID) || {
            failures: 0,
            openUntil: 0,
        };
        const failures = previous.failures + 1;
        this.providerFailures.set(providerID, {
            failures,
            openUntil: failures >= this.circuitFailureThreshold
                ? this.now() + this.circuitOpenMs
                : 0,
        });
    }

    #cacheError(error) {
        try {
            this.onCacheError(error);
        }
        catch {
            // Cache diagnostics are non-fatal by design.
        }
    }
}

function createSnapshot({
    libraryID,
    papers,
    focus,
    providerRecords,
    providerStats = null,
    selectedItemID,
    includeExternal = false,
    warnings,
    status,
    progress,
    servedFromDB = false,
    now,
}) {
    const records = new Map();
    const merged = mergeProviderRecords(providerRecords);
    if (focus && merged) records.set(focus.id, merged);
    const graph = buildCitationGraph({
        papers,
        records,
        selectedItemID,
        includeExternal,
        focusNodeID: focus?.id || null,
        warnings: [...warnings],
    });
    const fetchedTimes = [...providerRecords.values()]
        .map(record => record?.fetchedAt)
        .filter(Number.isFinite);
    const resolvedStats = providerStats && Object.keys(providerStats).length
        ? providerStats
        : buildProviderStatsFromRecords(providerRecords);
    return {
        libraryID,
        ...graph,
        ...(focus?.id ? { seedNodeIDs: [focus.id] } : {}),
        ...(Object.keys(resolvedStats).length ? { providerStats: resolvedStats } : {}),
        ...(servedFromDB ? { servedFromDB: true } : {}),
        status,
        progress: { ...progress },
        fetchedAt: fetchedTimes.length ? Math.max(...fetchedTimes) : null,
        generatedAt: now(),
    };
}

function buildProviderStatsFromRecords(providerRecords) {
    const stats = {};
    for (const [pid, rec] of providerRecords.entries()) {
        updateProviderStat(stats, pid, rec);
    }
    return stats;
}

function updateProviderStat(stats, providerID, record) {
    if (!providerID) return;
    const count = (Array.isArray(record?.references) ? record.references.length : 0)
        + (Array.isArray(record?.citations) ? record.citations.length : 0);
    const prev = stats[providerID];
    if (count > 0 || record?.focusAbstract) {
        stats[providerID] = {
            status: 'ok',
            count: (prev?.status === 'ok' ? prev.count : 0) + count,
        };
    }
    else if (!prev) {
        stats[providerID] = { status: 'empty', count: 0 };
    }
}

function pickBestCount(...values) {
    let best = null;
    for (const v of values) {
        const n = Number(v);
        if (Number.isSafeInteger(n) && n >= 0 && (best === null || n > best)) {
            best = n;
        }
    }
    return best;
}

function normalizedOpenAlex(entry) {
    const raw = String(entry?.openAlexID || entry?.paperID || '').trim().toLowerCase();
    return /^w\d+$/u.test(raw) ? raw : '';
}

function extractFirstAuthorSurname(authors) {
    if (!Array.isArray(authors) || !authors.length) return '';
    const first = authors[0];
    const str = typeof first === 'string'
        ? first
        : (first?.lastName || first?.name || '');
    const trimmed = String(str || '').trim();
    if (!trimmed) return '';
    if (trimmed.includes(',')) return trimmed.split(',')[0].trim();
    const parts = trimmed.split(/\s+/u);
    return parts[parts.length - 1] || '';
}

function mergeReferenceEntryMap(targetMap, entries, maxEntries) {
    let truncated = false;
    const titleYearIndex = new Map();
    for (const [existingKey, existingVal] of targetMap.entries()) {
        const nt = String(existingVal?.title || '').toLowerCase().replace(/[^a-z0-9]+/gu, ' ').trim();
        if (nt && existingVal?.year) {
            titleYearIndex.set(`${nt}:${existingVal.year}`, existingKey);
        }
    }
    for (const entry of Array.isArray(entries) ? entries : []) {
        const doi = normalizeDOI(entry?.doi || entry?.identifiers?.doi);
        const isbn = String(entry?.isbn || entry?.identifiers?.isbn || '').replace(/[^0-9Xx]/gu, '').toUpperCase();
        const arxivID = normalizeArxivID(entry?.arxivID || entry?.identifiers?.arxivID);
        const paperID = boundedString(entry?.paperID, 4_096);
        const title = boundedString(entry?.title, 512);
        const year = normalizedYear(entry?.year);
        const normTitle = title.toLowerCase().replace(/[^a-z0-9]+/gu, ' ').trim();
        const tyKey = normTitle && year ? `${normTitle}:${year}` : '';
        let key = doi
            ? `doi:${doi}`
            : isbn
                ? `isbn:${isbn}`
                : arxivID
                    ? `arxiv:${arxivID}`
                    : normTitle
                        ? `ty:${normTitle}:${year}`
                        : paperID
                            ? `id:${paperID}`
                            : '';
        if (!key) continue;
        // Cross-provider title+year reconciliation: merge PDF/unindexed entry into DOI/API record or vice versa
        if (!targetMap.has(key) && tyKey && titleYearIndex.has(tyKey)) {
            const matchedKey = titleYearIndex.get(tyKey);
            const matched = targetMap.get(matchedKey);
            if (matched) {
                if (matchedKey.startsWith('ty:') && (doi || isbn || arxivID)) {
                    targetMap.delete(matchedKey);
                    targetMap.set(key, matched);
                    titleYearIndex.set(tyKey, key);
                }
                else {
                    key = matchedKey;
                }
            }
        }
        const abstract = boundedString(entry?.abstract || '', 4_000);
        const venue = boundedString(entry?.venue || '', 256);
        const rawCites = Number(entry?.citationCount);
        const citationCount = Number.isSafeInteger(rawCites) && rawCites >= 0 ? rawCites : null;
        const inTextCount = Number.isSafeInteger(entry?.inTextCount) && entry.inTextCount > 0 ? entry.inTextCount : 0;
        const itemType = boundedString(entry?.itemType || '', 64);
        const pdfURL = boundedString(entry?.pdfURL || entry?.identifiers?.pdfURL || '', 1_024);
        const openAlexID = normalizedOpenAlex(entry);
        const current = targetMap.get(key);
        if (!current) {
            if (targetMap.size >= maxEntries) {
                truncated = true;
                continue;
            }
            const created = {
                paperID,
                title,
                year,
                doi,
                ...(isbn ? { isbn } : {}),
                ...(itemType ? { itemType } : {}),
                ...(inTextCount ? { inTextCount } : {}),
                arxivID,
                authors: normalizedAuthors(entry?.authors),
                venue,
                abstract,
                citationCount,
                pdfURL,
                ...(openAlexID ? { openAlexID } : {}),
                ...(Array.isArray(entry?.referencedWorks) && entry.referencedWorks.length
                    ? { referencedWorks: entry.referencedWorks.slice(0, 200) }
                    : {}),
                sources: normalizedSources(entry?.sources),
            };
            targetMap.set(key, created);
            if (tyKey && !titleYearIndex.has(tyKey)) {
                titleYearIndex.set(tyKey, key);
            }
            continue;
        }
        current.paperID ||= paperID;
        current.title ||= title;
        current.year ||= year;
        current.doi ||= doi;
        current.isbn ||= isbn;
        current.itemType ||= itemType;
        if (openAlexID && !current.openAlexID) current.openAlexID = openAlexID;
        if (inTextCount > (current.inTextCount || 0)) current.inTextCount = inTextCount;
        current.arxivID ||= arxivID;
        current.venue ||= venue;
        current.pdfURL ||= pdfURL;
        if (abstract.length > (current.abstract?.length || 0)) {
            current.abstract = abstract;
        }
        if (citationCount !== null
            && (current.citationCount === null || citationCount > current.citationCount)) {
            current.citationCount = citationCount;
        }
        if (!current.authors.length) {
            current.authors = normalizedAuthors(entry?.authors);
        }
        current.sources = normalizedSources([
            ...current.sources,
            ...(Array.isArray(entry?.sources) ? entry.sources : []),
        ]);
    }
    return truncated;
}

function mergeProviderRecords(providerRecords) {
    if (!providerRecords.size) return null;
    const references = new Map();
    const citations = new Map();
    let paperID = '';
    let truncated = false;
    let fetchedAt = 0;
    let focusAbstract = '';
    let focusVenue = '';
    let focusCitationCount = null;
    let focusReferencedWorks = [];
    const focusSources = [];
    for (const [providerID, record] of providerRecords.entries()) {
        paperID ||= boundedString(record?.paperID, 4_096);
        truncated ||= Boolean(record?.truncated);
        if (Number.isFinite(record?.fetchedAt)) {
            fetchedAt = Math.max(fetchedAt, record.fetchedAt);
        }
        if (record?.status === 'fetched' || record?.references?.length || record?.citations?.length) {
            focusSources.push(providerID);
        }
        const recAbstract = boundedString(record?.focusAbstract || record?.abstract || '', 4_000);
        if (recAbstract.length > focusAbstract.length) focusAbstract = recAbstract;
        focusVenue ||= boundedString(record?.focusVenue || record?.venue || '', 256);
        const recCites = Number(record?.focusCitationCount ?? record?.citationCount);
        if (Number.isSafeInteger(recCites) && recCites >= 0
            && (focusCitationCount === null || recCites > focusCitationCount)) {
            focusCitationCount = recCites;
        }
        if (!focusReferencedWorks.length && Array.isArray(record?.focusReferencedWorks) && record.focusReferencedWorks.length) {
            focusReferencedWorks = record.focusReferencedWorks;
        }
        if (mergeReferenceEntryMap(references, record?.references, MAX_MERGED_REFERENCES)) {
            truncated = true;
        }
        if (mergeReferenceEntryMap(citations, record?.citations, MAX_MERGED_REFERENCES)) {
            truncated = true;
        }
    }
    const mergedReferences = [...references.values()];
    const mergedCitations = [...citations.values()];
    const hasEdges = mergedReferences.length > 0 || mergedCitations.length > 0;
    return {
        status: hasEdges ? 'fetched' : 'unindexed',
        paperID: hasEdges ? paperID : '',
        references: mergedReferences,
        citations: mergedCitations,
        ...(focusAbstract ? { focusAbstract } : {}),
        ...(focusVenue ? { focusVenue } : {}),
        ...(focusCitationCount !== null ? { focusCitationCount } : {}),
        ...(focusReferencedWorks.length ? { focusReferencedWorks } : {}),
        ...(focusSources.length ? { sources: normalizedSources(focusSources) } : {}),
        truncated,
        fetchedAt,
    };
}

function recordWithProvider(record, providerID) {
    const tag = entry => ({
        ...entry,
        sources: normalizedSources([
            ...(Array.isArray(entry?.sources) ? entry.sources : []),
            providerID,
        ]),
    });
    const fetched = record?.status === 'fetched';
    const references = fetched && Array.isArray(record?.references)
        ? record.references.map(tag)
        : [];
    const citations = fetched && Array.isArray(record?.citations)
        ? record.citations.map(tag)
        : [];
    const focusAbstract = boundedString(record?.focusAbstract || record?.abstract || '', 4_000);
    const focusVenue = boundedString(record?.focusVenue || record?.venue || '', 256);
    const focusCitationCount = Number.isSafeInteger(record?.focusCitationCount)
        ? record.focusCitationCount
        : null;
    return {
        status: fetched ? 'fetched' : 'unindexed',
        paperID: fetched
            ? boundedString(record?.paperID, 4_096)
            : '',
        references,
        ...(citations.length ? { citations } : {}),
        ...(focusAbstract ? { focusAbstract } : {}),
        ...(focusVenue ? { focusVenue } : {}),
        ...(focusCitationCount !== null ? { focusCitationCount } : {}),
        ...(Array.isArray(record?.focusReferencedWorks) && record.focusReferencedWorks.length
            ? { focusReferencedWorks: record.focusReferencedWorks }
            : {}),
        truncated: fetched && Boolean(record?.truncated),
        fetchedAt: Number.isFinite(record?.fetchedAt) ? record.fetchedAt : 0,
    };
}

function normalizedSources(values) {
    return [...new Set((Array.isArray(values) ? values : [])
        .map(value => boundedString(value, 64).trim().toLowerCase())
        .filter(value => /^[a-z][a-z0-9-]{0,63}$/.test(value)))]
        .sort();
}

function normalizedAuthors(values) {
    return (Array.isArray(values) ? values : []).slice(0, 100)
        .map(value => boundedString(value, 512))
        .filter(Boolean);
}

function normalizedYear(value) {
    const year = Number(value);
    return Number.isSafeInteger(year) && year >= 0 && year <= 9_999 ? year : 0;
}

function providerSupports(provider, paper) {
    try {
        return Boolean(provider.client.supports(paper));
    }
    catch {
        return false;
    }
}

function providerCacheScope(provider, papers, focus) {
    if (typeof provider?.client?.cacheScopeIdentifiers !== 'function') return [];
    const values = provider.client.cacheScopeIdentifiers(papers, focus);
    return Array.isArray(values) ? values : [];
}

function requestWarningCode(error) {
    return error?.status === 429 ? 'rate-limited' : 'request-failed';
}

function throwIfAborted(signal) {
    if (signal?.aborted) throw abortReason(signal);
}

function abortReason(signal, fallback = null) {
    if (signal?.reason instanceof Error) return signal.reason;
    if (fallback?.name === 'AbortError') return fallback;
    const error = new Error('The operation was aborted');
    error.name = 'AbortError';
    return error;
}

function isAbortError(error) {
    return error?.name === 'AbortError';
}

function emitProgress(onProgress, snapshot) {
    try {
        onProgress(snapshot);
    }
    catch {
        // Presentation callbacks cannot invalidate a successful refresh.
    }
}

async function waitForPromise(promise, signal) {
    throwIfAborted(signal);
    if (!signal) return promise;
    let relayAbort;
    const aborted = new Promise((_, reject) => {
        relayAbort = () => reject(abortReason(signal));
        signal.addEventListener('abort', relayAbort, { once: true });
    });
    try {
        return await Promise.race([promise, aborted]);
    }
    finally {
        signal.removeEventListener('abort', relayAbort);
    }
}

function deferToNextTask(signal) {
    throwIfAborted(signal);
    return new Promise((resolve, reject) => {
        let settled = false;
        const finish = callback => {
            if (settled) return;
            settled = true;
            clearTimeout(timeoutID);
            signal?.removeEventListener('abort', handleAbort);
            callback();
        };
        const handleAbort = () => finish(() => reject(abortReason(signal)));
        const timeoutID = setTimeout(() => finish(resolve), 0);
        signal?.addEventListener('abort', handleAbort, { once: true });
    });
}

function sameItemID(left, right) {
    return left !== null
        && left !== undefined
        && right !== null
        && right !== undefined
        && String(left) === String(right);
}

function boundedString(value, maximum) {
    return typeof value === 'string' ? value.slice(0, maximum).trim() : '';
}

function boundedInteger(value, minimum, maximum, fallback) {
    return Number.isSafeInteger(value)
        ? Math.max(minimum, Math.min(value, maximum))
        : fallback;
}
