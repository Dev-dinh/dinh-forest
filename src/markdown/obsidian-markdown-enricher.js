import {
    formatAPACitationLabel,
    formatFullAPACitation,
} from '../citations/citation-graph-layout.js';
import { normalizeForFolderMatch } from './obsidian-lit-map.js';
import { createObsidianDocumentMetadata, createObsidianNote } from './obsidian-note.js';

const MAX_SNIPPET_TITLE = 90;

/**
 * Enriches Markdown into the comprehensive De Loecker-Plus Obsidian format:
 *  - Obsidian block IDs (`^secN`, `^eqN`, `^fnN`, `^bibN`)
 *  - Clickable internal cross-links (`[[#^bibN|...]]`, `[[#^fnN|...]]`, `[[#^eqN|...]]`)
 *  - Enriched References with Cited N×, DOI/ISBN, zotero:// and Vault [[Wikilinks]]
 *  - Optional Zotero Highlights & Notes callouts (`> [!quote]`)
 */
export function enrichMarkdownForObsidian({
    markdown,
    references = [],
    annotations = [],
    localMatches = new Map(),
    vaultPaperFolders = new Map(),
} = {}) {
    const raw = typeof markdown === 'string' ? markdown : '';
    if (!raw.trim()) return raw;

    const lines = raw.replace(/\r\n?/gu, '\n').split('\n');
    const eqAnchors = new Map();
    const fnAnchors = new Map();
    const bibEntries = [];

    let secCounter = 0;
    let eqCounter = 0;
    let inFence = false;
    let inReferences = false;
    let inFootnotes = false;
    let bibCounter = 0;

    // Pass 1: Assign block IDs to headings, equations, footnotes, and bibliography lines.
    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        const trimmed = line.trim();
        if (/^(?:```|~~~)/u.test(trimmed)) {
            inFence = !inFence;
            continue;
        }
        if (inFence) continue;

        const headingMatch = /^(#{1,6})\s+(.+?)\s*$/u.exec(trimmed);
        if (headingMatch) {
            const titleText = headingMatch[2].replace(/\s+\^[A-Za-z0-9_-]+$/u, '').trim();
            inReferences = /^(?:references|bibliography|works cited|literature cited)\b/iu.test(titleText);
            inFootnotes = /^(?:footnotes|notes|endnotes)\b/iu.test(titleText);
            if (!/\^[A-Za-z0-9_-]+$/u.test(trimmed) && !/^abstract$/iu.test(titleText)) {
                secCounter += 1;
                lines[i] = `${line} ^sec${secCounter}`;
            }
            continue;
        }

        // Display equations ending with (1), (12), (A.1)
        const eqMatch = /\$\$[\s\S]*\$\$\s*\((\d+(?:\.\d+)?)\)\s*$/u.exec(trimmed)
            || /^\s*\[?\$\$[^$]+\$\$\]?\s*\((\d+)\)\s*$/u.exec(trimmed);
        if (eqMatch && !/\^[A-Za-z0-9_-]+$/u.test(trimmed)) {
            eqCounter += 1;
            const eqNum = eqMatch[1];
            const eqID = `eq${eqNum.replace(/[^A-Za-z0-9_-]/gu, '-')}`;
            eqAnchors.set(eqNum, eqID);
            lines[i] = `${line} ^${eqID}`;
            continue;
        }

        // Numbered footnotes at bottom
        if (inFootnotes || /^\[\^\d+\]:\s+/u.test(trimmed)) {
            const fnNumMatch = /^(?:(\d+)\.\s+|\[\^(\d+)\]:\s+)/u.exec(trimmed);
            if (fnNumMatch && !/\^[A-Za-z0-9_-]+$/u.test(trimmed)) {
                const fnNum = fnNumMatch[1] || fnNumMatch[2];
                const fnID = `fn${fnNum}`;
                fnAnchors.set(fnNum, fnID);
                lines[i] = `${line} ^${fnID}`;
                continue;
            }
        }

        // Numbered or bulleted bibliography lines under References
        if (inReferences && trimmed && !/^(?:#|>|\||!\[)/u.test(trimmed)) {
            bibCounter += 1;
            const bibID = /\^([A-Za-z0-9_-]+)\s*$/u.exec(trimmed)?.[1] || `bib${bibCounter}`;
            const cleanBib = trimmed.replace(/\s+\^[A-Za-z0-9_-]+$/u, '').trim();
            const enrichedSuffix = enrichBibliographyLine(
                cleanBib,
                references,
                localMatches,
                vaultPaperFolders,
                bibCounter - 1
            );
            const finalLine = enrichedSuffix
                ? `${cleanBib} ${enrichedSuffix}`
                : cleanBib;
            lines[i] = /\^[A-Za-z0-9_-]+$/u.test(trimmed)
                ? lines[i]
                : `${finalLine} ^${bibID}`;

            const parsedBib = extractBibAuthorYear(cleanBib);
            if (parsedBib) {
                bibEntries.push({
                    bibID,
                    surname: parsedBib.surname,
                    year: parsedBib.year,
                    raw: cleanBib,
                });
            }
        }
    }

    // Pass 2: Convert inline equation/footnote/author-year citations outside References & code fences
    inFence = false;
    inReferences = false;
    for (let i = 0; i < lines.length; i += 1) {
        const trimmed = lines[i].trim();
        if (/^(?:```|~~~)/u.test(trimmed)) {
            inFence = !inFence;
            continue;
        }
        if (inFence) continue;
        if (/^#{1,6}\s+/u.test(trimmed)) {
            inReferences = /^#{1,6}\s+(?:references|bibliography|works cited|literature cited)\b/iu.test(trimmed);
            continue;
        }
        if (inReferences || /^\s*(?:!\[|>|\|)/u.test(trimmed)) continue;

        let updated = lines[i];
        if (eqAnchors.size) {
            updated = updated.replace(/\b(equations?|eq\.?)\s*\((\d+(?:\.\d+)?)\)/giu, (full, word, num) => {
                const anchor = eqAnchors.get(num);
                return anchor ? `[[#^${anchor}|${word} (${num})]]` : full;
            });
        }
        if (fnAnchors.size) {
            updated = updated.replace(/\[\^(\d+)\](?!:)/gu, (full, num) => {
                const anchor = fnAnchors.get(num);
                return anchor ? `[[#^${anchor}|${num}]]` : full;
            });
        }
        for (const bib of bibEntries) {
            if (!bib.surname || !bib.year) continue;
            const surnameEsc = bib.surname.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
            const yearEsc = String(bib.year).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
            // Match "Author (2020)" or "Author and Other (2020)" or "Author et al. (2020)" not already inside [[...]]
            const inlineRx = new RegExp(
                `(?<!\\[\\[[^\\]]*)\\b(${surnameEsc}(?:\\s+(?:et\\s+al\\.|and\\s+[A-ZÀ-Ö][\\w'-]+))?\\s*\\(${yearEsc}[a-z]?\\))(?![^\\[]*\\]\\])`,
                'gu'
            );
            updated = updated.replace(inlineRx, `[[#^${bib.bibID}|$1]]`);
        }
        lines[i] = updated;
    }

    // Pass 3: Append Zotero Highlights & Notes section if user has annotations on this paper
    if (Array.isArray(annotations) && annotations.length) {
        lines.push('', '---', '', '## Zotero Highlights & Notes', '');
        for (const ann of annotations) {
            const text = String(ann?.text || '').replace(/\s+/gu, ' ').trim();
            const comment = String(ann?.comment || '').replace(/\s+/gu, ' ').trim();
            if (!text && !comment) continue;
            const pageLabel = ann?.pageLabel ? `Page ${ann.pageLabel}` : 'Note';
            const openLink = ann?.pdfUri ? ` — [Open in PDF](${ann.pdfUri})` : '';
            lines.push(`> [!quote] ${pageLabel}${openLink}`);
            if (text) lines.push(`> ${text}`);
            if (comment) lines.push(`> \n> **Note:** ${comment}`);
            lines.push('');
        }
    }

    return lines.join('\n');
}

/**
 * Generates the companion `<Author(Year)_Title> - Citation Map.md` note containing:
 *  - Mermaid citation diagram (References -> Seed -> Cited By)
 *  - Core in-text references (`Cited >= 2x`)
 *  - Full enriched References with Vault Wikilinks, Zotero URIs, DOI/ISBN
 *  - Cited By (forward citations) reading checklist
 */
export function createObsidianCitationMapNote({
    metadata = {},
    references = [],
    citedBy = [],
    localMatches = new Map(),
    vaultPaperFolders = new Map(),
    mainFileStem = '',
    exportedAt = new Date(),
} = {}) {
    const refs = Array.isArray(references) ? references : [];
    const cites = Array.isArray(citedBy) ? citedBy : [];
    if (!refs.length && !cites.length) return null;

    const title = `${metadata?.title || 'Document'} — Citation Map`;
    const isoDate = exportedAt instanceof Date && !Number.isNaN(exportedAt.getTime())
        ? exportedAt.toISOString().slice(0, 10)
        : new Date().toISOString().slice(0, 10);

    const lines = [
        '---',
        'type: citation-map',
        `generated: ${isoDate}`,
        ...(mainFileStem ? [`parent_article: "[[${mainFileStem}]]"`] : []),
        ...(metadata?.doi ? [`doi: "${escapeYAML(metadata.doi)}"`] : []),
        `reference_count: ${refs.length}`,
        `cited_by_count: ${cites.length}`,
        'tags:',
        '  - academic-article',
        '  - citation-map',
        '---',
        '',
        `# ${title}`,
        '',
    ];

    if (mainFileStem) {
        lines.push(
            '> [!abstract]+ Main Article',
            `> [[${mainFileStem}|${metadata?.title || mainFileStem}]]${metadata?.zotero ? ` · [Open in Zotero](${metadata.zotero})` : ''}`,
            ''
        );
    }

    const mermaid = buildArticleCitationMermaid(metadata, refs, cites);
    if (mermaid.length) {
        lines.push('## Citation Network', '', '```mermaid', ...mermaid, '```', '');
    }

    const coreRefs = refs
        .filter(r => Number(r?.inTextCount) >= 2)
        .sort((a, b) => (Number(b.inTextCount) || 0) - (Number(a.inTextCount) || 0));
    if (coreRefs.length) {
        lines.push(`## Core In-Text References (${coreRefs.length})`, '');
        for (const entry of coreRefs) {
            lines.push(`- ${formatReferenceChecklistItem(entry, localMatches, vaultPaperFolders)}`);
        }
        lines.push('');
    }

    lines.push(`## References (${refs.length})`, '');
    if (refs.length) {
        for (const entry of refs) {
            lines.push(`- [ ] ${formatReferenceChecklistItem(entry, localMatches, vaultPaperFolders)}`);
        }
    }
    else {
        lines.push('- _No references extracted._');
    }
    lines.push('');

    lines.push(`## Cited By (${cites.length})`, '');
    if (cites.length) {
        for (const entry of cites) {
            lines.push(`- [ ] ${formatReferenceChecklistItem(entry, localMatches, vaultPaperFolders)}`);
        }
    }
    else {
        lines.push('- _No forward citations recorded._');
    }
    lines.push('');

    return lines.join('\n');
}

/**
 * Generates `<outputRoot>/_Collections.md` organizing exported notes by Zotero collection paths.
 */
export function createObsidianCollectionsIndex({ entries = [], exportedAt = new Date() } = {}) {
    const isoDate = exportedAt instanceof Date && !Number.isNaN(exportedAt.getTime())
        ? exportedAt.toISOString().slice(0, 10)
        : new Date().toISOString().slice(0, 10);
    const byCollection = new Map();
    const uncollected = [];

    for (const entry of Array.isArray(entries) ? entries : []) {
        if (!entry?.folderName) continue;
        const link = `[[${entry.folderName}/${entry.folderName}|${entry.label || entry.folderName}]]`;
        const extra = [
            entry.year ? String(entry.year) : '',
            entry.doi ? `doi:${entry.doi}` : '',
        ].filter(Boolean).join(' · ');
        const bullet = `- ${link}${extra ? ` (${extra})` : ''}`;
        const cols = Array.isArray(entry.collections) && entry.collections.length
            ? entry.collections
            : [];
        if (!cols.length) {
            uncollected.push(bullet);
            continue;
        }
        for (const col of cols) {
            const list = byCollection.get(col) || [];
            list.push(bullet);
            byCollection.set(col, list);
        }
    }

    const lines = [
        '---',
        'type: collections-index',
        `updated: ${isoDate}`,
        'tags:',
        '  - dinhtree-index',
        '---',
        '',
        '# Zotero Collections Index',
        '',
        `Synced from Zotero by **Dinhtree** on ${isoDate}. Links resolve to single-copy notes inside this folder.`,
        '',
    ];

    const sortedCols = [...byCollection.keys()].sort((a, b) => a.localeCompare(b));
    for (const col of sortedCols) {
        lines.push(`## ${col}`, '', ...byCollection.get(col), '');
    }
    if (uncollected.length) {
        lines.push('## Unfiled / Root Library', '', ...uncollected, '');
    }
    return lines.join('\n');
}

/**
 * Generates an Obsidian Bases (`.base`) view file for the exported Dinhtree library.
 */
export function createObsidianDinhtreeBase() {
    return [
        'filters:',
        '  and:',
        '    - file.ext == "md"',
        '    - \'!file.name.contains("Tables & Figures")\'',
        '    - \'!file.name.contains("Citation Map")\'',
        '    - \'!file.name.startsWith("_")\'',
        'views:',
        '  - type: table',
        '    name: "Dinhtree Library"',
        '    order:',
        '      - file.name',
        '      - authors',
        '      - year',
        '      - journal',
        '      - collections',
        '      - citation_count',
        '      - reading_status',
        '',
    ].join('\n');
}

function enrichBibliographyLine(line, references, localMatches, vaultPaperFolders, indexHint) {
    const matched = matchBibToReference(line, references, indexHint);
    const links = [];
    if (matched) {
        if (Number(matched.inTextCount) >= 1) {
            links.push(`Cited ${matched.inTextCount}x`);
        }
        const doi = matched.identifiers?.doi || matched.doi;
        const isbn = matched.identifiers?.isbn || matched.isbn;
        if (doi && !line.includes(doi)) links.push(`[DOI](https://doi.org/${doi})`);
        else if (isbn && !line.includes(isbn)) links.push(`ISBN:${isbn}`);
        const local = localMatches instanceof Map ? localMatches.get(matched.id) : null;
        if (local?.zoteroUri) links.push(`[Zotero](${local.zoteroUri})`);
        const folder = findVaultFolder(matched, vaultPaperFolders);
        if (folder) links.push(`[[${folder}/${folder}|Obsidian Note]]`);
    }
    return links.length ? `— ${links.join(' · ')}` : '';
}

function formatReferenceChecklistItem(entry, localMatches, vaultPaperFolders) {
    const label = formatAPACitationLabel(entry, { focus: false }) || String(entry?.title || '').slice(0, MAX_SNIPPET_TITLE) || 'Untitled';
    const fullTitle = String(entry?.title || '').trim();
    const folder = findVaultFolder(entry, vaultPaperFolders);
    const titlePart = folder ? `[[${folder}/${folder}|${label}]]` : `**${label}**`;
    const meta = [];
    if (Number(entry?.inTextCount) >= 1) meta.push(`Cited ${entry.inTextCount}x`);
    const doi = entry?.identifiers?.doi || entry?.doi;
    const isbn = entry?.identifiers?.isbn || entry?.isbn;
    if (doi) meta.push(`[DOI](https://doi.org/${doi})`);
    else if (isbn) meta.push(`ISBN:${isbn}`);
    const local = localMatches instanceof Map ? localMatches.get(entry?.id) : null;
    if (local?.zoteroUri) meta.push(`[Zotero](${local.zoteroUri})`);
    const apa = formatFullAPACitation(entry);
    const metaStr = meta.length ? ` (${meta.join(' · ')})` : '';
    return `${titlePart} — ${fullTitle}${metaStr}${apa ? `\n  > ${apa}` : ''}`;
}

function matchBibToReference(line, references, indexHint) {
    if (!Array.isArray(references) || !references.length) return null;
    const candidate = references[indexHint];
    if (candidate && lineMatchesRef(line, candidate)) return candidate;
    return references.find(ref => lineMatchesRef(line, ref)) || null;
}

function lineMatchesRef(line, ref) {
    const doi = ref?.identifiers?.doi || ref?.doi;
    if (doi && line.toLowerCase().includes(String(doi).toLowerCase())) return true;
    const normLine = normalizeForFolderMatch(line);
    const titleNorm = normalizeForFolderMatch(ref?.title).slice(0, 28);
    return titleNorm.length >= 12 && normLine.includes(titleNorm);
}

function findVaultFolder(entry, vaultPaperFolders) {
    if (!(vaultPaperFolders instanceof Map) || !vaultPaperFolders.size) return '';
    const norm = normalizeForFolderMatch(entry?.title);
    if (norm.length >= 10 && vaultPaperFolders.has(norm)) {
        return vaultPaperFolders.get(norm);
    }
    return '';
}

function extractBibAuthorYear(line) {
    const yearMatch = /\b(19\d{2}|20\d{2})\b/u.exec(line);
    if (!yearMatch) return null;
    const cleanStart = line.replace(/^\d+\.\s+/u, '').trim();
    const authorMatch = /^([A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'-]{1,30})/u.exec(cleanStart);
    if (!authorMatch) return null;
    return { surname: authorMatch[1], year: yearMatch[1] };
}

function buildArticleCitationMermaid(metadata, refs, cites) {
    const topRefs = [...refs]
        .sort((a, b) => (Number(b.inTextCount) || 0) - (Number(a.inTextCount) || 0) || (Number(b.citationCount) || 0) - (Number(a.citationCount) || 0))
        .slice(0, 10);
    const topCites = [...cites]
        .sort((a, b) => (Number(b.citationCount) || 0) - (Number(a.citationCount) || 0))
        .slice(0, 10);
    if (!topRefs.length && !topCites.length) return [];

    const seedLabel = (formatAPACitationLabel({ authors: metadata?.authors, year: metadata?.year, title: metadata?.title }, { focus: false }) || metadata?.title || 'Focus Paper')
        .replace(/["[\]()]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 40);
    const lines = [
        'flowchart LR',
        '  classDef seed fill:#10b981,stroke:#047857,color:#fff;',
        '  classDef ref fill:#e0e7ff,stroke:#6366f1,color:#1e1b4b;',
        '  classDef cite fill:#ffedd5,stroke:#ea580c,color:#7c2d12;',
        `  SEED["${seedLabel}"]`,
        '  class SEED seed',
    ];
    topRefs.forEach((r, i) => {
        const lbl = (formatAPACitationLabel(r, { focus: false }) || r.title || `Ref ${i + 1}`)
            .replace(/["[\]()]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 36);
        lines.push(`  R${i}["${lbl}"]`, `  class R${i} ref`, `  SEED --> R${i}`);
    });
    topCites.forEach((c, i) => {
        const lbl = (formatAPACitationLabel(c, { focus: false }) || c.title || `Cite ${i + 1}`)
            .replace(/["[\]()]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 36);
        lines.push(`  C${i}["${lbl}"]`, `  class C${i} cite`, `  C${i} -.-> SEED`);
    });
    return lines;
}

function escapeYAML(value) {
    return String(value || '').replace(/"/gu, '\\"').replace(/[\r\n]+/gu, ' ').trim();
}
