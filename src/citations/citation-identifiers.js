const MAX_IDENTIFIER_INPUT_LENGTH = 4_096;
const MAX_EXTRA_LENGTH = 16 * 1_024;
const DEFAULT_MAX_TITLE_LENGTH = 512;
const DEFAULT_MAX_AUTHOR_LENGTH = 512;
const DEFAULT_MAX_AUTHORS = 100;
const DOI_PATTERN = /^10\.\d{4,9}\/[!#$%&'*+./0-9:;<=>?@A-Z[\]^_`a-z{|}~-]+$/;
const CURRENT_ARXIV_PATTERN = /^\d{4}\.\d{4,5}$/;
const LEGACY_ARXIV_PATTERN = /^[a-z][a-z0-9.-]*\/[0-9]{7}$/;
const OPENALEX_ID_PATTERN = /^W[1-9]\d*$/i;
const ISBN_LINE_PATTERN = /(?:^|[\s;,([\]])ISBN(?:-?(?:10|13))?\s*[:#]?\s*([0-9Xx][0-9Xx\s-]{8,20}[0-9Xx])/gi;

export function normalizeDOI(value) {
    let normalized = boundedString(value, MAX_IDENTIFIER_INPUT_LENGTH).trim();
    normalized = normalized
        .replace(/^doi\s*:\s*/i, '')
        .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
        .trim();
    if (normalized.startsWith('<') && normalized.endsWith('>')) {
        normalized = normalized.slice(1, -1).trim();
    }
    if (!DOI_PATTERN.test(normalized)) return '';
    return normalized.toLowerCase();
}

export function normalizeArxivID(value) {
    let normalized = boundedString(value, MAX_IDENTIFIER_INPUT_LENGTH).trim();
    normalized = normalized
        .replace(/^arxiv(?:\s+id)?\s*:\s*/i, '')
        .replace(/^https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|pdf)\//i, '')
        .replace(/[?#].*$/, '')
        .replace(/\.pdf$/i, '')
        .replace(/v\d+$/i, '')
        .trim()
        .toLowerCase();
    if (!CURRENT_ARXIV_PATTERN.test(normalized)
        && !LEGACY_ARXIV_PATTERN.test(normalized)) {
        return '';
    }
    return normalized;
}

export function normalizeOpenAlexID(value) {
    const normalized = boundedString(value, MAX_IDENTIFIER_INPUT_LENGTH)
        .trim()
        .replace(/^https?:\/\/openalex\.org\//i, '')
        .trim();
    return OPENALEX_ID_PATTERN.test(normalized)
        ? normalized.toUpperCase()
        : '';
}

export function normalizeISBN(value) {
    const raw = boundedString(value, MAX_IDENTIFIER_INPUT_LENGTH)
        .trim()
        .replace(/^isbn(?:-?(?:10|13))?\s*[:#]?\s*/i, '')
        .toUpperCase()
        .replace(/[^0-9X]/g, '');
    if (raw.length === 10) {
        if (!/^\d{9}[0-9X]$/.test(raw)) return '';
        let sum = 0;
        for (let i = 0; i < 10; i++) {
            const digit = raw[i] === 'X' ? 10 : Number(raw[i]);
            sum += digit * (10 - i);
        }
        return sum % 11 === 0 ? raw : '';
    }
    if (raw.length === 13 && /^\d{13}$/.test(raw)) {
        let sum = 0;
        for (let i = 0; i < 12; i++) {
            sum += Number(raw[i]) * (i % 2 === 0 ? 1 : 3);
        }
        const check = (10 - (sum % 10)) % 10;
        return check === Number(raw[12]) ? raw : '';
    }
    return '';
}

export function extractISBNFromText(text) {
    const source = boundedString(text, MAX_EXTRA_LENGTH);
    if (!source) return '';
    ISBN_LINE_PATTERN.lastIndex = 0;
    let match;
    while ((match = ISBN_LINE_PATTERN.exec(source)) !== null) {
        const candidate = normalizeISBN(match[1]);
        if (candidate) return candidate;
    }
    return '';
}

export function extractCitationIdentifiers({ doi = '', isbn = '', extra = '' } = {}) {
    const source = boundedString(extra, MAX_EXTRA_LENGTH);
    let normalizedDOI = normalizeDOI(doi);
    let normalizedISBN = normalizeISBN(isbn);
    let arxivID = '';
    for (const rawLine of source.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!normalizedDOI) {
            const doiMatch = /^(?:doi\s*:\s*|https?:\/\/(?:dx\.)?doi\.org\/)(\S+)$/i
                .exec(line);
            if (doiMatch) normalizedDOI = normalizeDOI(doiMatch[1]);
        }
        if (!arxivID) {
            const arxivMatch = /^(?:arxiv(?:\s+id)?\s*:\s*)(\S+)(?:\s+\[[A-Za-z0-9.-]+\])?$/i
                .exec(line)
                || /^(https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|pdf)\/\S+)$/i
                    .exec(line);
            if (arxivMatch) arxivID = normalizeArxivID(arxivMatch[1]);
        }
        if (!normalizedISBN) {
            const isbnMatch = /^isbn(?:-?(?:10|13))?\s*[:#]?\s*(.+)$/i.exec(line);
            if (isbnMatch) normalizedISBN = normalizeISBN(isbnMatch[1]);
        }
        if (normalizedDOI && arxivID && normalizedISBN) break;
    }
    if (!normalizedISBN && source) {
        normalizedISBN = extractISBNFromText(source);
    }
    return {
        doi: normalizedDOI,
        arxivID,
        ...(normalizedISBN ? { isbn: normalizedISBN } : {}),
    };
}

export function normalizeSemanticScholarPaper(value, {
    maxTitleLength = DEFAULT_MAX_TITLE_LENGTH,
    maxAuthorLength = DEFAULT_MAX_AUTHOR_LENGTH,
    maxAuthors = DEFAULT_MAX_AUTHORS,
} = {}) {
    if (!value || typeof value !== 'object') return null;
    const paperID = boundedString(
        value.paperId ?? value.paperID,
        MAX_IDENTIFIER_INPUT_LENGTH
    ).trim();
    if (!paperID || !/^[A-Za-z0-9._:-]+$/.test(paperID)) return null;
    const title = collapseWhitespace(
        boundedString(value.title, normalizedLimit(maxTitleLength, 1, 4_096))
    );
    const rawYear = Number(value.year);
    const year = Number.isSafeInteger(rawYear) && rawYear >= 0 && rawYear <= 9999
        ? rawYear
        : 0;
    const externalIDs = value.externalIds && typeof value.externalIds === 'object'
        ? value.externalIds
        : {};
    const authors = Array.isArray(value.authors)
        ? value.authors.slice(0, normalizedLimit(maxAuthors, 0, 1_000))
            .map(author => collapseWhitespace(boundedString(
                author?.name,
                normalizedLimit(maxAuthorLength, 1, 4_096)
            )))
            .filter(Boolean)
        : [];
    const abstract = typeof value.abstract === 'string'
        ? value.abstract.replace(/\s+/g, ' ').trim().slice(0, 4_000)
        : '';
    return {
        paperID,
        title,
        year,
        doi: normalizeDOI(externalIDs.DOI),
        arxivID: normalizeArxivID(externalIDs.ArXiv),
        authors,
        ...(abstract ? { abstract } : {}),
    };
}

function boundedString(value, maximum) {
    return typeof value === 'string' ? value.slice(0, maximum) : '';
}

function collapseWhitespace(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
}

function normalizedLimit(value, minimum, maximum) {
    return Number.isSafeInteger(value)
        ? Math.max(minimum, Math.min(value, maximum))
        : maximum;
}
