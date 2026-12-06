/**
 * Extracts surrounding in-text citation sentences (and their active Markdown section heading)
 * from a seed paper's Markdown for a given cited reference node.
 */
export function extractCitationContexts(markdown, targetNode, { maxSnippets = 3 } = {}) {
    if (typeof markdown !== 'string' || !markdown.trim() || !targetNode) {
        return [];
    }
    const matchers = buildTargetMatchers(targetNode);
    if (!matchers.length) return [];

    const lines = markdown.replace(/\r\n?/gu, '\n').split('\n');
    const snippets = [];
    const seen = new Set();
    let currentSection = 'Document';
    let inFence = false;
    let inReferencesSection = false;

    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        if (/^(?:```|~~~)/u.test(line)) {
            inFence = !inFence;
            continue;
        }
        if (inFence) continue;
        const headingMatch = /^#{1,6}\s+(.+?)(?:\s+\^[A-Za-z0-9_-]+)?\s*$/u.exec(line);
        if (headingMatch) {
            currentSection = headingMatch[1].trim();
            inReferencesSection = /^(?:references|bibliography|works cited|literature cited)\b/iu.test(currentSection);
            continue;
        }
        if (inReferencesSection) continue;
        if (/^(?:\||<!--|!\[)/u.test(line)) continue;

        const cleanLine = stripObsidianFormatting(line);
        if (cleanLine.length < 20) continue;
        const sentences = splitIntoSentences(cleanLine);
        for (const sentence of sentences) {
            if (sentence.length < 18 || sentence.length > 520) continue;
            if (!matchers.some(rx => rx.test(sentence))) continue;
            const normKey = sentence.toLowerCase().slice(0, 120);
            if (seen.has(normKey)) continue;
            seen.add(normKey);
            snippets.push({
                section: currentSection,
                sentence: sentence.trim(),
            });
            if (snippets.length >= maxSnippets) return snippets;
        }
    }
    return snippets;
}

function buildTargetMatchers(node) {
    const matchers = [];
    const surnames = extractSurnames(node);
    const year = Number(node?.year);
    const hasYear = Number.isSafeInteger(year) && year >= 1000 && year <= 9999;

    if (surnames.length && hasYear) {
        const first = escapeRegex(surnames[0]);
        const y = escapeRegex(String(year));
        // Matches: "Hall (1988)", "(Hall 1988)", "(Hall, 1988)", "Hall and Jones (1988)", "Hall et al. (1988)", "Hall 1988a"
        matchers.push(new RegExp(`\\b${first}\\b[^.;\\n]{0,42}\\(?${y}[a-z]?\\)?`, 'iu'));
        if (surnames.length >= 2) {
            const second = escapeRegex(surnames[1]);
            matchers.push(new RegExp(`\\b${first}\\b[^.;\\n]{0,18}\\b${second}\\b[^.;\\n]{0,20}${y}[a-z]?`, 'iu'));
        }
    }
    if (node?.doi) {
        matchers.push(new RegExp(escapeRegex(String(node.doi).trim()), 'iu'));
    }
    if (Number.isSafeInteger(node?.refNumber) && node.refNumber > 0) {
        matchers.push(new RegExp(`\\[${node.refNumber}\\]`, 'u'));
    }
    return matchers;
}

function extractSurnames(node) {
    const authors = Array.isArray(node?.authors) ? node.authors : [];
    const surnames = [];
    for (const raw of authors) {
        const str = typeof raw === 'string'
            ? raw
            : (raw?.lastName || raw?.name || [raw?.firstName, raw?.lastName].filter(Boolean).join(' '));
        const cleaned = String(str || '').replace(/\s+/gu, ' ').trim();
        if (!cleaned) continue;
        if (cleaned.includes(',')) {
            const s = cleaned.split(',')[0].trim();
            if (s.length >= 2) surnames.push(s);
        }
        else {
            const parts = cleaned.split(' ').filter(Boolean);
            const last = parts.at(-1) || '';
            if (last.length >= 2) surnames.push(last);
        }
    }
    return surnames;
}

function stripObsidianFormatting(text) {
    return String(text || '')
        .replace(/\[\[#\^[^\]|]+\|([^\]]+)\]\]/gu, '$1')
        .replace(/\[\[[^\]|]+\|([^\]]+)\]\]/gu, '$1')
        .replace(/\[\[([^\]]+)\]\]/gu, '$1')
        .replace(/\s\^[A-Za-z0-9_-]+\b/gu, '')
        .replace(/\s+/gu, ' ')
        .trim();
}

function splitIntoSentences(paragraph) {
    const parts = String(paragraph || '').split(/(?<=[.!?])\s+(?=[A-Z0-9"'\u201c(])/u);
    return parts.length ? parts : [paragraph];
}

function escapeRegex(value) {
    return String(value || '').replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}
