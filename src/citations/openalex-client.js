import {
    normalizeArxivID,
    normalizeDOI,
    normalizeOpenAlexID,
} from './citation-identifiers.js';
import { CitationProviderRequest } from './citation-provider-request.js';

const DEFAULT_API_BASE = 'https://api.openalex.org';
const MAX_BATCH_SIZE = 100;
const MAX_BATCH_CONCURRENCY = 4;
const MAX_REFERENCES = 1_000;
const MAX_TITLE_LENGTH = 512;
const MAX_SEARCH_RESULTS = 10;
const MAX_METADATA_CANDIDATES = 3;
const MAX_SEARCH_TEXT_LENGTH = 512;
const MAX_AUTHORS = 8;
const MIN_TITLE_SIMILARITY = 0.65;
const MIN_ADJACENT_YEAR_TITLE_SIMILARITY = 0.9;

export class OpenAlexClient {
    constructor({
        apiBase = DEFAULT_API_BASE,
        now = Date.now,
        email = '',
        getEmail = null,
        getApiKey = null,
        rateLimiter = null,
        ...requestOptions
    } = {}) {
        this.apiBase = String(apiBase || DEFAULT_API_BASE).replace(/\/$/, '');
        this.now = now;
        this.email = boundedString(email, 256).trim();
        this.getEmail = typeof getEmail === 'function' ? getEmail : null;
        this.getApiKey = typeof getApiKey === 'function' ? getApiKey : null;
        this.rateLimiter = rateLimiter;
        this.openAlexIDByDOI = new Map();
        this.request = new CitationProviderRequest({
            providerName: 'OpenAlex',
            errorPrefix: 'OPENALEX',
            now,
            ...requestOptions,
        });
    }

    supports(paper) {
        return Boolean(
            normalizeDOI(paper?.doi)
            || (typeof paper?.title === 'string' && paper.title.trim().length >= 10)
        );
    }

    async resolveOpenAccessPDF({
        doi = '',
        apiKey = '',
        signal,
        onRetry = () => {},
    } = {}) {
        const normalizedDOI = normalizeDOI(doi);
        if (!normalizedDOI) return null;
        const payload = await this.request.getJSON(this.#worksURL({
            dois: [normalizedDOI],
            select: 'best_oa_location,locations',
            perPage: 1,
            apiKey: boundedString(apiKey, 4_096).trim(),
        }), { signal, onRetry });
        const [work] = workResults(payload, this.request);
        if (!work) return null;
        const candidates = [
            work.best_oa_location?.pdf_url,
            ...(Array.isArray(work.locations)
                ? work.locations.map(location => location?.pdf_url)
                : []),
        ];
        return candidates.map(normalizePublicURL).find(Boolean) || null;
    }

    async searchReferences({
        text = '',
        year = 0,
        authorSearchText = '',
        apiKey = '',
        signal,
        onRetry = () => {},
    } = {}) {
        const query = collapseWhitespace(
            boundedString(text, MAX_SEARCH_TEXT_LENGTH)
        );
        if (!query) {
            return {
                status: 'unindexed',
                candidates: [],
                searchedAt: this.now(),
            };
        }
        const rawYear = Number(year);
        const normalizedYear = Number.isSafeInteger(rawYear)
            && rawYear >= 0 && rawYear <= 9_999
            ? rawYear
            : 0;
        const titleQuery = extractTitleQuery(query);
        const boundedAuthorSearchText = boundedString(
            authorSearchText,
            MAX_SEARCH_TEXT_LENGTH
        );
        const normalizedAPIKey = boundedString(apiKey, 4_096).trim();
        const searchPlans = searchQueries(query).map(searchQuery => ({
            query: searchQuery,
            year: normalizedYear,
        }));
        if (normalizedYear) {
            searchPlans.push({ query: titleQuery, year: 0 });
        }
        let candidates = [];
        for (const searchPlan of searchPlans) {
            const payload = await this.request.getJSON(this.#searchURL({
                query: searchPlan.query,
                year: searchPlan.year,
                apiKey: normalizedAPIKey,
            }), { signal, onRetry });
            candidates = workResults(payload, this.request)
                .map(normalizeSearchCandidate)
                .filter(Boolean);
            candidates = selectSearchCandidates(candidates, {
                title: titleQuery,
                year: normalizedYear,
                authorSearchText: boundedAuthorSearchText,
            });
            if (candidates.length) break;
        }
        return {
            status: candidates.length ? 'found' : 'unindexed',
            candidates,
            searchedAt: this.now(),
        };
    }

    cacheScopeIdentifiers(papers, focus) {
        const focusDOI = normalizeDOI(focus?.doi);
        return (Array.isArray(papers) ? papers : [])
            .map(paper => normalizeDOI(paper?.doi))
            .filter(doi => doi && doi !== focusDOI)
            .sort()
            .map(doi => `doi:${doi}`);
    }

    async fetchReferences({
        doi = '',
        papers = [],
        apiKey = '',
        signal,
        onRetry = () => {},
    } = {}) {
        const normalizedDOI = normalizeDOI(doi);
        if (!normalizedDOI) throw new TypeError('A DOI is required');
        if (!Array.isArray(papers)) {
            throw new TypeError('Citation papers are required');
        }
        const normalizedAPIKey = boundedString(apiKey, 4_096).trim();
        const [focusWork] = await Promise.all([
            this.#fetchFocusWork(normalizedDOI, normalizedAPIKey, signal, onRetry),
            this.#resolveLocalDOIs(
                papers,
                normalizedDOI,
                normalizedAPIKey,
                signal,
                onRetry
            ),
        ]);
        if (!focusWork) return negativeResult(this.now());
        const paperByDOI = uniquePaperDOIIndex(papers);
        paperByDOI.delete(normalizedDOI);
        const paperByOpenAlexID = uniqueOpenAlexIDIndex(
            paperByDOI,
            this.openAlexIDByDOI
        );
        const references = [];
        const seen = new Set();
        for (const rawID of focusWork.referencedWorks) {
            const openAlexID = normalizeOpenAlexID(rawID);
            const localPaper = paperByOpenAlexID.get(openAlexID);
            const referenceDOI = normalizeDOI(localPaper?.doi);
            if (!localPaper || !referenceDOI || seen.has(referenceDOI)) continue;
            seen.add(referenceDOI);
            references.push(localReference(localPaper, openAlexID));
            if (references.length >= MAX_REFERENCES) break;
        }
        return {
            status: references.length ? 'fetched' : 'unindexed',
            paperID: references.length ? focusWork.id : '',
            references,
            truncated: focusWork.referencedWorks.length > MAX_REFERENCES,
            fetchedAt: this.now(),
        };
    }

    async fetchWorkReferences({
        doi = '',
        title = '',
        year = 0,
        apiKey = '',
        email = '',
        signal,
        onRetry = () => {},
    } = {}) {
        const normalizedAPIKey = boundedString(apiKey || this.getApiKey?.() || '', 4_096).trim();
        const normalizedEmail = boundedString(email || this.getEmail?.() || this.email || '', 256).trim();
        try {
            const focus = await this.#resolveFocusWorkByDOIOrTitle({
                doi,
                title,
                year,
                apiKey: normalizedAPIKey,
                email: normalizedEmail,
                signal,
                onRetry,
            });
            if (!focus) {
                return negativeResult(this.now());
            }
            if (!focus.referencedWorks?.length) {
                return {
                    ...negativeResult(this.now()),
                    paperID: focus.id,
                    focusAbstract: focus.abstract || '',
                    focusVenue: focus.venue || '',
                    focusCitationCount: focus.citationCount ?? null,
                    focusReferencedWorks: [],
                };
            }
            const ids = focus.referencedWorks
                .slice(0, 80)
                .map(normalizeOpenAlexID)
                .filter(Boolean);
            const works = [];
            for (let offset = 0; offset < ids.length; offset += 50) {
                const batchIDs = ids.slice(offset, offset + 50);
                const params = new URLSearchParams({
                    filter: `openalex:${batchIDs.join('|')}`,
                    select: 'id,title,publication_year,type,authorships,doi,ids,best_oa_location,primary_location,cited_by_count,abstract_inverted_index,referenced_works',
                    per_page: '50',
                });
                if (normalizedAPIKey) params.set('api_key', normalizedAPIKey);
                if (normalizedEmail) params.set('mailto', normalizedEmail);
                const payload = await this.#getJSON(
                    `${this.apiBase}/works?${params}`,
                    { signal, onRetry }
                );
                for (const work of workResults(payload, this.request)) {
                    const normalized = normalizeWorkRecord(work);
                    if (normalized) works.push(normalized);
                }
            }
            return {
                status: works.length ? 'fetched' : 'unindexed',
                paperID: focus.id,
                focusAbstract: focus.abstract || '',
                focusVenue: focus.venue || '',
                focusCitationCount: focus.citationCount ?? null,
                focusReferencedWorks: focus.referencedWorks.map(normalizeOpenAlexID).filter(Boolean).slice(0, 200),
                references: works,
                truncated: focus.referencedWorks.length > ids.length,
                fetchedAt: this.now(),
            };
        }
        catch (error) {
            if (isRateLimitOpenAlexError(error)) {
                return {
                    ...negativeResult(this.now()),
                    status: 'rate-limited',
                    rateLimited: true,
                    errorCode: 429,
                };
            }
            throw error;
        }
    }

    async fetchWorksByIDs(
        ids = [],
        { apiKey = '', email = '', signal, onRetry = () => {} } = {}
    ) {
        const cleanIDs = [...new Set(
            (Array.isArray(ids) ? ids : []).map(normalizeOpenAlexID).filter(Boolean)
        )];
        if (!cleanIDs.length) return [];
        const normalizedAPIKey = boundedString(apiKey || this.getApiKey?.() || '', 4_096).trim();
        const normalizedEmail = boundedString(email || this.getEmail?.() || this.email || '', 256).trim();
        const works = [];
        for (let offset = 0; offset < cleanIDs.length; offset += 50) {
            const batch = cleanIDs.slice(offset, offset + 50);
            const params = new URLSearchParams({
                filter: `openalex:${batch.join('|')}`,
                select: 'id,title,publication_year,type,authorships,doi,ids,best_oa_location,primary_location,cited_by_count,abstract_inverted_index,referenced_works',
                per_page: String(batch.length),
            });
            if (normalizedAPIKey) params.set('api_key', normalizedAPIKey);
            if (normalizedEmail) params.set('mailto', normalizedEmail);
            try {
                const payload = await this.#getJSON(`${this.apiBase}/works?${params}`, { signal, onRetry });
                for (const work of workResults(payload, this.request)) {
                    const normalized = normalizeWorkRecord(work);
                    if (normalized) works.push(normalized);
                }
            }
            catch (error) {
                if (isRateLimitOpenAlexError(error)) break;
                throw error;
            }
        }
        return works;
    }

    async fetchWorksByDOIs(
        dois = [],
        { apiKey = '', email = '', signal, onRetry = () => {} } = {}
    ) {
        const cleanDOIs = [...new Set(
            (Array.isArray(dois) ? dois : []).map(normalizeDOI).filter(Boolean)
        )];
        if (!cleanDOIs.length) return [];
        const normalizedAPIKey = boundedString(apiKey || this.getApiKey?.() || '', 4_096).trim();
        const normalizedEmail = boundedString(email || this.getEmail?.() || this.email || '', 256).trim();
        const works = [];
        for (let offset = 0; offset < cleanDOIs.length; offset += 50) {
            const batch = cleanDOIs.slice(offset, offset + 50);
            try {
                const payload = await this.#getJSON(this.#worksURL({
                    dois: batch,
                    select: 'id,title,publication_year,type,authorships,doi,ids,best_oa_location,primary_location,cited_by_count,abstract_inverted_index,referenced_works',
                    perPage: batch.length,
                    apiKey: normalizedAPIKey,
                    email: normalizedEmail,
                }), { signal, onRetry });
                for (const work of workResults(payload, this.request)) {
                    const normalized = normalizeWorkRecord(work);
                    if (normalized) works.push(normalized);
                }
            }
            catch (error) {
                if (isRateLimitOpenAlexError(error)) break;
                throw error;
            }
        }
        return works;
    }

    async fetchCitations(options = {}) {
        return this.fetchWorkCitations(options);
    }

    async fetchWorkCitations({
        doi = '',
        title = '',
        year = 0,
        apiKey = '',
        email = '',
        signal,
        onRetry = () => {},
    } = {}) {
        const normalizedAPIKey = boundedString(apiKey || this.getApiKey?.() || '', 4_096).trim();
        const normalizedEmail = boundedString(email || this.getEmail?.() || this.email || '', 256).trim();
        try {
            const focus = await this.#resolveFocusWorkByDOIOrTitle({
                doi,
                title,
                year,
                apiKey: normalizedAPIKey,
                email: normalizedEmail,
                signal,
                onRetry,
            });
            if (!focus?.id) {
                return {
                    status: 'unindexed',
                    paperID: '',
                    citations: [],
                    truncated: false,
                    fetchedAt: this.now(),
                };
            }
            const params = new URLSearchParams({
                filter: `cites:${focus.id}`,
                select: 'id,title,publication_year,type,authorships,doi,ids,best_oa_location,primary_location,cited_by_count,abstract_inverted_index,referenced_works',
                sort: 'cited_by_count:desc',
                per_page: '100',
            });
            if (normalizedAPIKey) params.set('api_key', normalizedAPIKey);
            if (normalizedEmail) params.set('mailto', normalizedEmail);
            const payload = await this.#getJSON(
                `${this.apiBase}/works?${params}`,
                { signal, onRetry }
            );
            const citations = workResults(payload, this.request)
                .map(normalizeWorkRecord)
                .filter(Boolean);
            return {
                status: citations.length ? 'fetched' : 'unindexed',
                paperID: focus.id,
                focusAbstract: focus.abstract || '',
                focusVenue: focus.venue || '',
                focusCitationCount: focus.citationCount ?? null,
                focusReferencedWorks: focus.referencedWorks?.map(normalizeOpenAlexID).filter(Boolean).slice(0, 200) || [],
                citations,
                truncated: Number(payload?.meta?.count) > citations.length,
                fetchedAt: this.now(),
            };
        }
        catch (error) {
            if (isRateLimitOpenAlexError(error)) {
                return {
                    status: 'rate-limited',
                    rateLimited: true,
                    errorCode: 429,
                    paperID: '',
                    citations: [],
                    truncated: false,
                    fetchedAt: this.now(),
                };
            }
            throw error;
        }
    }

    async resolveWorkByTitle({ title = '', year = 0, apiKey = '', email = '', signal, onRetry = () => {} } = {}) {
        return this.#resolveFocusWorkByDOIOrTitle({ doi: '', title, year, apiKey, email, signal, onRetry });
    }

    async #resolveFocusWorkByDOIOrTitle({ doi, title, year, apiKey, email = '', signal, onRetry }) {
        const normalizedDOI = normalizeDOI(doi);
        if (normalizedDOI) {
            const byDOI = await this.#fetchFocusWork(
                normalizedDOI,
                apiKey,
                signal,
                onRetry,
                {
                    email,
                    select: 'id,doi,ids,title,publication_year,authorships,primary_location,abstract_inverted_index,cited_by_count,referenced_works,best_oa_location',
                }
            );
            if (byDOI) return byDOI;
        }
        const cleanTitle = collapseWhitespace(boundedString(title, MAX_SEARCH_TEXT_LENGTH));
        if (cleanTitle.length < 8) return null;
        const params = new URLSearchParams({
            search: cleanTitle,
            select: 'id,doi,ids,title,publication_year,authorships,primary_location,abstract_inverted_index,cited_by_count,referenced_works,best_oa_location',
            per_page: '5',
        });
        const numericYear = Number(year);
        if (Number.isSafeInteger(numericYear) && numericYear >= 1800) {
            params.set('filter', `publication_year:${numericYear - 1}-${numericYear + 1}`);
        }
        if (apiKey) params.set('api_key', apiKey);
        if (email) params.set('mailto', email);
        const payload = await this.#getJSON(
            `${this.apiBase}/works?${params}`,
            { signal, onRetry }
        );
        const results = workResults(payload, this.request);
        const targetNorm = normalizeSearchText(cleanTitle);
        for (const work of results) {
            const sim = tokenSimilarity(targetNorm, normalizeSearchText(work?.title));
            if (sim >= 0.78) {
                const id = normalizeOpenAlexID(work?.id);
                if (id) {
                    const norm = normalizeWorkRecord(work);
                    return {
                        id,
                        abstract: norm?.abstract || '',
                        venue: norm?.venue || '',
                        citationCount: norm?.citationCount ?? null,
                        referencedWorks: Array.isArray(work?.referenced_works)
                            ? work.referenced_works
                            : [],
                    };
                }
            }
        }
        return null;
    }

    async #fetchFocusWork(doi, apiKey, signal, onRetry, { select = 'id,referenced_works', email = '' } = {}) {
        const payload = await this.#getJSON(this.#worksURL({
            dois: [doi],
            select,
            perPage: 1,
            apiKey,
            email,
        }), { signal, onRetry });
        const results = workResults(payload, this.request);
        if (!results.length) return null;
        if (results.length !== 1) throw this.request.invalidResponseError();
        const work = results[0];
        const id = normalizeOpenAlexID(work?.id);
        if (!id || !Array.isArray(work?.referenced_works)) {
            throw this.request.invalidResponseError();
        }
        if (work.referenced_works.length > 100_000
            || work.referenced_works.some(value => !normalizeOpenAlexID(value))) {
            throw this.request.invalidResponseError();
        }
        const norm = normalizeWorkRecord(work);
        return {
            id,
            abstract: norm?.abstract || '',
            venue: norm?.venue || '',
            citationCount: norm?.citationCount ?? null,
            referencedWorks: work.referenced_works,
        };
    }

    async #getJSON(url, { signal, onRetry = () => {} } = {}) {
        const op = () => this.request.getJSON(url, { signal, onRetry });
        return this.rateLimiter?.schedule ? this.rateLimiter.schedule(op, { signal }) : op();
    }

    async #resolveLocalDOIs(papers, focusDOI, apiKey, signal, onRetry) {
        const dois = [...new Set(papers.map(paper => normalizeDOI(paper?.doi))
            .filter(doi => doi && doi !== focusDOI))]
            .filter(doi => !this.openAlexIDByDOI.has(doi));
        const batches = [];
        for (let index = 0; index < dois.length; index += MAX_BATCH_SIZE) {
            batches.push(dois.slice(index, index + MAX_BATCH_SIZE));
        }
        let offset = 0;
        const workers = Array.from({
            length: Math.min(MAX_BATCH_CONCURRENCY, batches.length),
        }, async () => {
            while (offset < batches.length) {
                const batch = batches[offset++];
                const payload = await this.request.getJSON(this.#worksURL({
                    dois: batch,
                    select: 'id,doi',
                    perPage: MAX_BATCH_SIZE,
                    apiKey,
                }), { signal, onRetry });
                const requestedDOIs = new Set(batch);
                const mappings = new Map();
                for (const work of workResults(payload, this.request)) {
                    const workDOI = normalizeDOI(work?.doi);
                    const workID = normalizeOpenAlexID(work?.id);
                    if (!workDOI || !workID || !requestedDOIs.has(workDOI)) {
                        throw this.request.invalidResponseError();
                    }
                    const workIDs = mappings.get(workDOI) || new Set();
                    workIDs.add(workID);
                    mappings.set(workDOI, workIDs);
                }
                for (const [workDOI, workIDs] of mappings) {
                    if (workIDs.size === 1) {
                        this.openAlexIDByDOI.set(workDOI, [...workIDs][0]);
                    }
                }
            }
        });
        await Promise.all(workers);
    }

    #worksURL({ dois, select, perPage, apiKey, email }) {
        const resolvedEmail = boundedString(email || this.getEmail?.() || this.email || '', 256).trim();
        const resolvedKey = boundedString(apiKey || this.getApiKey?.() || '', 4_096).trim();
        const params = new URLSearchParams({
            filter: `doi:${dois.join('|')}`,
            select,
            per_page: String(perPage),
        });
        if (resolvedKey) params.set('api_key', resolvedKey);
        if (resolvedEmail) params.set('mailto', resolvedEmail);
        return `${this.apiBase}/works?${params}`;
    }

    #searchURL({ query, year, apiKey, email }) {
        const resolvedEmail = boundedString(email || this.getEmail?.() || this.email || '', 256).trim();
        const resolvedKey = boundedString(apiKey || this.getApiKey?.() || '', 4_096).trim();
        const params = new URLSearchParams({
            search: query,
            select: 'id,title,publication_year,type,authorships,doi,ids,best_oa_location,primary_location',
            per_page: String(MAX_SEARCH_RESULTS),
        });
        if (year) params.set('filter', `publication_year:${year}`);
        if (resolvedKey) params.set('api_key', resolvedKey);
        if (resolvedEmail) params.set('mailto', resolvedEmail);
        return `${this.apiBase}/works?${params}`;
    }
}

function workResults(payload, request) {
    if (!payload || typeof payload !== 'object'
        || !Array.isArray(payload.results)
        || payload.results.length > MAX_BATCH_SIZE) {
        throw request.invalidResponseError();
    }
    return payload.results;
}

function searchQueries(query) {
    const titleQuery = extractTitleQuery(query);
    return titleQuery && titleQuery !== query
        ? [query, titleQuery]
        : [query];
}

function extractTitleQuery(query) {
    let candidate = collapseWhitespace(query)
        .replace(/\s*\([^()]{0,256}\b(?:18|19|20)\d{2}[a-z]?\b[^()]{0,256}\)\s*\.?$/iu, '')
        .replace(/\s+\b\d+(?:st|nd|rd|th)\s+(?:edn|edition)\b\s*\.?$/iu, '')
        .replace(/\s+\b(?:edn|edition)\b\s*\.?$/iu, '')
        .replace(/\s+\b(?:18|19|20)\d{2}[a-z]?\b\s*\.?$/iu, '')
        .trim();
    const quotedTitle = longestQuotedTitle(candidate);
    if (quotedTitle) {
        candidate = quotedTitle;
    }
    else {
        const segments = candidate
            .split(/(?:\.\s+|[。；;]\s*)/u)
            .map(value => value.trim())
            .filter(value => value.length >= 12);
        candidate = titleBeforeConferenceVenue(segments)
            || segments.sort((left, right) => right.length - left.length)[0]
            || candidate;
    }
    return collapseWhitespace(candidate).slice(0, MAX_SEARCH_TEXT_LENGTH);
}

function titleBeforeConferenceVenue(segments) {
    const venuePattern = /^in\s+(?:the\s+)?(?:proceedings\s+of\b|.{0,128}\b(?:conference|workshop|symposium)\b(?=\s+(?:on|of|for|in)\b|[,.:]|$))/iu;
    const venueIndex = segments.findIndex((segment, index) => (
        index > 0 && venuePattern.test(segment)
    ));
    return venueIndex > 0 ? segments[venueIndex - 1] : '';
}

function longestQuotedTitle(value) {
    const titles = [...String(value).matchAll(
        /(?:“([^”\r\n]{12,512})”|"([^"\r\n]{12,512})")/gu
    )].map(match => collapseWhitespace(match[1] || match[2])
        .replace(/[,.，。]+$/u, '')
        .trim())
        .filter(Boolean);
    return titles.sort((left, right) => right.length - left.length)[0] || '';
}

function uniquePaperDOIIndex(papers) {
    const candidates = new Map();
    for (const paper of papers) {
        const doi = normalizeDOI(paper?.doi);
        if (!doi) continue;
        const matches = candidates.get(doi) || [];
        matches.push(paper);
        candidates.set(doi, matches);
    }
    return new Map([...candidates].flatMap(([doi, matches]) => (
        matches.length === 1 ? [[doi, matches[0]]] : []
    )));
}

function uniqueOpenAlexIDIndex(paperByDOI, openAlexIDByDOI) {
    const candidates = new Map();
    for (const [doi, paper] of paperByDOI) {
        const openAlexID = openAlexIDByDOI.get(doi);
        if (!openAlexID) continue;
        const matches = candidates.get(openAlexID) || [];
        matches.push(paper);
        candidates.set(openAlexID, matches);
    }
    return new Map([...candidates].flatMap(([openAlexID, matches]) => (
        matches.length === 1 ? [[openAlexID, matches[0]]] : []
    )));
}

function localReference(paper, paperID) {
    const rawYear = Number(paper?.year);
    return {
        paperID,
        title: collapseWhitespace(boundedString(paper?.title, MAX_TITLE_LENGTH)),
        year: Number.isSafeInteger(rawYear) && rawYear >= 0 && rawYear <= 9_999
            ? rawYear
            : 0,
        doi: normalizeDOI(paper?.doi),
        arxivID: '',
        authors: [],
    };
}

function normalizeSearchCandidate(work) {
    const paperID = normalizeOpenAlexID(work?.id);
    const title = collapseWhitespace(
        boundedString(work?.title, MAX_TITLE_LENGTH)
    );
    const identifiers = {
        doi: normalizeDOI(work?.doi),
        arxivID: normalizeArxivID(work?.ids?.arxiv),
        pmid: normalizePMID(work?.ids?.pmid),
        pdfURL: normalizePublicURL(work?.best_oa_location?.pdf_url),
    };
    const hasStandardIdentifier = hasReliableIdentifier(identifiers);
    if (!hasStandardIdentifier) {
        identifiers.openAlexID = normalizeOpenAlexID(work?.ids?.openalex);
    }
    if (!paperID || !title || (!hasStandardIdentifier && !identifiers.openAlexID)) {
        return null;
    }
    const rawYear = Number(work?.publication_year);
    const authors = Array.isArray(work?.authorships)
        ? work.authorships.slice(0, MAX_AUTHORS)
            .map(authorship => collapseWhitespace(boundedString(
                authorship?.author?.display_name,
                MAX_TITLE_LENGTH
            )))
            .filter(Boolean)
        : [];
    const candidate = {
        source: 'openalex',
        paperID,
        title,
        year: Number.isSafeInteger(rawYear) && rawYear >= 0 && rawYear <= 9_999
            ? rawYear
            : 0,
        authors,
        identifiers,
    };
    if (!hasStandardIdentifier) {
        candidate.metadata = normalizeMetadata(work, {
            title,
            year: candidate.year,
            authors,
        });
    }
    return candidate;
}

function selectSearchCandidates(candidates, {
    title,
    year,
    authorSearchText,
}) {
    const normalizedTitle = normalizeSearchText(title);
    if (!normalizedTitle) return [];
    const normalizedAuthors = normalizeSearchText(authorSearchText);
    const ranked = candidates.flatMap(candidate => {
        const candidateTitle = normalizeSearchText(candidate.title);
        const titleSimilarity = tokenSimilarity(normalizedTitle, candidateTitle);
        const titleExact = candidateTitle === normalizedTitle;
        const authorCompatible = firstAuthorMatches(
            normalizedAuthors,
            candidate.authors
        );
        const yearDifference = year && candidate.year
            ? Math.abs(candidate.year - year)
            : Number.POSITIVE_INFINITY;
        const adjacentYearMatch = yearDifference === 1
            && titleSimilarity >= MIN_ADJACENT_YEAR_TITLE_SIMILARITY
            && authorCompatible;
        if (year && yearDifference !== 0 && !adjacentYearMatch) return [];
        const exact = Boolean(year)
            && authorCompatible
            && (
                titleExact && yearDifference === 0
                || adjacentYearMatch
            );
        if (!titleExact && titleSimilarity < MIN_TITLE_SIMILARITY) return [];
        return [{
            candidate: {
                ...candidate,
                matchConfidence: exact ? 'exact' : 'probable',
            },
            exact,
            score: titleSimilarity
                + (normalizedAuthors && authorCompatible ? 0.1 : 0),
        }];
    });
    const exact = ranked.filter(result => result.exact);
    return (exact.length ? exact : ranked)
        .sort((left, right) => right.score - left.score)
        .slice(0, MAX_METADATA_CANDIDATES)
        .map(result => result.candidate);
}

function firstAuthorMatches(normalizedAuthors, authors) {
    if (!normalizedAuthors || !Array.isArray(authors) || !authors.length) {
        return false;
    }
    const candidateTokens = normalizeSearchText(authors[0]).split(' ');
    const expectedTokens = normalizedAuthors
        .split(' ')
        .slice(0, candidateTokens.length);
    const surname = [...candidateTokens]
        .reverse()
        .find(token => token.length > 1);
    return Boolean(surname && expectedTokens.includes(surname));
}

function tokenSimilarity(left, right) {
    if (!left || !right) return 0;
    if (left === right) return 1;
    const leftTokens = new Set(left.split(' '));
    const rightTokens = new Set(right.split(' '));
    let shared = 0;
    for (const token of leftTokens) {
        if (rightTokens.has(token)) shared++;
    }
    return (2 * shared) / (leftTokens.size + rightTokens.size);
}

function normalizeSearchText(value) {
    return String(value || '')
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .toLocaleLowerCase('en-US')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim()
        .replace(/\s+/gu, ' ');
}

function normalizeMetadata(work, fallback) {
    return {
        itemType: normalizeItemType(work?.type),
        title: fallback.title,
        year: fallback.year,
        authors: fallback.authors,
        publisher: collapseWhitespace(boundedString(
            work?.primary_location?.source?.display_name
                || work?.primary_location?.raw_source_name,
            MAX_TITLE_LENGTH
        )),
        url: normalizePublicURL(work?.primary_location?.landing_page_url),
    };
}

function normalizeItemType(value) {
    return {
        article: 'journalArticle',
        'book-chapter': 'bookSection',
        book: 'book',
        dissertation: 'thesis',
        report: 'report',
        'conference-paper': 'conferencePaper',
    }[String(value || '').toLowerCase()] || 'document';
}

function negativeResult(fetchedAt) {
    return {
        status: 'unindexed',
        paperID: '',
        references: [],
        truncated: false,
        fetchedAt,
    };
}

function boundedString(value, maximum) {
    return typeof value === 'string' ? value.slice(0, maximum) : '';
}

function collapseWhitespace(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
}

function normalizePublicURL(value) {
    if (typeof value !== 'string' || value.length > 2_048) return '';
    try {
        const url = new URL(value);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
        if (url.username || url.password) return '';
        url.hash = '';
        return url.toString();
    }
    catch {
        return '';
    }
}

function normalizePMID(value) {
    const bounded = boundedString(value, 128).trim();
    if (/^\d{1,12}$/u.test(bounded)) return bounded;
    try {
        const url = new URL(bounded);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
        if (url.username || url.password) return '';
        const host = url.hostname.toLowerCase();
        const pubmedPath = /^\/(\d{1,12})\/?$/u.exec(url.pathname);
        if (host === 'pubmed.ncbi.nlm.nih.gov' && pubmedPath) {
            return pubmedPath[1];
        }
        const ncbiPath = /^\/pubmed\/(\d{1,12})\/?$/iu.exec(url.pathname);
        return host === 'www.ncbi.nlm.nih.gov' && ncbiPath
            ? ncbiPath[1]
            : '';
    }
    catch {
        return '';
    }
}

export function decodeAbstractInvertedIndex(index) {
    if (!index || typeof index !== 'object' || Array.isArray(index)) return '';
    const tokens = [];
    for (const [word, positions] of Object.entries(index)) {
        if (!Array.isArray(positions) || !word) continue;
        for (const pos of positions) {
            if (Number.isSafeInteger(pos) && pos >= 0 && pos < 2_000) {
                tokens[pos] = word;
            }
        }
    }
    return tokens.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().slice(0, 4_000);
}

function normalizeWorkRecord(work) {
    const paperID = normalizeOpenAlexID(work?.id);
    const title = collapseWhitespace(boundedString(work?.title, MAX_TITLE_LENGTH));
    if (!paperID && !title) return null;
    const rawYear = Number(work?.publication_year);
    const year = Number.isSafeInteger(rawYear) && rawYear >= 0 && rawYear <= 9_999 ? rawYear : 0;
    const authors = Array.isArray(work?.authorships)
        ? work.authorships.slice(0, MAX_AUTHORS)
            .map(a => collapseWhitespace(boundedString(a?.author?.display_name, MAX_TITLE_LENGTH)))
            .filter(Boolean)
        : [];
    const doi = normalizeDOI(work?.doi);
    const arxivID = normalizeArxivID(work?.ids?.arxiv);
    const pmid = normalizePMID(work?.ids?.pmid);
    const pdfURL = normalizePublicURL(work?.best_oa_location?.pdf_url);
    const venue = collapseWhitespace(boundedString(
        work?.primary_location?.source?.display_name || work?.primary_location?.raw_source_name,
        MAX_TITLE_LENGTH
    ));
    const abstract = decodeAbstractInvertedIndex(work?.abstract_inverted_index);
    const citationCount = Number(work?.cited_by_count);
    const metadata = normalizeMetadata(work, { title, year, authors });
    const referencedWorks = Array.isArray(work?.referenced_works)
        ? work.referenced_works.map(normalizeOpenAlexID).filter(Boolean).slice(0, 200)
        : [];
    return {
        paperID,
        title,
        year,
        authors,
        venue,
        abstract,
        doi,
        arxivID,
        pmid,
        openAlexID: paperID,
        referencedWorks,
        pdfURL,
        citationCount: Number.isSafeInteger(citationCount) && citationCount >= 0 ? citationCount : null,
        metadata,
        identifiers: {
            doi,
            arxivID,
            pmid,
            pdfURL,
            ...(!doi && !arxivID && !pmid && paperID ? { openAlexID: paperID } : {}),
        },
        source: 'OpenAlex',
    };
}

function isRateLimitOpenAlexError(error) {
    return error?.code === 'OPENALEX_HTTP_ERROR' && error.status === 429;
}

function hasReliableIdentifier(identifiers) {
    return Boolean(identifiers.doi || identifiers.arxivID || identifiers.pmid);
}
