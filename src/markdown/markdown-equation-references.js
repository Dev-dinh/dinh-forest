import { GFM, parser as markdownParser } from '@lezer/markdown';

const PARSER = markdownParser.configure(GFM);

const NUMBER_TOKEN = '[A-Za-z]?\\d+(?:\\.\\d+)?[a-z]?';
const EQUATION_DISPLAY_MATH = /\$\$([\s\S]+?)\$\$/gu;
const EQUATION_TAG_PATTERN = new RegExp(`\\\\tag\\{\\s*(${NUMBER_TOKEN})\\s*\\}`, 'u');
const TRAILING_EQ_INNER_PATTERN = new RegExp(`(?:\\\\q?quad|\\\\,|\\s)\\((${NUMBER_TOKEN})\\)\\s*$`, 'u');
const TRAILING_EQ_NUMBER_PATTERN = new RegExp(`^\\s*\\((${NUMBER_TOKEN})\\)`, 'u');
const EQUATION_IMAGE_LINE = /^ {0,3}!\[(?:Equation(?:\|[^\]\r\n]*)?|display-math)\]\(([^)\s]+)\)[ \t]*$/u;
const INLINE_EQ_MENTION_PATTERN = new RegExp(
    `\\b(?:Equations?|Eqs?\\.?|Expressions?|Identit(?:y|ies)|Formulas?)\\s*(?:\\((${NUMBER_TOKEN})\\)|(${NUMBER_TOKEN})(?!\\w))`,
    'giu'
);
const SDT_INTERNAL_LINK_PATTERN = /\[([^\]\r\n]{1,120})\]\(#(sdt-[0-9-]+)\)/gu;
const SDT_COMMENT_PATTERN = /<!--\s*sdt:\s*(sdt-[0-9-]+)\s*-->/u;

/**
 * Indexes numbered equations (display KaTeX with \tag{N} or trailing (N), and
 * SDT equation images) and matches inline references ("Eq. (15)",
 * "Equation (1)", or linked "[(1)](#sdt-...)").
 */
export function analyzeMarkdownEquationReferences(markdown) {
    const source = String(markdown || '');
    if (!source) return { targets: [], references: [] };

    const blockedRanges = collectBlockedRanges(source);
    const targets = new Map();
    const byNumber = new Map();
    const bySDTAnchor = new Map();

    const addTarget = target => {
        if (!target || targets.has(target.id)) return;
        targets.set(target.id, target);
        if (target.number && !byNumber.has(target.number.toLowerCase())) {
            byNumber.set(target.number.toLowerCase(), target);
        }
        if (target.sdtAnchorID && !bySDTAnchor.has(target.sdtAnchorID)) {
            bySDTAnchor.set(target.sdtAnchorID, target);
        }
    };

    for (const match of source.matchAll(EQUATION_DISPLAY_MATH)) {
        const from = match.index;
        const to = from + match[0].length;
        if (rangeOverlaps(from, to, blockedRanges)) continue;
        const inner = match[1];
        const tagMatch = EQUATION_TAG_PATTERN.exec(inner)
            || TRAILING_EQ_INNER_PATTERN.exec(inner);
        const afterText = source.slice(to, to + 32);
        const trailingMatch = !tagMatch ? TRAILING_EQ_NUMBER_PATTERN.exec(afterText) : null;
        const eqNumber = tagMatch?.[1] || trailingMatch?.[1] || '';
        const sdtAnchorID = findPrecedingSDTAnchor(source, from);
        if (!eqNumber && !sdtAnchorID) continue;
        const id = eqNumber ? `eq:${eqNumber.toLowerCase()}` : `eq:${sdtAnchorID}`;
        addTarget({
            id,
            number: eqNumber || sdtAnchorID,
            label: eqNumber ? `Equation (${eqNumber})` : 'Equation',
            source: match[0],
            from,
            to,
            sdtAnchorID,
        });
    }

    let offset = 0;
    const lines = source.split('\n');
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        const imgMatch = EQUATION_IMAGE_LINE.exec(trimmed);
        if (imgMatch) {
            const from = offset;
            const to = offset + line.length;
            const sdtAnchorID = findPrecedingSDTAnchor(source, from);
            const nextLine = (lines[i + 1] || '').trim();
            const inlineNum = new RegExp(`^\\((${NUMBER_TOKEN})\\)$`, 'u').exec(nextLine);
            const eqNumber = inlineNum?.[1] || '';
            if (eqNumber || sdtAnchorID) {
                const id = eqNumber ? `eq:${eqNumber.toLowerCase()}` : `eq:${sdtAnchorID}`;
                addTarget({
                    id,
                    number: eqNumber || sdtAnchorID,
                    label: eqNumber ? `Equation (${eqNumber})` : 'Equation',
                    source: trimmed,
                    from,
                    to,
                    sdtAnchorID,
                });
            }
        }
        offset += line.length + 1;
    }

    if (!targets.size) return { targets: [], references: [] };

    const targetSpans = [...targets.values()].map(target => ({
        from: target.from,
        to: target.to,
    }));
    const references = [];
    const seen = new Set();

    for (const match of source.matchAll(INLINE_EQ_MENTION_PATTERN)) {
        const eqNumber = match[1] || match[2];
        const target = byNumber.get(String(eqNumber || '').toLowerCase());
        if (!target) continue;
        const from = match.index;
        const to = from + match[0].length;
        if (rangeOverlaps(from, to, blockedRanges) || rangeOverlaps(from, to, targetSpans)) {
            continue;
        }
        const key = `${from}:${to}`;
        if (seen.has(key)) continue;
        seen.add(key);
        references.push({
            from,
            to,
            targetId: target.id,
            label: target.label,
        });
    }

    if (bySDTAnchor.size) {
        for (const match of source.matchAll(SDT_INTERNAL_LINK_PATTERN)) {
            const target = bySDTAnchor.get(match[2]);
            if (!target) continue;
            const from = match.index;
            const to = from + match[0].length;
            if (rangeOverlaps(from, to, blockedRanges) || rangeOverlaps(from, to, targetSpans)) {
                continue;
            }
            if (references.some(ref => ref.from <= from && ref.to >= to)) continue;
            const key = `${from}:${to}`;
            if (seen.has(key)) continue;
            seen.add(key);
            references.push({
                from,
                to,
                targetId: target.id,
                label: target.label,
            });
        }
    }

    references.sort((left, right) => left.from - right.from || left.to - right.to);
    return { targets: [...targets.values()], references };
}

function findPrecedingSDTAnchor(source, offset) {
    const windowStart = Math.max(0, offset - 120);
    const snippet = source.slice(windowStart, offset);
    const lines = snippet.split('\n').slice(-3);
    for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i].trim();
        if (!line) continue;
        const match = SDT_COMMENT_PATTERN.exec(line);
        if (match) return match[1];
        if (!/^<!--/u.test(line)) break;
    }
    return '';
}

function collectBlockedRanges(markdown) {
    const ranges = [];
    PARSER.parse(markdown).iterate({
        enter(node) {
            if ([
                'InlineCode',
                'FencedCode',
                'CodeBlock',
                'ATXHeading1',
                'ATXHeading2',
                'ATXHeading3',
                'ATXHeading4',
                'ATXHeading5',
                'ATXHeading6',
                'SetextHeading1',
                'SetextHeading2',
                'CommentBlock',
            ].includes(node.name)) {
                ranges.push({ from: node.from, to: node.to });
                return false;
            }
            return undefined;
        },
    });
    return ranges;
}

function rangeOverlaps(from, to, ranges) {
    return ranges.some(range => from < range.to && to > range.from);
}
