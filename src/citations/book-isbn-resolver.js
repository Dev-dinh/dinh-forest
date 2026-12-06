import { normalizeDOI, normalizeISBN } from './citation-identifiers.js';

const BOOK_PUBLISHER_OR_CUE_PATTERN = /\b(?:university press|press|edition|ed\.|eds\.|cambridge|oxford|harvard|princeton|stanford|chicago|yale|mit press|routledge|springer|palgrave|wiley|polity|penguin|verso|monthly review|haymarket|sage|elsevier|macmillan|bloomsbury|chap\.|chapter|monograph|handbook|companion)\b/iu;
const JOURNAL_VOLUME_ISSUE_PATTERN = /\b\d+\s*\(\s*\d+\s*\)\s*[,:]\s*\d+/u;
const STOPWORDS = new Set(['the', 'a', 'an', 'of', 'in', 'on', 'at', 'to', 'for', 'and', 'or', 'by', 'with', 'from', 'as']);

/**
 * Heuristic check identifying book, monograph, or chapter references so ISBN
 * resolution can complement DOI/journal search.
 */
export function isBookLikeReference(ref = {}) {
    if (!ref || typeof ref !== 'object') return false;
    if (ref.isbn || ref.identifiers?.isbn) return true;
    const itemType = String(ref.itemType || ref.metadata?.itemType || '').toLowerCase();
    if (itemType === 'book' || itemType === 'booksection') return true;
    if (ref.doi || ref.identifiers?.doi) return false;
    const raw = `${ref.venue || ''} ${ref.rawText || ref.text || ''}`;
    if (JOURNAL_VOLUME_ISSUE_PATTERN.test(raw)) return false;
    return BOOK_PUBLISHER_OR_CUE_PATTERN.test(raw);
}

/**
 * Resolves ISBN / DOI metadata for book and monograph citations via Crossref
 * book filters and OpenLibrary search without requiring API keys.
 */
export function createBookISBNResolver({
    fetch = globalThis.fetch?.bind(globalThis),
    crossrefClient = null,
    requestTimeoutMs = 7_000,
} = {}) {
    async function resolveViaCrossref({ title, authors, year, signal }) {
        if (typeof fetch !== 'function' && typeof crossrefClient?.searchBibliographic !== 'function') {
            return null;
        }
        const firstAuthor = extractSurname(authors?.[0]);
        const queryParts = [cleanStr(title), firstAuthor, year ? String(year) : ''].filter(Boolean);
        if (!queryParts.length) return null;

        let candidates = [];
        if (typeof fetch === 'function') {
            const url = new URL('https://api.crossref.org/works');
            url.searchParams.set('query.bibliographic', queryParts.join(' '));
            url.searchParams.set('filter', 'type:book,type:monograph,type:edited-book,type:book-chapter');
            url.searchParams.set('rows', '3');
            const json = await fetchJSON(fetch, url.toString(), { requestTimeoutMs, signal });
            const items = Array.isArray(json?.message?.items) ? json.message.items : [];
            candidates = items.map(item => {
                const isbns = Array.isArray(item?.ISBN) ? item.ISBN : [];
                const validISBN = isbns.map(normalizeISBN).find(Boolean) || '';
                const doi = normalizeDOI(item?.DOI || '');
                const pubYear = Number(
                    item?.published?.['date-parts']?.[0]?.[0]
                    || item?.['published-print']?.['date-parts']?.[0]?.[0]
                    || item?.['published-online']?.['date-parts']?.[0]?.[0]
                    || 0
                );
                return {
                    title: cleanStr(Array.isArray(item?.title) ? item.title[0] : item?.title),
                    authors: Array.isArray(item?.author)
                        ? item.author.slice(0, 12).map(a => [a.given, a.family].filter(Boolean).join(' ').trim()).filter(Boolean)
                        : [],
                    year: pubYear,
                    isbn: validISBN,
                    doi,
                    publisher: cleanStr(item?.publisher || ''),
                    itemType: 'book',
                    source: 'Crossref',
                };
            });
        }

        const matched = pickBestBookCandidate(candidates, { title, authors, year });
        return matched && (matched.isbn || matched.doi) ? matched : null;
    }

    async function resolveViaOpenLibrary({ title, authors, year, signal }) {
        if (typeof fetch !== 'function') return null;
        const cleanTitle = cleanStr(title);
        if (cleanTitle.length < 4) return null;
        const firstAuthor = extractSurname(authors?.[0]);
        const url = new URL('https://openlibrary.org/search.json');
        url.searchParams.set('title', cleanTitle);
        if (firstAuthor) url.searchParams.set('author', firstAuthor);
        url.searchParams.set('limit', '3');
        url.searchParams.set('fields', 'title,author_name,first_publish_year,isbn,publisher');
        const json = await fetchJSON(fetch, url.toString(), { requestTimeoutMs, signal });
        const docs = Array.isArray(json?.docs) ? json.docs : [];
        const candidates = docs.map(doc => {
            const isbns = Array.isArray(doc?.isbn) ? doc.isbn : [];
            // Prefer 13-digit ISBN if available
            const sortedISBNs = [...isbns].sort((a, b) => String(b).length - String(a).length);
            const validISBN = sortedISBNs.map(normalizeISBN).find(Boolean) || '';
            return {
                title: cleanStr(doc?.title || ''),
                authors: Array.isArray(doc?.author_name) ? doc.author_name.slice(0, 10) : [],
                year: Number(doc?.first_publish_year) || 0,
                isbn: validISBN,
                doi: '',
                publisher: cleanStr(Array.isArray(doc?.publisher) ? doc.publisher[0] : ''),
                itemType: 'book',
                source: 'OpenLibrary',
            };
        });
        const matched = pickBestBookCandidate(candidates, { title: cleanTitle, authors, year });
        return matched && matched.isbn ? matched : null;
    }

    async function resolveBook({ title = '', authors = [], year = 0, rawText = '', signal } = {}) {
        throwIfAborted(signal);
        const queryTitle = cleanStr(title) || extractTitleFallback(rawText);
        if (queryTitle.length < 4) return null;
        try {
            const cr = await resolveViaCrossref({ title: queryTitle, authors, year, signal });
            if (cr?.isbn && cr?.doi) return cr;
            const ol = await resolveViaOpenLibrary({ title: queryTitle, authors, year, signal });
            if (cr && ol) {
                return {
                    ...cr,
                    isbn: cr.isbn || ol.isbn,
                    publisher: cr.publisher || ol.publisher,
                    source: cr.isbn ? cr.source : ol.source,
                };
            }
            return cr || ol || null;
        }
        catch (err) {
            if (err?.name === 'AbortError' || signal?.aborted) throw err;
            return null;
        }
    }

    return { resolveBook };
}

function pickBestBookCandidate(candidates, { title, authors, year }) {
    const queryTokens = significantTokens(title);
    if (!queryTokens.size) return null;
    const querySurname = normalizeToken(extractSurname(authors?.[0]));
    const targetYear = Number(year) || 0;
    let best = null;
    let bestScore = 0;

    for (const candidate of candidates || []) {
        if (!candidate?.title || (!candidate.isbn && !candidate.doi)) continue;
        const candTokens = significantTokens(candidate.title);
        const overlap = tokenOverlap(queryTokens, candTokens);
        if (overlap < 0.7) continue;

        let authorMatch = true;
        if (querySurname && candidate.authors?.length) {
            const candSurnames = candidate.authors.map(a => normalizeToken(extractSurname(a)));
            authorMatch = candSurnames.some(s => s && (s === querySurname || s.includes(querySurname) || querySurname.includes(s)));
        }
        if (!authorMatch) continue;

        // Editions/reprints can differ slightly in year, allow ±5 years or unknown year
        if (targetYear && candidate.year && Math.abs(targetYear - candidate.year) > 5) {
            continue;
        }

        const score = overlap + (candidate.isbn ? 0.15 : 0) + (candidate.doi ? 0.05 : 0);
        if (score > bestScore) {
            bestScore = score;
            best = candidate;
        }
    }
    return best;
}

async function fetchJSON(fetchFn, url, { requestTimeoutMs, signal }) {
    const timeoutController = typeof AbortController === 'function' ? new AbortController() : null;
    const relay = () => timeoutController?.abort?.(signal?.reason);
    signal?.addEventListener?.('abort', relay, { once: true });
    const timer = timeoutController && typeof setTimeout === 'function'
        ? setTimeout(() => timeoutController.abort(), requestTimeoutMs)
        : null;
    try {
        const res = await fetchFn(url, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: timeoutController?.signal || signal,
        });
        if (!res?.ok) return null;
        return await res.json();
    }
    catch (err) {
        if (signal?.aborted) throw err;
        return null;
    }
    finally {
        if (timer) clearTimeout(timer);
        signal?.removeEventListener?.('abort', relay);
    }
}

function significantTokens(text) {
    const cleaned = String(text || '')
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
        .trim();
    return new Set(cleaned.split(/\s+/u).filter(t => t.length >= 2 && !STOPWORDS.has(t)));
}

function tokenOverlap(a, b) {
    if (!a.size || !b.size) return 0;
    let hits = 0;
    for (const token of a) {
        if (b.has(token)) hits += 1;
    }
    // Use containment denominator so subtitles on API book titles still match cleanly
    return hits / Math.min(a.size, b.size);
}

function normalizeToken(value) {
    return String(value || '')
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '')
        .trim();
}

function extractSurname(author) {
    const raw = typeof author === 'string' ? author : (author?.lastName || author?.name || '');
    const cleaned = cleanStr(raw);
    if (!cleaned) return '';
    if (cleaned.includes(',')) return cleanStr(cleaned.split(',')[0]);
    const parts = cleaned.split(/\s+/u);
    return parts[parts.length - 1] || '';
}

function extractTitleFallback(rawText) {
    const cleaned = cleanStr(rawText);
    const afterYear = /\b(?:18|19|20)\d{2}[a-z]?\b[.):,\s]+([^.?!]{6,180})/u.exec(cleaned);
    return afterYear ? cleanStr(afterYear[1]) : cleaned.slice(0, 140);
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
