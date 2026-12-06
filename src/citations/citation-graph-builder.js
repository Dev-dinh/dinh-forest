import {
    normalizeArxivID,
    normalizeDOI,
    normalizeISBN,
    normalizeOpenAlexID,
} from './citation-identifiers.js';

export function citationPaperNodeID(paper) {
    const libraryID = String(paper?.libraryID ?? '');
    const key = String(paper?.key ?? '');
    if (!libraryID || !key) {
        throw new TypeError('Citation papers require a library ID and item key');
    }
    return `${libraryID}:${key}`;
}

export function buildCitationGraph({
    papers,
    records = new Map(),
    selectedItemID = null,
    warnings = [],
    includeExternal = false,
    focusNodeID = null,
    focusNodeIDs = [],
    expandedNodeIDs = [],
    maxExternalNodes = 100,
}) {
    if (!Array.isArray(papers)) {
        throw new TypeError('Citation graph papers are required');
    }
    const recordMap = records instanceof Map
        ? records
        : new Map(Object.entries(records || {}));
    const seedSet = new Set(
        (Array.isArray(focusNodeIDs) ? focusNodeIDs : [])
            .map(id => String(id || '').trim())
            .filter(Boolean)
    );
    if (focusNodeID) seedSet.add(String(focusNodeID));
    const expandedSet = new Set(
        (Array.isArray(expandedNodeIDs) ? expandedNodeIDs : [])
            .map(id => String(id || '').trim())
            .filter(Boolean)
    );
    const hasExplicitMultiSeed = Array.isArray(focusNodeIDs) && focusNodeIDs.length > 0;
    const nodes = papers.map(paper => {
        const id = paper.id || citationPaperNodeID(paper);
        const rec = recordMap.get(id);
        const openAlexID = normalizedIdentifier(rec?.openAlexID || paper?.openAlexID || '');
        const referencedWorks = Array.isArray(rec?.focusReferencedWorks)
            ? rec.focusReferencedWorks
            : (Array.isArray(paper?.referencedWorks) ? paper.referencedWorks : []);
        return {
            ...paper,
            id,
            paperID: normalizedIdentifier(rec?.paperID || paper?.paperID),
            ...(openAlexID ? { openAlexID } : {}),
            ...(referencedWorks.length ? { referencedWorks } : {}),
            ...(rec?.focusAbstract && !paper.abstract ? { abstract: rec.focusAbstract } : {}),
            ...(rec?.focusVenue && !paper.venue ? { venue: rec.focusVenue } : {}),
            ...(Number.isSafeInteger(rec?.focusCitationCount) && (paper.citationCount === undefined || paper.citationCount === null)
                ? { citationCount: rec.focusCitationCount }
                : {}),
            ...(Array.isArray(rec?.sources) && rec.sources.length ? { sources: rec.sources } : {}),
            ...(seedSet.has(id) && (hasExplicitMultiSeed || seedSet.size > 1) ? { isSeed: true } : {}),
            ...(expandedSet.has(id) ? { expanded: true } : {}),
            inDegree: 0,
            outDegree: 0,
            degree: 0,
        };
    });
    const graphWarnings = [...(Array.isArray(warnings) ? warnings : [])];
    const indexes = {
        doi: createUniqueIndex(nodes, node => normalizeDOI(node.doi)),
        arxivID: createUniqueIndex(nodes, node => normalizeArxivID(node.arxivID)),
        isbn: createUniqueIndex(nodes, node => normalizeISBN(node.isbn)),
        openAlexID: createUniqueIndex(nodes, node => normalizeOpenAlexID(node.openAlexID).toLowerCase()),
        titleMeta: createLocalTitleIndex(nodes),
    };
    appendAmbiguityWarnings(graphWarnings, { doi: indexes.doi, arxivID: indexes.arxivID });
    const byID = new Map(nodes.map(node => [node.id, node]));
    const edgeByKey = new Map();
    const edges = [];
    const addDirectedEdge = (source, target, sources, { crossEdge = false } = {}) => {
        if (!source || !target || source.id === target.id) return;
        const edgeKey = `${source.id}\u0000${target.id}`;
        const existing = edgeByKey.get(edgeKey);
        if (existing) {
            appendEdgeSources(existing, sources);
            return;
        }
        const edge = { source: source.id, target: target.id };
        appendEdgeSources(edge, sources);
        if (crossEdge) edge.crossEdge = true;
        edgeByKey.set(edgeKey, edge);
        source.outDegree++;
        target.inDegree++;
        edges.push(edge);
    };
    for (const source of nodes) {
        const record = recordMap.get(source.id);
        for (const reference of Array.isArray(record?.references)
            ? record.references
            : []) {
            const targetID = matchReference(reference, indexes);
            if (!targetID || targetID === source.id) continue;
            const targetNode = byID.get(targetID);
            if (Array.isArray(reference?.sources) && reference.sources.length) {
                const existingSrc = Array.isArray(targetNode.sources) ? targetNode.sources : [];
                targetNode.sources = [...new Set([...existingSrc, ...reference.sources])];
            }
            if (Number.isSafeInteger(reference?.inTextCount) && reference.inTextCount > (targetNode.inTextCount || 0)) {
                targetNode.inTextCount = reference.inTextCount;
            }
            addDirectedEdge(source, targetNode, reference?.sources);
        }
        for (const citation of Array.isArray(record?.citations)
            ? record.citations
            : []) {
            const citingID = matchReference(citation, indexes);
            if (!citingID || citingID === source.id) continue;
            addDirectedEdge(byID.get(citingID), source, citation?.sources);
        }
    }
    if (includeExternal && maxExternalNodes > 0) {
        const activeSeeds = [...seedSet]
            .map(id => byID.get(id))
            .filter(Boolean);
        if (!activeSeeds.length) {
            const fallbackSeed = nodes.find(n => sameItemID(n.itemID, selectedItemID));
            if (fallbackSeed) activeSeeds.push(fallbackSeed);
        }
        const externalByID = new Map();
        const externalByAltKey = new Map();
        const findExistingExternal = entry => {
            const keys = externalLookupKeys(entry);
            for (const k of keys) {
                const hit = externalByAltKey.get(k);
                if (hit) return hit;
            }
            const extID = externalNodeID(entry);
            return extID ? (externalByID.get(extID) || byID.get(extID) || null) : null;
        };
        const totalBudget = (activeSeeds.length > 1 && maxExternalNodes >= 50)
            ? Math.max(maxExternalNodes, Math.min(320, activeSeeds.length * 80))
            : maxExternalNodes;
        const perSeedCap = activeSeeds.length > 1
            ? Math.max(40, Math.floor(totalBudget / activeSeeds.length))
            : totalBudget;

        // Multi-seed pre-pass: detect external keys appearing under >= 2 active seeds so
        // shared thesis references & shared cited-by are always prioritized before slicing.
        const sharedExternalKeys = new Set();
        if (activeSeeds.length > 1) {
            const seedsPerExtKey = new Map();
            for (const focus of activeSeeds) {
                const focusRecord = recordMap.get(focus.id);
                if (!focusRecord) continue;
                const seenInFocus = new Set();
                for (const list of [focusRecord.references, focusRecord.citations]) {
                    for (const entry of Array.isArray(list) ? list : []) {
                        if (matchReference(entry, indexes)) continue;
                        for (const key of externalLookupKeys(entry)) {
                            if (seenInFocus.has(key)) continue;
                            seenInFocus.add(key);
                            let set = seedsPerExtKey.get(key);
                            if (!set) {
                                set = new Set();
                                seedsPerExtKey.set(key, set);
                            }
                            set.add(focus.id);
                            if (set.size >= 2) sharedExternalKeys.add(key);
                        }
                    }
                }
            }
        }

        for (const focus of activeSeeds) {
            const focusRecord = recordMap.get(focus.id);
            if (!focusRecord) continue;
            const isSharedCandidate = item => externalLookupKeys(item).some(k => sharedExternalKeys.has(k));
            const rank = item => (
                (isSharedCandidate(item) ? 100_000_000 : 0)
                + (Array.isArray(item?.sources) ? item.sources.length : 0) * 1_000_000
                + (Number.isSafeInteger(item?.citationCount) ? item.citationCount : 0)
            );
            const unmatchedRefs = (Array.isArray(focusRecord.references) ? focusRecord.references : [])
                .filter(ref => !matchReference(ref, indexes) && (ref?.title || ref?.doi || ref?.isbn || ref?.arxivID))
                .sort((a, b) => rank(b) - rank(a));
            const unmatchedCites = (Array.isArray(focusRecord.citations) ? focusRecord.citations : [])
                .filter(cite => !matchReference(cite, indexes) && (cite?.title || cite?.doi || cite?.isbn || cite?.arxivID))
                .sort((a, b) => rank(b) - rank(a));
            const refCap = Math.min(unmatchedRefs.length, Math.max(Math.floor(perSeedCap / 2), perSeedCap - Math.min(unmatchedCites.length, Math.floor(perSeedCap / 2))));
            const citeCap = Math.min(unmatchedCites.length, perSeedCap - refCap);
            const upsertExternalNode = (entry, relation) => {
                let extNode = findExistingExternal(entry);
                const extID = externalNodeID(entry);
                if (!extNode) {
                    if (!extID) return null;
                    const oaID = normalizedIdentifier(entry?.openAlexID || (String(entry?.paperID || '').startsWith('w') ? entry.paperID : ''));
                    const refWorks = Array.isArray(entry?.referencedWorks) ? [...entry.referencedWorks] : [];
                    const isbn = normalizedISBN(entry?.isbn || entry?.identifiers?.isbn);
                    extNode = {
                        id: extID,
                        itemID: null,
                        local: false,
                        external: true,
                        title: String(entry?.title || entry?.doi || isbn || entry?.arxivID || '').trim() || 'Untitled paper',
                        authors: Array.isArray(entry?.authors) ? entry.authors : [],
                        year: Number(entry?.year) || 0,
                        doi: normalizedIdentifier(entry?.doi || entry?.identifiers?.doi),
                        arxivID: normalizedIdentifier(entry?.arxivID || entry?.identifiers?.arxivID),
                        ...(isbn ? { isbn } : {}),
                        ...(entry?.itemType ? { itemType: entry.itemType } : {}),
                        ...(Number.isSafeInteger(entry?.inTextCount) && entry.inTextCount > 0 ? { inTextCount: entry.inTextCount } : {}),
                        paperID: normalizedIdentifier(entry?.paperID),
                        ...(oaID ? { openAlexID: oaID } : {}),
                        ...(refWorks.length ? { referencedWorks: refWorks } : {}),
                        venue: String(entry?.venue || '').trim(),
                        abstract: String(entry?.abstract || '').trim(),
                        pdfURL: String(entry?.pdfURL || entry?.identifiers?.pdfURL || '').trim(),
                        citationCount: Number.isSafeInteger(entry?.citationCount) ? entry.citationCount : null,
                        sources: Array.isArray(entry?.sources) ? [...entry.sources] : [],
                        relation,
                        inDegree: 0,
                        outDegree: 0,
                        degree: 0,
                    };
                    externalByID.set(extID, extNode);
                    nodes.push(extNode);
                    byID.set(extID, extNode);
                }
                else {
                    if (extNode.relation !== relation) extNode.relation = 'both';
                    extNode.abstract ||= String(entry?.abstract || '').trim();
                    extNode.venue ||= String(entry?.venue || '').trim();
                    extNode.pdfURL ||= String(entry?.pdfURL || entry?.identifiers?.pdfURL || '').trim();
                    const entryISBN = normalizedISBN(entry?.isbn || entry?.identifiers?.isbn);
                    if (entryISBN && !extNode.isbn) extNode.isbn = entryISBN;
                    const entryDOI = normalizedIdentifier(entry?.doi || entry?.identifiers?.doi);
                    if (entryDOI && !extNode.doi) extNode.doi = entryDOI;
                    if (entry?.itemType && !extNode.itemType) extNode.itemType = entry.itemType;
                    if (Number.isSafeInteger(entry?.inTextCount) && entry.inTextCount > (extNode.inTextCount || 0)) {
                        extNode.inTextCount = entry.inTextCount;
                    }
                    if (Number.isSafeInteger(entry?.citationCount)
                        && (extNode.citationCount === null || entry.citationCount > extNode.citationCount)) {
                        extNode.citationCount = entry.citationCount;
                    }
                    if (Array.isArray(entry?.referencedWorks) && entry.referencedWorks.length && !extNode.referencedWorks?.length) {
                        extNode.referencedWorks = [...entry.referencedWorks];
                    }
                    if (Array.isArray(entry?.sources)) {
                        extNode.sources = [...new Set([...(extNode.sources || []), ...entry.sources])];
                    }
                }
                for (const key of externalLookupKeys(entry)) {
                    if (!externalByAltKey.has(key)) externalByAltKey.set(key, extNode);
                }
                return extNode;
            };
            for (const ref of unmatchedRefs.slice(0, refCap)) {
                const extNode = upsertExternalNode(ref, 'reference');
                if (extNode) addDirectedEdge(focus, extNode, ref?.sources);
            }
            for (const cite of unmatchedCites.slice(0, citeCap)) {
                const extNode = upsertExternalNode(cite, 'cited-by');
                if (extNode) addDirectedEdge(extNode, focus, cite?.sources);
            }
        }
        // Check expanded non-seed nodes present in recordMap
        for (const expID of expandedSet) {
            if (seedSet.has(expID)) continue;
            const expNode = byID.get(expID);
            const expRec = expNode ? recordMap.get(expID) : null;
            if (!expNode || !expRec) continue;
            for (const ref of (expRec.references || []).slice(0, 25)) {
                const existingTarget = matchReference(ref, indexes);
                const target = existingTarget ? byID.get(existingTarget) : upsertFromExpanded(ref, 'reference');
                if (target && target.id !== expNode.id) addDirectedEdge(expNode, target, ref?.sources);
            }
            for (const cite of (expRec.citations || []).slice(0, 25)) {
                const existingSource = matchReference(cite, indexes);
                const sourceNode = existingSource ? byID.get(existingSource) : upsertFromExpanded(cite, 'cited-by');
                if (sourceNode && sourceNode.id !== expNode.id) addDirectedEdge(sourceNode, expNode, cite?.sources);
            }
            function upsertFromExpanded(entry, relation) {
                const extID = externalNodeID(entry);
                if (!extID) return null;
                let n = byID.get(extID);
                if (!n) {
                    n = {
                        id: extID,
                        itemID: null,
                        local: false,
                        external: true,
                        title: String(entry?.title || entry?.doi || entry?.arxivID || '').trim() || 'Untitled paper',
                        authors: Array.isArray(entry?.authors) ? entry.authors : [],
                        year: Number(entry?.year) || 0,
                        doi: normalizedIdentifier(entry?.doi),
                        arxivID: normalizedIdentifier(entry?.arxivID),
                        paperID: normalizedIdentifier(entry?.paperID),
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
                    nodes.push(n);
                    byID.set(extID, n);
                }
                return n;
            }
        }
    }

    // Cross-edges between any two nodes in the graph via referencedWorks (OpenAlex IDs / paperIDs)
    computeCrossEdges({ nodes, edges, byID, addDirectedEdge, seedSet });

    // Multi-seed overlap tagging
    if (seedSet.size > 1 || hasExplicitMultiSeed) {
        annotateSeedOverlaps(nodes, edges, seedSet);
    }

    for (const node of nodes) node.degree = node.inDegree + node.outDegree;
    edges.sort((left, right) => (
        left.source.localeCompare(right.source)
        || left.target.localeCompare(right.target)
    ));
    const localNodes = nodes.filter(node => !node.external);
    const missingIdentifiers = localNodes.filter(node => (
        !node.doi && !node.arxivID
    )).length;
    if (missingIdentifiers) {
        graphWarnings.push({
            code: 'missing-identifiers',
            count: missingIdentifiers,
        });
    }
    const unresolvedPapers = localNodes.filter(node => (
        recordMap.get(node.id)?.status === 'unindexed'
    )).length;
    if (unresolvedPapers) {
        graphWarnings.push({
            code: 'unresolved-papers',
            count: unresolvedPapers,
        });
    }
    const selectedExists = nodes.some(node => sameItemID(
        node.itemID,
        selectedItemID
    ));
    return {
        nodes,
        edges,
        selectedItemID: selectedExists ? selectedItemID : null,
        warnings: graphWarnings,
    };
}

export function computeCrossEdges({ nodes, edges, byID, addDirectedEdge, seedSet = new Set() }) {
    const byOpenAlexID = new Map();
    for (const node of nodes) {
        const candidates = [node.openAlexID, node.paperID]
            .map(v => String(v || '').trim().toLowerCase())
            .filter(v => /^w\d+$/u.test(v));
        for (const oid of candidates) {
            if (!byOpenAlexID.has(oid)) byOpenAlexID.set(oid, node);
        }
    }
    for (const node of nodes) {
        if (!Array.isArray(node.referencedWorks) || !node.referencedWorks.length) continue;
        for (const rawRefID of node.referencedWorks) {
            const refID = String(rawRefID || '').trim().toLowerCase().replace(/^https?:\/\/openalex\.org\//u, '');
            const target = byOpenAlexID.get(refID);
            if (!target || target.id === node.id) continue;
            const touchesSeed = seedSet.has(node.id) || seedSet.has(target.id);
            if (typeof addDirectedEdge === 'function') {
                addDirectedEdge(node, target, ['openalex'], { crossEdge: !touchesSeed });
            }
            else if (edges && !edges.some(e => e.source === node.id && e.target === target.id)) {
                const edge = { source: node.id, target: target.id, sources: ['openalex'] };
                if (!touchesSeed) edge.crossEdge = true;
                edges.push(edge);
            }
        }
    }
}

export function annotateSeedOverlaps(nodes, edges, seedIDs) {
    const seedSet = seedIDs instanceof Set ? seedIDs : new Set(seedIDs);
    const refByNode = new Map();
    const citedByNode = new Map();
    for (const edge of edges) {
        if (seedSet.has(edge.source) && !seedSet.has(edge.target)) {
            let set = refByNode.get(edge.target);
            if (!set) {
                set = new Set();
                refByNode.set(edge.target, set);
            }
            set.add(edge.source);
        }
        if (seedSet.has(edge.target) && !seedSet.has(edge.source)) {
            let set = citedByNode.get(edge.source);
            if (!set) {
                set = new Set();
                citedByNode.set(edge.source, set);
            }
            set.add(edge.target);
        }
    }
    for (const node of nodes) {
        if (seedSet.has(node.id)) {
            node.isSeed = true;
            delete node.overlapKind;
            delete node.overlapKinds;
            continue;
        }
        const refSeeds = refByNode.get(node.id);
        const citeSeeds = citedByNode.get(node.id);
        const union = new Set([...(refSeeds || []), ...(citeSeeds || [])]);
        if (union.size) {
            node.refBySeedIDs = refSeeds ? [...refSeeds] : [];
            node.citesSeedIDs = citeSeeds ? [...citeSeeds] : [];
            node.connectedSeedIDs = [...union];
            node.seedOverlapCount = union.size;
            const kinds = [];
            if (refSeeds?.size >= 1 && citeSeeds?.size >= 1 && union.size >= 2) {
                kinds.push('bridge');
            }
            if (refSeeds?.size >= 2) {
                kinds.push('shared-reference');
            }
            if (citeSeeds?.size >= 2) {
                kinds.push('shared-cited-by');
            }
            if (kinds.length) {
                node.overlapKind = kinds[0];
                node.overlapKinds = kinds;
            }
            else {
                delete node.overlapKind;
                delete node.overlapKinds;
            }
        }
        else {
            delete node.refBySeedIDs;
            delete node.citesSeedIDs;
            delete node.connectedSeedIDs;
            delete node.seedOverlapCount;
            delete node.overlapKind;
            delete node.overlapKinds;
        }
    }
}

function externalNodeID(entry) {
    const doi = normalizeDOI(entry?.doi || entry?.identifiers?.doi);
    if (doi) return `ext:doi:${doi}`;
    const isbn = normalizeISBN(entry?.isbn || entry?.identifiers?.isbn);
    if (isbn) return `ext:isbn:${isbn}`;
    const arxiv = normalizeArxivID(entry?.arxivID || entry?.identifiers?.arxivID);
    if (arxiv) return `ext:arxiv:${arxiv}`;
    const paperID = normalizedIdentifier(entry?.paperID);
    if (paperID) return `ext:id:${paperID}`;
    const normTitle = normalizeTitleForMatch(entry?.title || '');
    if (!normTitle) return '';
    return `ext:t:${normTitle.replace(/\s+/gu, '-').slice(0, 64)}:${Number(entry?.year) || 0}`;
}

function externalLookupKeys(entry) {
    const keys = [];
    const doi = normalizeDOI(entry?.doi || entry?.identifiers?.doi);
    if (doi) keys.push(`doi:${doi}`);
    const isbn = normalizeISBN(entry?.isbn || entry?.identifiers?.isbn);
    if (isbn) keys.push(`isbn:${isbn}`);
    const arxiv = normalizeArxivID(entry?.arxivID || entry?.identifiers?.arxivID);
    if (arxiv) keys.push(`arxiv:${arxiv}`);
    const normTitle = normalizeTitleForMatch(entry?.title || '');
    const year = Number(entry?.year) || 0;
    if (normTitle.length >= 12) keys.push(`ty:${normTitle}:${year}`);
    return keys;
}

function normalizedISBN(value) {
    return normalizeISBN(value) || String(value || '').replace(/[^0-9Xx]/gu, '').toUpperCase();
}

const TITLE_STOP_WORDS = new Set([
    'the', 'and', 'for', 'from', 'with', 'that', 'this', 'are', 'was',
    'were', 'have', 'has', 'its', 'our', 'their', 'into', 'onto', 'upon',
    'about',
]);

const SURNAME_PARTICLES = new Set([
    'de', 'del', 'della', 'di', 'da', 'van', 'von', 'der', 'den',
    'le', 'la', 'du', 'st', 'mc', 'mac', 'ben', 'al',
]);

function normalizeTitleForMatch(value) {
    return String(value || '')
        .replace(/<[^>]+>/gu, ' ')
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

function titleBeforeSubtitle(value) {
    return String(value || '')
        .replace(/<[^>]+>/gu, ' ')
        .split(/[:—–]/u)[0];
}

function titleTokenSet(normTitle) {
    return new Set(
        String(normTitle || '')
            .split(/\s+/u)
            .filter(tok => tok.length >= 3 && !TITLE_STOP_WORDS.has(tok))
    );
}

function jaccardSimilarity(left, right) {
    if (!left.size || !right.size) return 0;
    let hits = 0;
    for (const token of left) {
        if (right.has(token)) hits++;
    }
    if (!hits) return 0;
    return hits / (left.size + right.size - hits);
}

function extractSurnameVariants(authors) {
    if (!Array.isArray(authors) || !authors.length) return [];
    const first = authors[0];
    const variants = [];
    const pushVariant = raw => {
        const cleaned = normalizeTitleForMatch(raw);
        if (cleaned && !variants.includes(cleaned)) variants.push(cleaned);
    };
    if (typeof first === 'object' && first !== null && first.lastName) {
        const last = String(first.lastName || '').trim();
        pushVariant(last);
        const parts = last.split(/\s+/u).filter(Boolean);
        if (parts.length > 1) pushVariant(parts.at(-1));
        return variants;
    }
    const rawStr = typeof first === 'string'
        ? first
        : (first?.name || '');
    const cleaned = String(rawStr || '').trim();
    if (!cleaned) return [];
    if (cleaned.includes(',')) {
        const surnamePart = cleaned.split(',')[0].trim();
        pushVariant(surnamePart);
        const parts = surnamePart.split(/\s+/u).filter(Boolean);
        if (parts.length > 1) pushVariant(parts.at(-1));
        return variants;
    }
    const parts = cleaned.split(/\s+/u).filter(Boolean);
    if (!parts.length) return [];
    const lastToken = parts.at(-1);
    pushVariant(lastToken);
    if (parts.length >= 2) {
        const prevNormalized = normalizeTitleForMatch(parts.at(-2));
        if (SURNAME_PARTICLES.has(prevNormalized)) {
            pushVariant(`${parts.at(-2)} ${lastToken}`);
        }
    }
    return variants;
}

function selectPreferredDuplicate(candidates) {
    if (!Array.isArray(candidates) || !candidates.length) return null;
    if (candidates.length === 1) return candidates[0];
    const withMarkdown = candidates.filter(n => Boolean(n?.hasMarkdown));
    if (withMarkdown.length === 1) return withMarkdown[0];
    const pool = withMarkdown.length > 1 ? withMarkdown : candidates;
    const withPDF = pool.filter(n => (
        Boolean(n?.hasPDF) || (Array.isArray(n?.attachmentIDs) && n.attachmentIDs.length > 0)
    ));
    if (withPDF.length === 1) return withPDF[0];
    const basePool = withPDF.length > 1 ? withPDF : pool;
    const titles = new Set(basePool.map(n => normalizeTitleForMatch(n?.title || '')).filter(Boolean));
    if (titles.size === 1) {
        const score = n => (n.hasMarkdown ? 100 : 0)
            + ((n.hasPDF || (Array.isArray(n.attachmentIDs) && n.attachmentIDs.length > 0)) ? 50 : 0)
            + (Array.isArray(n.attachmentIDs) ? Math.min(n.attachmentIDs.length, 5) * 5 : 0)
            + (n.abstract ? 3 : 0)
            + (Array.isArray(n.authors) && n.authors.length ? 2 : 0)
            + (n.venue ? 1 : 0);
        return [...basePool].sort((a, b) => {
            const diff = score(b) - score(a);
            if (diff !== 0) return diff;
            return (Number(a.itemID) || 0) - (Number(b.itemID) || 0);
        })[0];
    }
    return null;
}

function createLocalTitleIndex(nodes) {
    const byTitleAuthorYear = new Map();
    const byTitleAuthor = new Map();
    const byExactTitle = new Map();
    const tokenEntries = [];
    const add = (map, key, node) => {
        if (!key) return;
        const list = map.get(key) || [];
        if (!list.some(item => item.id === node.id)) list.push(node);
        map.set(key, list);
    };
    for (const node of nodes) {
        if (node.external) continue;
        const normTitle = normalizeTitleForMatch(node.title);
        if (normTitle.length < 12) continue;
        const mainTitle = normalizeTitleForMatch(titleBeforeSubtitle(node.title));
        const surnames = extractSurnameVariants(node.authors);
        const year = Number(node.year) || 0;
        for (const surname of surnames) {
            if (year) {
                add(byTitleAuthorYear, `${normTitle}:${surname}:${year}`, node);
                if (mainTitle.length >= 16) add(byTitleAuthorYear, `${mainTitle}:${surname}:${year}`, node);
            }
            if (normTitle.length >= 16) {
                add(byTitleAuthor, `${normTitle}:${surname}`, node);
            }
            if (mainTitle.length >= 20) {
                add(byTitleAuthor, `${mainTitle}:${surname}`, node);
            }
        }
        if (normTitle.length >= 24) {
            add(byExactTitle, normTitle, node);
        }
        const tokens = titleTokenSet(normTitle);
        if (tokens.size >= 4) {
            tokenEntries.push({
                node,
                tokens,
                normTitle,
                surnames: new Set(surnames),
                year,
            });
        }
    }
    const toUnique = map => {
        const out = new Map();
        for (const [k, candidateNodes] of map.entries()) {
            const chosen = selectPreferredDuplicate(candidateNodes);
            if (chosen) out.set(k, chosen.id);
        }
        return out;
    };
    return {
        byTitleAuthorYear: toUnique(byTitleAuthorYear),
        byTitleAuthor: toUnique(byTitleAuthor),
        byExactTitle: toUnique(byExactTitle),
        tokenEntries,
    };
}

function appendEdgeSources(edge, values) {
    const sources = [...new Set([
        ...(Array.isArray(edge.sources) ? edge.sources : []),
        ...(Array.isArray(values) ? values : []),
    ].map(value => typeof value === 'string'
        ? value.trim().toLowerCase().slice(0, 64)
        : '').filter(value => /^[a-z][a-z0-9-]{0,63}$/.test(value)))].sort();
    if (sources.length) edge.sources = sources;
}

function createUniqueIndex(nodes, readValue) {
    const candidates = new Map();
    for (const node of nodes) {
        const value = normalizedIdentifier(readValue(node));
        if (!value) continue;
        const matches = candidates.get(value) || [];
        matches.push(node);
        candidates.set(value, matches);
    }
    const unique = new Map();
    const ambiguous = new Map();
    for (const [value, matches] of candidates) {
        const preferred = selectPreferredDuplicate(matches);
        if (preferred) unique.set(value, preferred.id);
        else ambiguous.set(value, matches.map(m => m.id));
    }
    return { unique, ambiguous };
}

function appendAmbiguityWarnings(warnings, indexes) {
    for (const [identifierType, index] of Object.entries(indexes)) {
        for (const matches of index.ambiguous.values()) {
            warnings.push({
                code: 'ambiguous-identifier',
                identifierType,
                count: matches.length,
            });
        }
    }
}

function matchReference(reference, indexes) {
    const refDOI = normalizeDOI(reference?.doi || reference?.identifiers?.doi);
    const refArxiv = normalizeArxivID(reference?.arxivID || reference?.identifiers?.arxivID);
    const refISBN = normalizedISBN(reference?.isbn || reference?.identifiers?.isbn);
    const refOA = normalizeOpenAlexID(reference?.openAlexID || reference?.identifiers?.openAlexID).toLowerCase();
    for (const [identifierType, value] of [
        ['doi', refDOI],
        ['arxivID', refArxiv],
        ['isbn', refISBN],
        ['openAlexID', refOA],
    ]) {
        if (!value) continue;
        const idx = indexes[identifierType];
        if (!idx) continue;
        const targetID = idx.unique.get(normalizedIdentifier(value));
        if (targetID) return targetID;
    }
    if (indexes.titleMeta) {
        const normTitle = normalizeTitleForMatch(reference?.title);
        if (normTitle.length >= 12) {
            const mainTitle = normalizeTitleForMatch(titleBeforeSubtitle(reference?.title));
            const surnames = extractSurnameVariants(reference?.authors);
            const year = Number(reference?.year) || 0;
            if (surnames.length && year) {
                for (const y of [year, year - 1, year + 1]) {
                    for (const surname of surnames) {
                        const hit = indexes.titleMeta.byTitleAuthorYear.get(`${normTitle}:${surname}:${y}`)
                            || (mainTitle.length >= 16 ? indexes.titleMeta.byTitleAuthorYear.get(`${mainTitle}:${surname}:${y}`) : null);
                        if (hit) return hit;
                    }
                }
            }
            // Tier 2: working paper vs published year difference with exact title+author
            if (surnames.length && normTitle.length >= 16) {
                for (const surname of surnames) {
                    const hit = indexes.titleMeta.byTitleAuthor?.get(`${normTitle}:${surname}`)
                        || (mainTitle.length >= 20 ? indexes.titleMeta.byTitleAuthor?.get(`${mainTitle}:${surname}`) : null);
                    if (hit) return hit;
                }
            }
            // Tier 3: distinctive title-only match (missing author or year on one side)
            if (normTitle.length >= 24 && indexes.titleMeta.byExactTitle) {
                const hit = indexes.titleMeta.byExactTitle.get(normTitle);
                if (hit) return hit;
            }
            // Tier 4: high-overlap token similarity
            const refTokens = titleTokenSet(normTitle);
            if (refTokens.size >= 4 && Array.isArray(indexes.titleMeta.tokenEntries)) {
                const refSurnames = new Set(surnames);
                const matches = [];
                for (const entry of indexes.titleMeta.tokenEntries) {
                    let intersection = 0;
                    for (const tok of refTokens) {
                        if (entry.tokens.has(tok)) intersection++;
                    }
                    if (!intersection) continue;
                    const union = refTokens.size + entry.tokens.size - intersection;
                    const jaccard = intersection / union;
                    const minSize = Math.min(refTokens.size, entry.tokens.size);
                    const containment = intersection / minSize;
                    if (jaccard < 0.85 && !(minSize >= 5 && containment >= 0.9)) continue;
                    const surnameOverlap = refSurnames.size > 0
                        && [...refSurnames].some(s => entry.surnames.has(s));
                    const yearClose = year > 0 && entry.year > 0 && Math.abs(year - entry.year) <= 4;
                    if (surnameOverlap || yearClose || jaccard >= 0.92) {
                        matches.push(entry.node);
                    }
                }
                if (matches.length) {
                    const preferred = selectPreferredDuplicate(matches);
                    if (preferred) return preferred.id;
                }
            }
        }
    }
    return null;
}

function normalizedIdentifier(value) {
    return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function sameItemID(left, right) {
    return left !== null
        && left !== undefined
        && right !== null
        && right !== undefined
        && String(left) === String(right);
}
