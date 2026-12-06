import { extractISBNFromText, normalizeArxivID, normalizeDOI, normalizeISBN, normalizeOpenAlexID } from './citation-identifiers.js';
import { createBookISBNResolver, isBookLikeReference } from './book-isbn-resolver.js';
import { CrossrefClient } from './crossref-client.js';
import { analyzeMarkdownCitations } from '../markdown/markdown-citations.js';

const MAX_ITEMS_PER_TAB = 200;
const STAGE2_TITLE_ENRICH_LIMIT = 120;
const STAGE2_CONCURRENCY = 3;

export function createPaperReferencesService({
    crossrefClient = null,
    openAlexClient = null,
    semanticScholarClient = null,
    scopusClient = null,
    bookISBNResolver = null,
    persistentCache = null,
    fetch = globalThis.fetch?.bind(globalThis),
    getScopusApiKey = () => '',
    getScopusInstToken = () => '',
    getOpenAlexApiKey = () => '',
    getOpenAlexEmail = () => '',
    getS2ApiKey = () => '',
    now = Date.now,
} = {}) {
    const cache = new Map();
    const itemKeyIndex = new Map();
    const resolvedCrossref = crossrefClient
        || (typeof fetch === 'function' ? new CrossrefClient({ fetch, now, maxRetryAttempts: 1, requestTimeoutMs: 6_000 }) : null);
    const resolvedBookResolver = bookISBNResolver
        || (typeof fetch === 'function' ? createBookISBNResolver({ fetch, crossrefClient: resolvedCrossref }) : null);

    async function fetchCrossrefReferences({ doi, title, year, signal }) {
        if (!resolvedCrossref) return [];
        const res = await resolvedCrossref.fetchReferences({ doi, title, year, signal });
        return Array.isArray(res?.references) ? res.references : [];
    }

    async function hydrateFromCache({
        itemID = null,
        doi = '',
        arxivID = '',
        title = '',
    } = {}) {
        const normalizedDOI = normalizeDOI(doi);
        const normalizedArxiv = normalizeArxivID(arxivID);
        const cleanTitle = cleanStr(title);
        const cacheKey = `${itemID || ''}|${normalizedDOI}|${normalizedArxiv}|${normalizeTitleKey(cleanTitle)}`;
        if (itemID) itemKeyIndex.set(String(itemID), cacheKey);
        if (cache.has(cacheKey)) return cache.get(cacheKey);
        if (typeof persistentCache?.read !== 'function') return null;
        const diskEntry = await persistentCache.read(cacheKey).catch(() => null);
        if (diskEntry && Array.isArray(diskEntry.references)) {
            cache.set(cacheKey, diskEntry);
            return diskEntry;
        }
        return null;
    }

    async function loadPaperCitations({
        itemID = null,
        doi = '',
        arxivID = '',
        title = '',
        authors = [],
        year = 0,
        markdown = '',
        forceRefresh = false,
        signal,
    } = {}) {
        const normalizedDOI = normalizeDOI(doi);
        const normalizedArxiv = normalizeArxivID(arxivID);
        const cleanTitle = cleanStr(title);
        const cacheKey = `${itemID || ''}|${normalizedDOI}|${normalizedArxiv}|${normalizeTitleKey(cleanTitle)}`;
        if (itemID) itemKeyIndex.set(String(itemID), cacheKey);
        if (!forceRefresh && cache.has(cacheKey)) {
            return cache.get(cacheKey);
        }
        if (!forceRefresh && typeof persistentCache?.read === 'function') {
            const diskEntry = await persistentCache.read(cacheKey).catch(() => null);
            if (diskEntry && Array.isArray(diskEntry.references)) {
                cache.set(cacheKey, diskEntry);
                return diskEntry;
            }
        }

        const firstAuthorSurname = extractSurname(authors?.[0]);
        const scopusApiKey = String(getScopusApiKey?.() || '').trim();
        const scopusInstToken = String(getScopusInstToken?.() || '').trim();
        const openAlexApiKey = String(getOpenAlexApiKey?.() || '').trim();
        const openAlexEmail = String(getOpenAlexEmail?.() || '').trim();
        const s2ApiKey = String(getS2ApiKey?.() || '').trim();

        const localRefs = extractLocalPDFReferences(markdown);

        const [
            crossrefSettled,
            oaRefsSettled,
            s2RefsSettled,
            scopusRefsSettled,
            oaCitedSettled,
            s2CitedSettled,
            scopusCitedSettled,
        ] = await Promise.allSettled([
            (normalizedDOI || cleanTitle.length >= 10)
                ? fetchCrossrefReferences({ doi: normalizedDOI, title: cleanTitle, year, signal })
                : Promise.resolve([]),
            openAlexClient?.fetchWorkReferences
                ? openAlexClient.fetchWorkReferences({ doi: normalizedDOI, title: cleanTitle, year, apiKey: openAlexApiKey, email: openAlexEmail, signal })
                : Promise.resolve({ references: [] }),
            (normalizedDOI || normalizedArxiv || cleanTitle.length >= 10) && semanticScholarClient?.fetchReferences
                ? semanticScholarClient.fetchReferences({ doi: normalizedDOI, arxivID: normalizedArxiv, title: cleanTitle, year, apiKey: s2ApiKey, signal })
                : Promise.resolve({ references: [] }),
            scopusApiKey && normalizedDOI && scopusClient?.fetchReferences
                ? scopusClient.fetchReferences({ doi: normalizedDOI, apiKey: scopusApiKey, instToken: scopusInstToken, signal })
                : Promise.resolve({ references: [] }),
            openAlexClient?.fetchWorkCitations
                ? openAlexClient.fetchWorkCitations({ doi: normalizedDOI, title: cleanTitle, year, apiKey: openAlexApiKey, email: openAlexEmail, signal })
                : Promise.resolve({ citations: [] }),
            (normalizedDOI || normalizedArxiv || cleanTitle.length >= 10) && semanticScholarClient?.fetchCitations
                ? semanticScholarClient.fetchCitations({ doi: normalizedDOI, arxivID: normalizedArxiv, title: cleanTitle, year, apiKey: s2ApiKey, signal })
                : Promise.resolve({ citations: [] }),
            scopusApiKey && scopusClient?.fetchCitations
                ? scopusClient.fetchCitations({
                    doi: normalizedDOI,
                    title: cleanTitle,
                    firstAuthorSurname,
                    year,
                    apiKey: scopusApiKey,
                    instToken: scopusInstToken,
                    signal,
                })
                : Promise.resolve({ citations: [] }),
        ]);

        throwIfAborted(signal);

        const refBuckets = [
            ...localRefs,
            ...(fulfilledList(crossrefSettled) || []),
            ...(oaRefsSettled.status === 'fulfilled' ? oaRefsSettled.value?.references || [] : []),
            ...(s2RefsSettled.status === 'fulfilled' ? s2RefsSettled.value?.references || [] : []),
            ...(scopusRefsSettled.status === 'fulfilled' ? scopusRefsSettled.value?.references || [] : []),
        ];

        const citedBuckets = [
            ...(oaCitedSettled.status === 'fulfilled' ? oaCitedSettled.value?.citations || [] : []),
            ...(s2CitedSettled.status === 'fulfilled' ? s2CitedSettled.value?.citations || [] : []),
            ...(scopusCitedSettled.status === 'fulfilled' ? scopusCitedSettled.value?.citations || [] : []),
        ];

        const references = mergeCitationEntries(refBuckets, { kind: 'reference' });
        const citedBy = mergeCitationEntries(citedBuckets, { kind: 'citedBy' });

        await enrichLocalOnlyReferences({
            references,
            openAlexClient,
            crossrefClient: resolvedCrossref,
            bookISBNResolver: resolvedBookResolver,
            signal,
        });

        citedBy.sort((a, b) => (b.citationCount ?? -1) - (a.citationCount ?? -1) || (b.year || 0) - (a.year || 0));

        const result = {
            references,
            citedBy,
            providers: collectProviderSummary(references, citedBy, { hasScopusKey: Boolean(scopusApiKey) }),
            pdfCoverage: computePdfCoverage(references),
            fetchedAt: now(),
        };
        cache.set(cacheKey, result);
        if (itemID) itemKeyIndex.set(String(itemID), cacheKey);
        if (typeof persistentCache?.write === 'function') {
            void persistentCache.write(cacheKey, result).catch(() => {});
        }
        return result;
    }

    async function enrichLocalOnlyReferences({
        references,
        openAlexClient,
        crossrefClient = null,
        bookISBNResolver = null,
        signal,
    }) {
        if (!Array.isArray(references) || !references.length) return;
        const pdfDOIsNeedMetadata = references.filter(entry => (
            entry.identifiers?.doi
            && entry.citationCount === null
        ));
        if (openAlexClient && pdfDOIsNeedMetadata.length && typeof openAlexClient.fetchWorksByDOIs === 'function') {
            try {
                const fetched = await openAlexClient.fetchWorksByDOIs(
                    pdfDOIsNeedMetadata.slice(0, 60).map(e => e.identifiers.doi),
                    { signal }
                );
                const byDOI = new Map(
                    (fetched || []).filter(w => w?.doi).map(w => [normalizeDOI(w.doi), w])
                );
                for (const entry of pdfDOIsNeedMetadata) {
                    const work = byDOI.get(normalizeDOI(entry.identifiers.doi));
                    if (work) applyEnrichedWork(entry, work, 'OpenAlex');
                }
            }
            catch (error) {
                if (error?.name === 'AbortError' || signal?.aborted) throw error;
            }
        }

        const pdfOnlyNoID = references.filter(entry => (
            entry.sources.includes('PDF')
            && !entry.identifiers?.doi
            && !entry.identifiers?.arxivID
            && !entry.identifiers?.isbn
            && entry.title
            && entry.title.length >= 10
        )).slice(0, STAGE2_TITLE_ENRICH_LIMIT);

        if (!pdfOnlyNoID.length) return;
        const canSearchOA = typeof openAlexClient?.searchReferences === 'function';
        const canSearchCR = typeof crossrefClient?.searchBibliographic === 'function';
        const canResolveBook = typeof bookISBNResolver?.resolveBook === 'function';
        if (!canSearchOA && !canSearchCR && !canResolveBook) return;

        let cursor = 0;
        const workers = Array.from(
            { length: Math.min(STAGE2_CONCURRENCY, pdfOnlyNoID.length) },
            async () => {
                while (cursor < pdfOnlyNoID.length) {
                    if (signal?.aborted) return;
                    const idx = cursor++;
                    const entry = pdfOnlyNoID[idx];
                    const looksLikeBook = Boolean(entry.isBook || entry.itemType === 'book' || isBookLikeReference(entry));
                    try {
                        if (looksLikeBook && canResolveBook) {
                            const book = await bookISBNResolver.resolveBook({
                                title: entry.title,
                                authors: entry.authors,
                                year: entry.year,
                                rawText: entry.rawText,
                                signal,
                            });
                            if (book && (book.isbn || book.doi)) {
                                if (book.isbn) entry.identifiers.isbn = book.isbn;
                                if (book.doi && !entry.identifiers.doi) entry.identifiers.doi = book.doi;
                                if (book.publisher && !entry.venue) entry.venue = book.publisher;
                                entry.itemType = 'book';
                                entry.isBook = true;
                                if (entry.metadata) entry.metadata.itemType = 'book';
                                if (!entry.sources.includes(book.source || 'OpenLibrary')) {
                                    entry.sources.push(book.source || 'OpenLibrary');
                                }
                            }
                        }
                        if (!entry.identifiers.doi && canSearchCR) {
                            const cr = await crossrefClient.searchBibliographic({
                                title: entry.title,
                                text: entry.rawText || entry.title,
                                year: entry.year || 0,
                                authorSearchText: (entry.authors || []).join(' '),
                                signal,
                            });
                            const crTop = cr?.candidates?.[0];
                            if (crTop && (crTop.matchConfidence === 'exact' || crTop.identifiers?.isbn)) {
                                applyEnrichedCandidate(entry, crTop, 'Crossref');
                            }
                        }
                        if (!entry.identifiers.doi && !entry.identifiers.isbn && canSearchOA) {
                            const searchRes = await openAlexClient.searchReferences({
                                text: entry.rawText || entry.title,
                                year: entry.year || 0,
                                authorSearchText: (entry.authors || []).join(' '),
                                signal,
                            });
                            const top = searchRes?.candidates?.[0];
                            if (top && top.matchConfidence === 'exact') {
                                applyEnrichedCandidate(entry, top, 'OpenAlex');
                            }
                        }
                        if (!entry.identifiers.doi && !entry.identifiers.isbn && !looksLikeBook && canResolveBook) {
                            // Final fallback for academic books lacking explicit "Press" cue in venue
                            const bookFallback = await bookISBNResolver.resolveBook({
                                title: entry.title,
                                authors: entry.authors,
                                year: entry.year,
                                rawText: entry.rawText,
                                signal,
                            });
                            if (bookFallback?.isbn) {
                                entry.identifiers.isbn = bookFallback.isbn;
                                entry.itemType = 'book';
                                entry.isBook = true;
                                if (entry.metadata) entry.metadata.itemType = 'book';
                                if (!entry.sources.includes(bookFallback.source || 'OpenLibrary')) {
                                    entry.sources.push(bookFallback.source || 'OpenLibrary');
                                }
                            }
                        }
                    }
                    catch (error) {
                        if (error?.name === 'AbortError' || signal?.aborted) throw error;
                    }
                }
            }
        );
        await Promise.allSettled(workers);
    }

    function getCachedCitations(itemID) {
        if (!itemID) return null;
        const key = itemKeyIndex.get(String(itemID));
        if (key && cache.has(key)) return cache.get(key);
        const prefix = `${itemID}|`;
        for (const [k, val] of cache.entries()) {
            if (k.startsWith(prefix)) return val;
        }
        return null;
    }

    function lookupCachedReference(itemID, reference) {
        const cached = getCachedCitations(itemID);
        if (!cached?.references?.length || !reference) return null;
        const refDOI = normalizeDOI(reference?.identifiers?.doi || reference?.doi || '');
        const refArxiv = normalizeArxivID(reference?.identifiers?.arxivID || reference?.arxivID || '');
        const refTitle = normalizeTitleKey(reference?.title || extractTitleFromRawReference(reference?.text || ''));
        const refText = normalizeTitleKey(reference?.text || '');
        const refYear = Number(reference?.year) || extractYearFromRaw(reference?.text || '');
        for (const entry of cached.references) {
            if (refDOI && entry.identifiers?.doi && entry.identifiers.doi === refDOI) return entry;
            if (refArxiv && entry.identifiers?.arxivID && entry.identifiers.arxivID === refArxiv) return entry;
            const eTitle = normalizeTitleKey(entry.title);
            if (refTitle.length >= 10 && eTitle && (eTitle === refTitle || refText.includes(eTitle))) {
                if (!refYear || !entry.year || Math.abs(entry.year - refYear) <= 1) return entry;
            }
        }
        return null;
    }

    return {
        hydrateFromCache,
        loadPaperCitations,
        getCachedCitations,
        lookupCachedReference,
        clearCache() {
            cache.clear();
            itemKeyIndex.clear();
        },
        clearPersistentCache() {
            cache.clear();
            itemKeyIndex.clear();
            return persistentCache?.clear?.();
        },
    };
}

function applyEnrichedWork(entry, work, providerName) {
    if (!entry.sources.includes(providerName)) entry.sources.push(providerName);
    if (work.title && (!entry.title || entry.title.startsWith(entry.rawText.slice(0, 40)))) {
        entry.title = stripMarkdownFormatting(work.title);
    }
    if (!entry.authors.length && work.authors?.length) {
        entry.authors = normalizeAuthors(work.authors);
    }
    if (!entry.year && work.year) entry.year = work.year;
    if (!entry.venue && work.venue) entry.venue = stripMarkdownFormatting(work.venue);
    if (!entry.abstract && work.abstract) entry.abstract = cleanStr(work.abstract);
    if (Number.isSafeInteger(work.citationCount)
        && (entry.citationCount === null || work.citationCount > entry.citationCount)) {
        entry.citationCount = work.citationCount;
    }
    if (work.pdfURL && !entry.identifiers.pdfURL) entry.identifiers.pdfURL = work.pdfURL;
    if (work.openAlexID && !entry.identifiers.doi && !entry.identifiers.openAlexID) {
        entry.identifiers.openAlexID = work.openAlexID;
    }
    if (work.metadata && !entry.metadata?.url) entry.metadata = work.metadata;
}

function applyEnrichedCandidate(entry, candidate, providerName) {
    if (!entry.sources.includes(providerName)) entry.sources.push(providerName);
    if (candidate.title) entry.title = stripMarkdownFormatting(candidate.title);
    if (candidate.authors?.length) entry.authors = normalizeAuthors(candidate.authors);
    if (candidate.year && !entry.year) entry.year = candidate.year;
    const ids = candidate.identifiers || {};
    if (ids.doi && !entry.identifiers.doi) entry.identifiers.doi = normalizeDOI(ids.doi);
    if (ids.arxivID && !entry.identifiers.arxivID) entry.identifiers.arxivID = normalizeArxivID(ids.arxivID);
    if (ids.isbn && !entry.identifiers.isbn) {
        entry.identifiers.isbn = normalizeISBN(ids.isbn);
        entry.itemType = 'book';
        entry.isBook = true;
    }
    if (ids.pmid && !entry.identifiers.pmid) entry.identifiers.pmid = cleanStr(ids.pmid);
    if (ids.pdfURL && !entry.identifiers.pdfURL) entry.identifiers.pdfURL = cleanStr(ids.pdfURL);
    if (ids.openAlexID && !entry.identifiers.doi && !entry.identifiers.openAlexID) {
        entry.identifiers.openAlexID = normalizeOpenAlexID(ids.openAlexID);
    }
}

function extractLocalPDFReferences(markdown) {
    if (typeof markdown !== 'string' || !markdown.trim()) return [];
    let analysis;
    try {
        analysis = analyzeMarkdownCitations(markdown);
    }
    catch {
        return [];
    }
    const inTextCounts = new Map();
    for (const cit of Array.isArray(analysis?.citations) ? analysis.citations : []) {
        for (const rid of Array.isArray(cit?.referenceIds) ? cit.referenceIds : []) {
            if (!rid) continue;
            inTextCounts.set(rid, (inTextCounts.get(rid) || 0) + 1);
        }
    }
    const refs = Array.isArray(analysis?.references) ? analysis.references : [];
    return refs.map((ref, idx) => {
        const raw = stripMarkdownFormatting(ref.raw || ref.text || '');
        const doi = normalizeDOI(ref.identifiers?.doi || ref.doi || '');
        const arxivID = normalizeArxivID(ref.identifiers?.arxivID || ref.arxivID || '');
        const isbn = normalizeISBN(ref.identifiers?.isbn || ref.isbn || '') || extractISBNFromText(raw);
        const title = stripMarkdownFormatting(ref.title) || extractTitleFromRawReference(raw);
        const year = Number(ref.year) || extractYearFromRaw(raw);
        const authors = Array.isArray(ref.authors)
            ? normalizeAuthors(ref.authors)
            : (ref.author ? normalizeAuthors([ref.author]) : extractAuthorsFromRaw(raw));
        if (!title && !raw && !doi && !isbn) return null;
        const venue = stripMarkdownFormatting(ref.venue || '');
        const isBook = isBookLikeReference({ isbn, doi, venue, rawText: raw });
        const itemType = isBook ? 'book' : 'journalArticle';
        const inTextCount = ref.id ? (inTextCounts.get(ref.id) || 0) : 0;
        return {
            id: doi || isbn || `pdf-${idx}`,
            title: title || raw.slice(0, 200),
            authors,
            year,
            venue,
            abstract: '',
            doi,
            arxivID,
            isbn,
            isBook,
            itemType,
            inTextCount,
            rawText: raw,
            citationCount: null,
            source: 'PDF',
            order: idx,
        };
    }).filter(Boolean);
}

function mergeCitationEntries(entries, { kind }) {
    const merged = [];
    const byKey = new Map();

    for (const entry of entries) {
        if (!entry) continue;
        const doi = normalizeDOI(entry.doi || entry.identifiers?.doi || '');
        const isbn = normalizeISBN(entry.isbn || entry.identifiers?.isbn || '');
        const arxivID = normalizeArxivID(entry.arxivID || entry.identifiers?.arxivID || '');
        const openAlexID = normalizeOpenAlexID(entry.openAlexID || entry.identifiers?.openAlexID || '');
        const pdfURL = cleanStr(entry.pdfURL || entry.identifiers?.pdfURL || '');
        const title = stripMarkdownFormatting(entry.title || '');
        const year = Number.isSafeInteger(Number(entry.year)) ? Number(entry.year) : 0;
        const abstract = cleanStr(entry.abstract || '');
        const authors = normalizeAuthors(entry.authors);
        const firstAuthorSurname = normalizeTitleKey(extractSurname(authors?.[0] || ''));
        const normTitle = normalizeTitleKey(title);
        const mainTitle = normalizeTitleKey(title.split(':')[0] || '');
        const keys = [
            doi ? `doi:${doi}` : '',
            isbn ? `isbn:${isbn}` : '',
            arxivID ? `arxiv:${arxivID}` : '',
            normTitle.length >= 12 ? `ty:${normTitle}:${year || ''}` : '',
            mainTitle.length >= 16 && firstAuthorSurname && year ? `tya:${mainTitle}:${firstAuthorSurname}:${year}` : '',
            normTitle.length >= 16 ? `t:${normTitle}` : '',
        ].filter(Boolean);

        let target = null;
        for (const k of keys) {
            if (byKey.has(k)) {
                target = byKey.get(k);
                break;
            }
        }

        const entryInText = Number.isSafeInteger(entry.inTextCount) ? entry.inTextCount : 0;
        const entryIsBook = Boolean(entry.isBook || isbn || entry.itemType === 'book' || entry.itemType === 'bookSection');
        if (!target) {
            const rawText = stripMarkdownFormatting(entry.rawText || '');
            const venue = stripMarkdownFormatting(entry.venue || '');
            const itemType = entry.itemType || (entryIsBook ? 'book' : 'journalArticle');
            target = {
                id: doi || isbn || arxivID || openAlexID || entry.id || `${kind}-${merged.length + 1}`,
                kind,
                title: title || rawText.slice(0, 200) || doi || isbn || 'Untitled reference',
                authors,
                year,
                venue,
                abstract,
                rawText,
                itemType,
                ...(entryIsBook ? { isBook: true } : {}),
                inTextCount: entryInText,
                citationCount: Number.isSafeInteger(entry.citationCount) ? entry.citationCount : null,
                sources: entry.source ? [entry.source] : [],
                identifiers: {
                    doi,
                    arxivID,
                    isbn,
                    pmid: cleanStr(entry.pmid || entry.identifiers?.pmid || ''),
                    openAlexID: !doi && !arxivID ? openAlexID : '',
                    pdfURL,
                },
                metadata: entry.metadata || buildFallbackMetadata({ title, authors, year, venue, itemType }),
                order: Number.isSafeInteger(entry.order) ? entry.order : Number.MAX_SAFE_INTEGER,
            };
            merged.push(target);
        }
        else {
            if (entry.source && !target.sources.includes(entry.source)) {
                target.sources.push(entry.source);
            }
            if ((!target.title || target.title === target.rawText.slice(0, 200)) && title && title.length < 220) {
                target.title = title;
            }
            if (!target.authors.length && entry.authors?.length) {
                target.authors = authors;
            }
            if (!target.year && year) target.year = year;
            if (!target.venue && entry.venue) target.venue = stripMarkdownFormatting(entry.venue);
            if (!target.abstract && abstract) target.abstract = abstract;
            if (!target.rawText && entry.rawText) target.rawText = stripMarkdownFormatting(entry.rawText);
            if (entryInText > (target.inTextCount || 0)) target.inTextCount = entryInText;
            if (entryIsBook) {
                target.isBook = true;
                if (!target.itemType || target.itemType === 'journalArticle') target.itemType = 'book';
            }
            if (Number.isSafeInteger(entry.citationCount)
                && (target.citationCount === null || entry.citationCount > target.citationCount)) {
                target.citationCount = entry.citationCount;
            }
            if (doi && !target.identifiers.doi) target.identifiers.doi = doi;
            if (isbn && !target.identifiers.isbn) target.identifiers.isbn = isbn;
            if (arxivID && !target.identifiers.arxivID) target.identifiers.arxivID = arxivID;
            if (pdfURL && !target.identifiers.pdfURL) target.identifiers.pdfURL = pdfURL;
            if (!target.identifiers.doi && !target.identifiers.arxivID && openAlexID && !target.identifiers.openAlexID) {
                target.identifiers.openAlexID = openAlexID;
            }
            if (entry.metadata && !target.metadata?.url) {
                target.metadata = entry.metadata;
            }
            if (Number.isSafeInteger(entry.order) && entry.order < target.order) {
                target.order = entry.order;
            }
        }

        for (const k of keys) {
            if (!byKey.has(k)) byKey.set(k, target);
        }
        if (merged.length >= MAX_ITEMS_PER_TAB) break;
    }

    return merged;
}

function buildFallbackMetadata({ title, authors, year, venue, itemType = 'journalArticle' }) {
    return {
        itemType,
        title,
        year,
        authors,
        publisher: venue,
        url: '',
    };
}

function computePdfCoverage(references) {
    const pdfRefs = (Array.isArray(references) ? references : []).filter(r => r?.sources?.includes('PDF'));
    let withDOI = 0;
    let withISBN = 0;
    let withArxiv = 0;
    let resolvedCount = 0;
    for (const ref of pdfRefs) {
        const hasDOI = Boolean(ref?.identifiers?.doi);
        const hasISBN = Boolean(ref?.identifiers?.isbn);
        const hasArxiv = Boolean(ref?.identifiers?.arxivID);
        if (hasDOI) withDOI += 1;
        if (hasISBN) withISBN += 1;
        if (hasArxiv) withArxiv += 1;
        if (hasDOI || hasISBN || hasArxiv || Boolean(ref?.identifiers?.openAlexID)) {
            resolvedCount += 1;
        }
    }
    return {
        totalPdfRefs: pdfRefs.length,
        resolvedCount,
        withDOI,
        withISBN,
        withArxiv,
        unresolvedCount: Math.max(0, pdfRefs.length - resolvedCount),
    };
}

function collectProviderSummary(references, citedBy, { hasScopusKey }) {
    const used = new Set();
    for (const item of [...references, ...citedBy]) {
        for (const s of item.sources || []) used.add(s);
    }
    return {
        active: [...used],
        scopusConfigured: hasScopusKey,
    };
}

function extractTitleFromRawReference(raw) {
    if (!raw) return '';
    const cleaned = stripMarkdownFormatting(raw);
    const quoted = /["“]([^"”]{10,200})["”]/.exec(cleaned);
    if (quoted) return cleanStr(quoted[1].replace(/[.,;:]+$/, ''));
    const afterYear = /\b(?:18|19|20)\d{2}[a-z]?\b[.):]?\s+([^.?!]{10,200})/.exec(cleaned);
    if (afterYear) return cleanStr(afterYear[1]);
    return cleanStr(cleaned.slice(0, 180));
}

function extractAuthorsFromRaw(raw) {
    if (!raw) return [];
    const cleaned = stripMarkdownFormatting(raw);
    const beforeYear = /^([^(]{3,120}?)\s*\(?(?:18|19|20)\d{2}/.exec(cleaned);
    if (beforeYear) return [cleanStr(beforeYear[1].replace(/[.,]+$/, ''))];
    return [];
}

function stripMarkdownFormatting(value) {
    if (typeof value !== 'string') return '';
    return value
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/\[([^\]]+)\]\((?:[^)]*)\)/g, '$1')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/\*([^*]+)\*/g, '$1')
        .replace(/__([^_]+)__/g, '$1')
        .replace(/_([^_]+)_/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();
}

function extractYearFromRaw(raw) {
    const m = /\b((?:18|19|20)\d{2})\b/.exec(raw || '');
    return m ? Number(m[1]) : 0;
}

function extractSurname(author) {
    const raw = typeof author === 'string' ? author : (author?.lastName || author?.name || '');
    if (!raw) return '';
    if (raw.includes(',')) return cleanStr(raw.split(',')[0]);
    const parts = cleanStr(raw).split(' ');
    return parts[parts.length - 1] || '';
}

function normalizeAuthors(value) {
    if (!Array.isArray(value)) return [];
    return value.slice(0, 20).map(a => {
        if (typeof a === 'string') return cleanStr(a);
        if (a && typeof a === 'object') {
            return cleanStr(a.name || [a.lastName, a.firstName].filter(Boolean).join(', '));
        }
        return '';
    }).filter(Boolean);
}

function normalizeTitleKey(value) {
    return String(value || '')
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

function fulfilledList(settled) {
    return settled?.status === 'fulfilled' && Array.isArray(settled.value) ? settled.value : [];
}

function cleanStr(value) {
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function throwIfAborted(signal) {
    if (signal?.aborted) {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        throw err;
    }
}
