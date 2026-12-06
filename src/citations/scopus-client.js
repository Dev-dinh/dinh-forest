import { normalizeDOI } from './citation-identifiers.js';
import { CitationProviderRequest } from './citation-provider-request.js';

const DEFAULT_API_BASE = 'https://api.elsevier.com/content';
const SCOPUS_KEY_PREFS = Object.freeze([
    'extensions.dinhtree.scopusApiKey',
    'extensions.zotero.zotopsi.scopusApiKey',
    'extensions.lgfetcher.scopus.apiKey',
]);

export function readScopusApiKey(zotero) {
    const prefs = zotero?.Prefs;
    if (!prefs?.get) return '';
    for (const pref of SCOPUS_KEY_PREFS) {
        try {
            const value = String(prefs.get(pref, true) || '').trim();
            if (value) return value;
        }
        catch {
            // Ignore unreadable optional pref branch.
        }
    }
    return '';
}

export class ScopusClient {
    constructor({
        apiBase = DEFAULT_API_BASE,
        now = Date.now,
        instToken = '',
        getInstToken = null,
        getApiKey = null,
        rateLimiter = null,
        ...requestOptions
    } = {}) {
        this.apiBase = String(apiBase || DEFAULT_API_BASE).replace(/\/$/, '');
        this.now = now;
        this.instToken = String(instToken || '').trim();
        this.getInstToken = typeof getInstToken === 'function' ? getInstToken : null;
        this.getApiKey = typeof getApiKey === 'function' ? getApiKey : null;
        this.rateLimiter = rateLimiter;
        this.request = new CitationProviderRequest({
            providerName: 'Scopus',
            errorPrefix: 'SCOPUS',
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

    async fetchReferences({
        doi = '',
        apiKey = '',
        instToken = '',
        signal,
        onRetry = () => {},
    } = {}) {
        const key = String(apiKey || this.getApiKey?.() || '').trim();
        const token = String(instToken || this.getInstToken?.() || this.instToken || '').trim();
        const normalizedDOI = normalizeDOI(doi);
        if (!key || !normalizedDOI) {
            return emptyScopusResult('unavailable', 'references', this.now());
        }
        const url = `${this.apiBase}/abstract/doi/${encodeURIComponent(normalizedDOI)}?view=REF`;
        let payload;
        try {
            const op = () => this.request.getJSON(url, {
                headers: scopusHeaders(key, token),
                signal,
                onRetry,
            });
            payload = this.rateLimiter?.schedule ? await this.rateLimiter.schedule(op, { signal }) : await op();
        }
        catch (error) {
            if (isAuthScopusError(error)) {
                return {
                    ...emptyScopusResult('auth-required', 'references', this.now()),
                    skippedReason: 'inst-token-required',
                };
            }
            if (isNonFatalScopusError(error)) {
                return emptyScopusResult('unavailable', 'references', this.now());
            }
            throw error;
        }
        const bib = payload?.['abstracts-retrieval-response']?.item?.bibrecord?.tail?.bibliography;
        const rawRefs = asArray(bib?.reference);
        if (!rawRefs.length) {
            return emptyScopusResult('unindexed', 'references', this.now());
        }
        const references = rawRefs.map(parseScopusReferenceEntry).filter(Boolean);
        return {
            status: references.length ? 'fetched' : 'unindexed',
            references,
            truncated: false,
            fetchedAt: this.now(),
        };
    }

    async fetchCitations({
        doi = '',
        title = '',
        firstAuthorSurname = '',
        year = 0,
        apiKey = '',
        instToken = '',
        signal,
        onRetry = () => {},
    } = {}) {
        const key = String(apiKey || this.getApiKey?.() || '').trim();
        const token = String(instToken || this.getInstToken?.() || this.instToken || '').trim();
        if (!key) {
            return emptyScopusResult('unavailable', 'citations', this.now());
        }
        const queries = buildCitationQueries({ doi, title, firstAuthorSurname, year });
        if (!queries.length) {
            return emptyScopusResult('unindexed', 'citations', this.now());
        }

        for (const query of queries) {
            const entries = [];
            let total = 0;
            let pageFailed = false;
            for (let page = 0; page < 3; page += 1) {
                const start = page * 25;
                if (page > 0 && entries.length >= total) break;
                const params = new URLSearchParams({
                    query,
                    count: '25',
                    start: String(start),
                    view: 'STANDARD',
                });
                const url = `${this.apiBase}/search/scopus?${params}`;
                let payload;
                try {
                    const op = () => this.request.getJSON(url, {
                        headers: scopusHeaders(key, token),
                        signal,
                        onRetry,
                    });
                    payload = this.rateLimiter?.schedule ? await this.rateLimiter.schedule(op, { signal }) : await op();
                }
                catch (error) {
                    if (isNonFatalScopusError(error)) {
                        pageFailed = page === 0;
                        break;
                    }
                    throw error;
                }
                total = Number(payload?.['search-results']?.['opensearch:totalResults']) || total;
                const batch = asArray(payload?.['search-results']?.entry)
                    .map(parseScopusSearchEntry)
                    .filter(Boolean);
                if (!batch.length) break;
                entries.push(...batch);
            }
            if (pageFailed && !entries.length) {
                return emptyScopusResult('unavailable', 'citations', this.now());
            }
            if (entries.length) {
                return {
                    status: 'fetched',
                    citations: entries,
                    focusCitationCount: total > entries.length ? total : entries.length,
                    truncated: total > entries.length,
                    fetchedAt: this.now(),
                };
            }
        }
        return emptyScopusResult('unindexed', 'citations', this.now());
    }

    async fetchWorkMetadata({
        doi = '',
        title = '',
        apiKey = '',
        instToken = '',
        signal,
        onRetry = () => {},
    } = {}) {
        const key = String(apiKey || this.getApiKey?.() || '').trim();
        const token = String(instToken || this.getInstToken?.() || this.instToken || '').trim();
        if (!key) return null;
        const normalizedDOI = normalizeDOI(doi);
        const cleanTitle = String(title || '').replace(/["'()[\]{}:;]/g, ' ').replace(/\s+/g, ' ').trim();
        const query = normalizedDOI
            ? `DOI("${normalizedDOI}")`
            : cleanTitle.length >= 12 ? `TITLE("${cleanTitle.slice(0, 220)}")` : '';
        if (!query) return null;
        try {
            const params = new URLSearchParams({ query, count: '1', start: '0', view: 'STANDARD' });
            const op = () => this.request.getJSON(`${this.apiBase}/search/scopus?${params}`, {
                headers: scopusHeaders(key, token),
                signal,
                onRetry,
            });
            const payload = this.rateLimiter?.schedule ? await this.rateLimiter.schedule(op, { signal }) : await op();
            const first = asArray(payload?.['search-results']?.entry)[0];
            return parseScopusSearchEntry(first);
        }
        catch {
            return null;
        }
    }
}

function buildCitationQueries({ doi, title, firstAuthorSurname, year }) {
    const queries = [];
    const normalizedDOI = normalizeDOI(doi);
    if (normalizedDOI) {
        queries.push(`REF("${normalizedDOI}")`);
    }
    const cleanTitle = String(title || '')
        .replace(/["'()[\]{}:;]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (cleanTitle.length >= 12) {
        queries.push(`REFTITLE("${cleanTitle.slice(0, 220)}")`);
    }
    const cleanSurname = String(firstAuthorSurname || '').replace(/[^A-Za-zÀ-ÖØ-öø-ÿ-]/g, '').trim();
    const numericYear = Number(year);
    if (cleanSurname && Number.isSafeInteger(numericYear) && numericYear >= 1800) {
        const keywords = cleanTitle
            .split(' ')
            .filter(w => w.length >= 4)
            .slice(0, 4)
            .join(' ');
        if (keywords) {
            queries.push(`REF(${cleanSurname} ${numericYear} ${keywords})`);
        }
    }
    return queries;
}

function parseScopusReferenceEntry(ref) {
    if (!ref || typeof ref !== 'object') return null;
    const info = ref['ref-info'] || {};
    const titleObj = info['ref-title'];
    const title = cleanText(
        titleObj?.['ref-titletext']
        || (typeof titleObj === 'string' ? titleObj : '')
    );
    const venue = cleanText(info['ref-sourcetitle']);
    const rawYear = Number(info['ref-publicationyear']?.['@first']);
    const year = Number.isSafeInteger(rawYear) && rawYear >= 1800 && rawYear <= 9999 ? rawYear : 0;

    const authors = asArray(info['ref-authors']?.author).map(author => {
        const surname = cleanText(author?.['ce:surname']);
        const initials = cleanText(author?.['ce:initials'] || author?.['ce:given-name']);
        return [surname, initials].filter(Boolean).join(', ');
    }).filter(Boolean);

    const itemIDs = asArray(info['refd-itemidlist']?.itemid);
    let doi = '';
    let scopusEID = '';
    for (const idItem of itemIDs) {
        const idType = String(idItem?.['@idtype'] || '').toUpperCase();
        const val = cleanText(idItem?.['$'] ?? (typeof idItem === 'string' ? idItem : ''));
        if (!doi && idType === 'DOI') doi = normalizeDOI(val);
        if (!scopusEID && idType === 'SGR' && val) scopusEID = val;
    }
    const rawText = cleanText(ref['ref-fulltext']);
    const resolvedTitle = title || (rawText ? rawText.slice(0, 240) : '');
    if (!resolvedTitle && !doi) return null;
    return {
        paperID: scopusEID ? `SCOPUS:${scopusEID}` : '',
        title: resolvedTitle,
        authors,
        year,
        venue,
        doi,
        rawText,
        citationCount: null,
        source: 'Scopus',
    };
}

function parseScopusSearchEntry(entry) {
    if (!entry || typeof entry !== 'object' || entry.error) return null;
    const title = cleanText(entry['dc:title']);
    const doi = normalizeDOI(entry['prism:doi']);
    if (!title && !doi) return null;
    const rawDate = String(entry['prism:coverDate'] || '');
    const yearMatch = /^(\d{4})/.exec(rawDate);
    const year = yearMatch ? Number(yearMatch[1]) : 0;
    const creator = cleanText(entry['dc:creator']);
    const citedBy = Number(entry['citedby-count']);
    const abstract = cleanText(entry['dc:description']).slice(0, 4_000);
    return {
        paperID: cleanText(entry.eid) || '',
        title,
        authors: creator ? [creator] : [],
        year,
        venue: cleanText(entry['prism:publicationName']),
        abstract,
        doi,
        citationCount: Number.isSafeInteger(citedBy) && citedBy >= 0 ? citedBy : null,
        source: 'Scopus',
    };
}

function scopusHeaders(apiKey, instToken = '') {
    const headers = {
        'X-ELS-APIKey': apiKey,
        Accept: 'application/json',
    };
    if (instToken) headers['X-ELS-Insttoken'] = instToken;
    return headers;
}

function isAuthScopusError(error) {
    return error?.code === 'SCOPUS_HTTP_ERROR' && (error.status === 401 || error.status === 403);
}

function isNonFatalScopusError(error) {
    return error?.code === 'SCOPUS_HTTP_ERROR'
        && [400, 401, 403, 404].includes(error.status);
}

function emptyScopusResult(status, field, fetchedAt) {
    return {
        status,
        [field]: [],
        truncated: false,
        fetchedAt,
    };
}

function asArray(value) {
    if (Array.isArray(value)) return value;
    return value && typeof value === 'object' ? [value] : [];
}

function cleanText(value) {
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}
