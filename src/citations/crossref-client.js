import { normalizeDOI } from './citation-identifiers.js';
import { CitationProviderRequest } from './citation-provider-request.js';

const DEFAULT_API_BASE = 'https://api.crossref.org';
const MAX_REFERENCES = 1_000;
const MAX_ABSTRACT_LENGTH = 4_000;

export class CrossrefClient {
    constructor({
        apiBase = DEFAULT_API_BASE,
        now = Date.now,
        rateLimiter = null,
        ...requestOptions
    } = {}) {
        this.apiBase = String(apiBase || DEFAULT_API_BASE).replace(/\/$/, '');
        this.now = now;
        this.rateLimiter = rateLimiter;
        this.request = new CitationProviderRequest({
            providerName: 'Crossref',
            errorPrefix: 'CROSSREF',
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

    async fetchWorkByTitle({
        title = '',
        year = 0,
        signal,
        onRetry = () => {},
    } = {}) {
        const cleanTitle = cleanStr(title);
        if (cleanTitle.length < 10) return null;
        const params = new URLSearchParams({
            'query.bibliographic': cleanTitle.slice(0, 300),
            rows: '3',
        });
        const op = () => this.request.getJSON(`${this.apiBase}/works?${params}`, {
            headers: { Accept: 'application/json' },
            signal,
            onRetry,
        });
        const payload = this.rateLimiter?.schedule ? await this.rateLimiter.schedule(op, { signal }) : await op();
        const items = Array.isArray(payload?.message?.items) ? payload.message.items : [];
        const targetNorm = normalizeTitleText(cleanTitle);
        const numericYear = Number(year) || 0;
        for (const item of items) {
            const candidate = normalizeCrossrefWork(item);
            if (!candidate?.title) continue;
            if (titleSimilarity(targetNorm, normalizeTitleText(candidate.title)) < 0.78) continue;
            if (numericYear && candidate.year && Math.abs(candidate.year - numericYear) > 2) continue;
            return { raw: item, work: candidate };
        }
        return null;
    }

    async searchBibliographic({
        text = '',
        title = '',
        year = 0,
        authorSearchText = '',
        rows = 5,
        signal,
        onRetry = () => {},
    } = {}) {
        const query = cleanStr(title || text);
        if (query.length < 6) {
            return { status: 'unresolved', candidates: [], searchedAt: this.now() };
        }
        const authorCue = cleanStr(authorSearchText).split(/\s+/u)[0] || '';
        const params = new URLSearchParams({
            'query.bibliographic': [query, authorCue, year ? String(year) : '']
                .filter(Boolean)
                .join(' ')
                .slice(0, 360),
            rows: String(Math.min(10, Math.max(1, Number(rows) || 5))),
        });
        const op = () => this.request.getJSON(`${this.apiBase}/works?${params}`, {
            headers: { Accept: 'application/json' },
            signal,
            onRetry,
        });
        const payload = this.rateLimiter?.schedule ? await this.rateLimiter.schedule(op, { signal }) : await op();
        const items = Array.isArray(payload?.message?.items) ? payload.message.items : [];
        const targetNorm = normalizeTitleText(cleanStr(title) || query);
        const numericYear = Number(year) || 0;
        const candidates = [];
        for (const raw of items) {
            const work = normalizeCrossrefWork(raw);
            if (!work?.title || !work?.doi) continue;
            const normWorkTitle = normalizeTitleText(work.title);
            const sim = titleSimilarity(targetNorm, normWorkTitle);
            const yearOk = !numericYear || !work.year || Math.abs(work.year - numericYear) <= 2;
            const authorMatch = !authorCue || (work.authors || []).some(a => (
                normalizeTitleText(a).includes(normalizeTitleText(authorCue))
            ));
            const exact = yearOk && authorMatch && (sim >= 0.85 || (normWorkTitle.length >= 12 && targetNorm.includes(normWorkTitle)));
            if (!exact && (sim < 0.45 || !yearOk)) continue;
            candidates.push({
                source: 'crossref',
                paperID: work.doi,
                title: work.title,
                authors: work.authors,
                year: work.year,
                venue: work.venue,
                abstract: work.abstract,
                identifiers: {
                    doi: work.doi,
                    arxivID: '',
                    pmid: '',
                    pdfURL: '',
                },
                metadata: {
                    itemType: raw?.type === 'book' || raw?.type === 'monograph' ? 'book' : 'journalArticle',
                    title: work.title,
                    year: work.year,
                    authors: work.authors,
                    publisher: work.venue,
                    url: `https://doi.org/${work.doi}`,
                    abstract: work.abstract,
                },
                matchConfidence: exact ? 'exact' : 'probable',
            });
        }
        return {
            status: candidates.length ? 'found' : 'unresolved',
            candidates,
            searchedAt: this.now(),
        };
    }

    async fetchReferences({
        doi = '',
        title = '',
        year = 0,
        signal,
        onRetry = () => {},
    } = {}) {
        let normalizedDOI = normalizeDOI(doi);
        let message = null;
        if (!normalizedDOI && typeof title === 'string' && title.trim().length >= 10) {
            const matched = await this.fetchWorkByTitle({ title, year, signal, onRetry });
            if (matched?.raw) {
                message = matched.raw;
                normalizedDOI = normalizeDOI(message.DOI);
            }
        }
        if (!message && !normalizedDOI) {
            return emptyResult(this.now());
        }
        if (!message) {
            let payload;
            try {
                const op = () => this.request.getJSON(
                    `${this.apiBase}/works/${encodeURIComponent(normalizedDOI)}`,
                    {
                        headers: { Accept: 'application/json' },
                        signal,
                        onRetry,
                    }
                );
                payload = this.rateLimiter?.schedule ? await this.rateLimiter.schedule(op, { signal }) : await op();
            }
            catch (error) {
                if (error?.code === 'CROSSREF_HTTP_ERROR' && error.status === 404) {
                    return emptyResult(this.now());
                }
                throw error;
            }
            message = payload?.message;
        }
        const focusAbstract = stripJatsAbstract(message?.abstract);
        const focusVenue = cleanStr(Array.isArray(message?.['container-title']) ? message['container-title'][0] : message?.['container-title']);
        const rawCited = Number(message?.['is-referenced-by-count']);
        const focusCitationCount = Number.isSafeInteger(rawCited) && rawCited >= 0 ? rawCited : null;
        const rawRefs = Array.isArray(message?.reference) ? message.reference : [];
        const references = rawRefs
            .slice(0, MAX_REFERENCES)
            .map((ref, idx) => normalizeCrossrefReference(ref, idx))
            .filter(Boolean);
        return {
            status: references.length || focusAbstract || focusCitationCount !== null ? 'fetched' : 'unindexed',
            paperID: normalizedDOI,
            focusAbstract,
            focusVenue,
            focusCitationCount,
            references,
            truncated: rawRefs.length > MAX_REFERENCES,
            fetchedAt: this.now(),
        };
    }

    async fetchWorkMetadata({
        doi = '',
        signal,
        onRetry = () => {},
    } = {}) {
        const normalizedDOI = normalizeDOI(doi);
        if (!normalizedDOI) return null;
        try {
            const payload = await this.request.getJSON(
                `${this.apiBase}/works/${encodeURIComponent(normalizedDOI)}`,
                {
                    headers: { Accept: 'application/json' },
                    signal,
                    onRetry,
                }
            );
            return normalizeCrossrefWork(payload?.message);
        }
        catch (error) {
            if (error?.code === 'CROSSREF_HTTP_ERROR' && [400, 404].includes(error.status)) {
                return null;
            }
            throw error;
        }
    }
}

export function stripJatsAbstract(raw) {
    if (typeof raw !== 'string' || !raw.trim()) return '';
    return raw
        .replace(/<jats:title[^>]*>\s*abstract\s*<\/jats:title>/giu, ' ')
        .replace(/<[^>]+>/gu, ' ')
        .replace(/\s+/gu, ' ')
        .trim()
        .slice(0, MAX_ABSTRACT_LENGTH);
}

function normalizeCrossrefReference(ref, idx) {
    if (!ref || typeof ref !== 'object') return null;
    const title = cleanStr(ref['article-title'] || ref['volume-title'] || ref['series-title']);
    const rawText = cleanStr(ref.unstructured);
    const refDOI = normalizeDOI(ref.DOI);
    const yearMatch = /\b((?:18|19|20)\d{2})\b/.exec(cleanStr(ref.year));
    const year = yearMatch ? Number(yearMatch[1]) : 0;
    const author = cleanStr(ref.author);
    const venue = cleanStr(ref['journal-title']);
    if (!title && !rawText && !refDOI) return null;
    return {
        id: refDOI || `cr-${idx}`,
        paperID: refDOI || '',
        title: title || (rawText ? rawText.slice(0, 220) : refDOI),
        authors: author ? [author] : [],
        year,
        venue,
        doi: refDOI,
        arxivID: '',
        rawText,
        citationCount: null,
        abstract: '',
        source: 'Crossref',
        sources: ['Crossref'],
    };
}

function normalizeCrossrefWork(work) {
    if (!work || typeof work !== 'object') return null;
    const doi = normalizeDOI(work.DOI);
    const title = cleanStr(Array.isArray(work.title) ? work.title[0] : work.title);
    if (!doi && !title) return null;
    const authors = Array.isArray(work.author)
        ? work.author.slice(0, 20)
            .map(a => cleanStr([a?.family, a?.given].filter(Boolean).join(', ') || a?.name))
            .filter(Boolean)
        : [];
    const dateParts = work.published?.['date-parts']?.[0]
        || work['published-print']?.['date-parts']?.[0]
        || work['published-online']?.['date-parts']?.[0]
        || work.issued?.['date-parts']?.[0];
    const year = Number(dateParts?.[0]) || 0;
    const venue = cleanStr(Array.isArray(work['container-title']) ? work['container-title'][0] : work['container-title']);
    const citedBy = Number(work['is-referenced-by-count']);
    return {
        paperID: doi || '',
        doi,
        title,
        authors,
        year: Number.isSafeInteger(year) && year >= 1800 && year <= 9999 ? year : 0,
        venue,
        abstract: stripJatsAbstract(work.abstract),
        citationCount: Number.isSafeInteger(citedBy) && citedBy >= 0 ? citedBy : null,
        source: 'Crossref',
    };
}

function emptyResult(fetchedAt) {
    return {
        status: 'unindexed',
        paperID: '',
        focusAbstract: '',
        references: [],
        truncated: false,
        fetchedAt,
    };
}

function cleanStr(value) {
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function normalizeTitleText(value) {
    return String(value || '')
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

function titleSimilarity(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1;
    const ta = new Set(a.split(' ').filter(Boolean));
    const tb = new Set(b.split(' ').filter(Boolean));
    if (!ta.size || !tb.size) return 0;
    let hits = 0;
    for (const token of ta) {
        if (tb.has(token)) hits += 1;
    }
    return hits / Math.max(ta.size, tb.size);
}
