import {
    findAcademicTableGroups,
    parseAcademicTableCaption,
} from './markdown-figures.js';
import {
    ACADEMIC_REFERENCE_IDENTIFIER_SOURCE,
    analyzeMarkdownLabeledReferences,
    locateMarkdownTargetLabel,
    normalizeReferenceIdentifier,
} from './markdown-reference-analysis.js';

const TABLE_LABEL_PATTERN = new RegExp(
    `^table[ \\t]+(${ACADEMIC_REFERENCE_IDENTIFIER_SOURCE})`,
    'iu'
);
const TABLE_REFERENCE_PATTERN = new RegExp(
    `\\btable[ \\t]+(${ACADEMIC_REFERENCE_IDENTIFIER_SOURCE})\\b`,
    'giu'
);
const TABLE_PLACEHOLDER_IMAGE_PATTERN = /^!\[[ \t]*(?:table|image|figure|fig\.?)?[ \t]*\]\([^\r\n]+\)$/iu;

export function analyzeMarkdownTableReferences(markdown) {
    const source = String(markdown || '');
    const groups = findAcademicTableGroups(source);
    const objects = [...groups, ...findCaptionedTableImageGroups(source, groups)];
    return analyzeMarkdownLabeledReferences(source, {
        objects,
        keyForObject: group => tableKey(group.caption.label),
        createTarget: tableTarget,
        referencePattern: TABLE_REFERENCE_PATTERN,
    });
}

function isSkippableTableImageSeparator(text) {
    const trimmed = String(text || '').trim();
    if (!trimmed) return true;
    return /^<!--\s*(?:sdt|zotero-page)\b[^>]*-->$/iu.test(trimmed)
        || /^<span\b[^>]*\bid=["']sdt-[^"']+["'][^>]*>\s*<\/span>$/iu.test(trimmed);
}

function findCaptionedTableImageGroups(markdown, existingGroups) {
    const rawLines = markdown.match(/[^\r\n]*(?:\r\n|\n|$)/g) || [];
    const lines = [];
    let offset = 0;
    for (const raw of rawLines) {
        const ending = /\r?\n$/.exec(raw)?.[0] || '';
        const text = raw.slice(0, raw.length - ending.length);
        lines.push({ text, from: offset, to: offset + text.length });
        offset += raw.length;
    }
    const insideExisting = pos => existingGroups.some(
        group => pos >= group.from && pos <= group.to
    );
    const imageGroups = [];
    let activeFence = null;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const fence = /^ {0,3}(`{3,}|~{3,})/.exec(line.text);
        if (activeFence) {
            if (fence && fence[1][0] === activeFence[0] && fence[1].length >= activeFence.length) {
                activeFence = null;
            }
            continue;
        }
        if (fence) {
            activeFence = fence[1];
            continue;
        }
        if (insideExisting(line.from)) continue;

        const caption = parseAcademicTableCaption(line.text);
        if (caption) {
            let cursor = i + 1;
            let subtitle = '';
            while (cursor < lines.length && isSkippableTableImageSeparator(lines[cursor].text)) {
                cursor++;
            }
            const maybeSubtitle = lines[cursor]?.text?.trim() || '';
            if (maybeSubtitle
                && !parseAcademicTableCaption(maybeSubtitle)
                && (/^\([^()]{1,120}\)$/u.test(maybeSubtitle)
                    || /^\*[^*\n]{1,120}\*$/u.test(maybeSubtitle))) {
                subtitle = maybeSubtitle.replace(/^\*([^*\n]+)\*$/u, '$1').trim();
                cursor++;
                while (cursor < lines.length && isSkippableTableImageSeparator(lines[cursor].text)) {
                    cursor++;
                }
            }
            const imgText = lines[cursor]?.text?.trim() || '';
            if (cursor < lines.length
                && !insideExisting(lines[cursor].from)
                && TABLE_PLACEHOLDER_IMAGE_PATTERN.test(imgText)) {
                imageGroups.push({
                    from: line.from,
                    to: lines[cursor].to,
                    caption: subtitle
                        ? {
                            ...caption,
                            text: `${caption.text} ${subtitle}`,
                            description: caption.description
                                ? `${caption.description} ${subtitle}`
                                : subtitle,
                        }
                        : caption,
                    table: {
                        kind: 'image',
                        from: lines[cursor].from,
                        to: lines[cursor].to,
                        source: imgText,
                    },
                });
                i = cursor;
                continue;
            }
        }

        const imgText = line.text.trim();
        if (TABLE_PLACEHOLDER_IMAGE_PATTERN.test(imgText)) {
            let cursor = i + 1;
            while (cursor < lines.length && isSkippableTableImageSeparator(lines[cursor].text)) {
                cursor++;
            }
            const trailingCaption = cursor < lines.length && !insideExisting(lines[cursor].from)
                ? parseAcademicTableCaption(lines[cursor].text)
                : null;
            if (trailingCaption) {
                imageGroups.push({
                    from: line.from,
                    to: lines[cursor].to,
                    caption: trailingCaption,
                    table: {
                        kind: 'image',
                        from: line.from,
                        to: line.to,
                        source: imgText,
                    },
                });
                i = cursor;
            }
        }
    }
    return imageGroups;
}

function tableTarget(key, group, markdown) {
    const labelRange = locateMarkdownTargetLabel(markdown, {
        label: group.caption.label,
        caption: group.caption.text,
        from: group.from,
        to: group.to,
        excludedRanges: [group.table],
    });
    return {
        id: `table:${key}`,
        key,
        label: group.caption.label,
        labelFrom: labelRange?.from ?? null,
        labelTo: labelRange?.to ?? null,
        caption: group.caption.text,
        from: group.from,
        to: group.to,
        table: group.table,
    };
}

function tableKey(label) {
    const match = TABLE_LABEL_PATTERN.exec(String(label || ''));
    return match ? normalizeReferenceIdentifier(match[1]) : '';
}
