import { extractISBNFromText, normalizeArxivID, normalizeDOI, normalizeISBN } from './citation-identifiers.js';
import { isBookLikeReference } from './book-isbn-resolver.js';
import { analyzeMarkdownCitations } from '../markdown/markdown-citations.js';

/**
 * Instant, offline citation-reference provider extracted from the paper's
 * cached Dinhtree Markdown bibliography. Guarantees immediate references even
 * for DOI-less working papers or when external APIs are rate-limited.
 */
export class PdfReferencesProvider {
    constructor({
        getMarkdownForItem = null,
        getCachedReferencesForItem = null,
    } = {}) {
        this.getMarkdownForItem = typeof getMarkdownForItem === 'function'
            ? getMarkdownForItem
            : async () => '';
        this.getCachedReferencesForItem = typeof getCachedReferencesForItem === 'function'
            ? getCachedReferencesForItem
            : async () => null;
    }

    supports(paper) {
        return Boolean(
            paper?.itemID !== undefined && paper?.itemID !== null
            || typeof paper?.markdown === 'string' && paper.markdown.trim()
        );
    }

    async fetchReferences({
        paper = null,
        papers = [],
        signal,
    } = {}) {
        if (signal?.aborted) {
            const err = new Error('The operation was aborted');
            err.name = 'AbortError';
            throw err;
        }
        const targets = paper ? [paper] : (Array.isArray(papers) ? papers : []);
        const records = [];
        for (const target of targets) {
            if (signal?.aborted) break;
            if (!target?.paperID && target?.itemID === undefined) continue;
            let extracted = [];
            if (target.itemID !== undefined && target.itemID !== null) {
                try {
                    const cached = await this.getCachedReferencesForItem(target.itemID);
                    if (Array.isArray(cached) && cached.length) {
                        extracted = cached.map((entry, idx) => {
                            const raw = cleanStr(entry.rawText || '');
                            const rawTitle = cleanStr(entry.title || '');
                            const cleanedTitle = (!rawTitle || /\((?:18|19|20)\d{2}[a-z]?\)/.test(rawTitle) || rawTitle === raw)
                                ? (extractTitleFromRawReference(raw || rawTitle) || rawTitle)
                                : rawTitle;
                            return {
                            paperID: entry.doi
                                ? `doi:${entry.doi}`
                                : (entry.isbn ? `isbn:${entry.isbn}` : (entry.arxivID ? `arxiv:${entry.arxivID}` : `pdf:${idx}`)),
                            title: cleanedTitle,
                            authors: Array.isArray(entry.authors) ? normalizeAuthors(entry.authors) : [],
                            year: Number(entry.year) || 0,
                            venue: cleanStr(entry.venue || ''),
                            abstract: cleanStr(entry.abstract || ''),
                            doi: normalizeDOI(entry.doi || entry.identifiers?.doi || ''),
                            arxivID: normalizeArxivID(entry.arxivID || entry.identifiers?.arxivID || ''),
                            isbn: normalizeISBN(entry.isbn || entry.identifiers?.isbn || ''),
                            itemType: entry.itemType || (entry.isbn ? 'book' : 'journalArticle'),
                            inTextCount: Number.isSafeInteger(entry.inTextCount) ? entry.inTextCount : 0,
                            pmid: cleanStr(entry.pmid || ''),
                            pdfURL: cleanStr(entry.pdfURL || ''),
                            rawText: cleanStr(entry.rawText || ''),
                            citationCount: Number.isSafeInteger(entry.citationCount) ? entry.citationCount : null,
                            identifiers: {
                                doi: normalizeDOI(entry.doi || entry.identifiers?.doi || ''),
                                arxivID: normalizeArxivID(entry.arxivID || entry.identifiers?.arxivID || ''),
                                isbn: normalizeISBN(entry.isbn || entry.identifiers?.isbn || ''),
                            },
                            sources: [...new Set(['pdf', ...(Array.isArray(entry.sources) ? entry.sources : []), ...(entry.source ? [entry.source] : [])])],
                            source: 'pdf',
                            order: idx,
                        }; });
                    }
                }
                catch {
                    // Fall back to markdown extraction below
                }
            }
            if (!extracted.length) {
                let markdown = typeof target.markdown === 'string' ? target.markdown : '';
                if (!markdown && target.itemID !== undefined && target.itemID !== null) {
                    try {
                        markdown = await this.getMarkdownForItem(target.itemID) || '';
                    }
                    catch {
                        markdown = '';
                    }
                }
                if (!markdown.trim()) continue;
                extracted = extractReferencesFromMarkdown(markdown);
            }
            if (!extracted.length) continue;

            const referenceDOIs = [];
            const referenceArxivIDs = [];
            const referenceISBNs = [];
            const seenDOI = new Set();
            const seenArxiv = new Set();
            const seenISBN = new Set();
            for (const entry of extracted) {
                if (entry.doi && !seenDOI.has(entry.doi)) {
                    seenDOI.add(entry.doi);
                    referenceDOIs.push(entry.doi);
                }
                if (entry.arxivID && !seenArxiv.has(entry.arxivID)) {
                    seenArxiv.add(entry.arxivID);
                    referenceArxivIDs.push(entry.arxivID);
                }
                if (entry.isbn && !seenISBN.has(entry.isbn)) {
                    seenISBN.add(entry.isbn);
                    referenceISBNs.push(entry.isbn);
                }
            }
            records.push({
                paperID: target.paperID || (target.doi ? `doi:${target.doi}` : (target.arxivID ? `arxiv:${target.arxivID}` : `local:${target.itemID}`)),
                matched: true,
                referenceCount: extracted.length,
                referenceDOIs,
                referenceArxivIDs,
                referenceISBNs,
                externalReferences: extracted,
                focusCitationCount: null,
                truncated: false,
            });
        }
        const first = records[0] || null;
        const unresolvedCount = first
            ? first.externalReferences.filter(e => !e.doi && !e.isbn && !e.arxivID && !e.openAlexID).length
            : 0;
        return {
            records,
            status: first ? 'fetched' : 'unindexed',
            paperID: first?.paperID || '',
            references: first ? first.externalReferences : [],
            citations: [],
            partial: false,
            unresolvedCount,
        };
    }
}

export function extractReferencesFromMarkdown(markdown) {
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
            paperID: doi ? `doi:${doi}` : (isbn ? `isbn:${isbn}` : (arxivID ? `arxiv:${arxivID}` : `pdf:${idx}`)),
            title: title || raw.slice(0, 200),
            authors,
            year,
            venue,
            abstract: '',
            doi,
            arxivID,
            isbn,
            itemType,
            inTextCount,
            pmid: '',
            pdfURL: '',
            rawText: raw,
            citationCount: null,
            identifiers: { doi, arxivID, isbn },
            source: 'pdf',
            order: idx,
        };
    }).filter(Boolean);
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

function extractTitleFromRawReference(raw) {
    if (!raw) return '';
    const cleaned = stripMarkdownFormatting(raw);
    const doubleQuoted = /["“]([^"”]{10,220})["”]/.exec(cleaned);
    if (doubleQuoted) return cleanStr(doubleQuoted[1].replace(/[.,;:]+$/, ''));
    const singleQuoted = /(?:^|[\s,;.(])['‘]([^'’]{10,220}?)['’](?=[.,;:\s)]|$)/.exec(cleaned);
    if (singleQuoted) return cleanStr(singleQuoted[1].replace(/[.,;:]+$/, ''));
    const afterYear = /\b(?:18|19|20)\d{2}[a-z]?\b[.):,]?\s+['"‘“]?([^.?!]{10,220})/.exec(cleaned);
    if (afterYear) {
        return cleanStr(afterYear[1].replace(/^[\s,;:'"‘“]+/, '').replace(/['"’”.,;:]+$/, ''));
    }
    return cleanStr(cleaned.slice(0, 180));
}

function extractAuthorsFromRaw(raw) {
    if (!raw) return [];
    const cleaned = stripMarkdownFormatting(raw);
    const beforeYear = /^([^(]{3,120}?)\s*\(?(?:18|19|20)\d{2}/.exec(cleaned);
    if (beforeYear) return [cleanStr(beforeYear[1].replace(/[.,]+$/, ''))];
    return [];
}

function extractYearFromRaw(raw) {
    const m = /\b((?:18|19|20)\d{2})\b/.exec(raw || '');
    return m ? Number(m[1]) : 0;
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

function cleanStr(value) {
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}
