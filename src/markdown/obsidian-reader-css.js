export const OBSIDIAN_READER_SNIPPET_NAME = 'dinhtree-reader';

/**
 * Generates an Obsidian CSS snippet matching Dinhtree's academic Zotero reader
 * typography, booktabs tables, figure captions, math display, and subtle anchors.
 * Scoped via `cssclasses: [dinhtree-paper]`.
 */
export function createObsidianReaderCSS() {
    return `/* Dinhtree Academic Paper Reader Snippet (auto-synced by Dinhtree) */
.dinhtree-paper {
    --file-line-width: 780px;
}

.markdown-preview-view.dinhtree-paper .markdown-preview-sizer,
.markdown-source-view.dinhtree-paper .cm-sizer {
    max-width: 780px;
    margin-left: auto;
    margin-right: auto;
}

.markdown-preview-view.dinhtree-paper {
    font-family: Georgia, "Iowan Old Style", "Palatino Linotype", "Book Antiqua", serif;
    font-size: 16.5px;
    line-height: 1.72;
}

.markdown-preview-view.dinhtree-paper h1,
.markdown-preview-view.dinhtree-paper h2,
.markdown-preview-view.dinhtree-paper h3,
.markdown-preview-view.dinhtree-paper h4 {
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif;
    letter-spacing: -0.015em;
    line-height: 1.3;
    margin-top: 1.65em;
    margin-bottom: 0.55em;
}

.markdown-preview-view.dinhtree-paper p {
    margin-bottom: 1.05em;
}

/* Internal SDT citation, figure, equation & footnote links */
.dinhtree-paper a.internal-link[href^="#^sdt-"],
.dinhtree-paper a.internal-link[href^="#^bib"],
.dinhtree-paper a.internal-link[href^="#^eq"],
.dinhtree-paper a.internal-link[href^="#^fn"] {
    color: var(--text-accent);
    text-decoration: none;
    border-bottom: 1px dotted color-mix(in srgb, var(--text-accent) 45%, transparent);
    border-radius: 3px;
    padding: 0 1px;
    transition: background-color 120ms ease, border-color 120ms ease;
}

.dinhtree-paper a.internal-link[href^="#^sdt-"]:hover,
.dinhtree-paper a.internal-link[href^="#^bib"]:hover,
.dinhtree-paper a.internal-link[href^="#^eq"]:hover,
.dinhtree-paper a.internal-link[href^="#^fn"]:hover {
    background-color: color-mix(in srgb, var(--text-accent) 12%, transparent);
    border-bottom-color: var(--text-accent);
}

/* Subtle PDF page link pill */
.markdown-preview-view.dinhtree-paper p > em:only-child > a.external-link[href^="zotero://open-pdf/"] {
    display: inline-block;
    font-style: normal;
    font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif;
    font-size: 11px;
    font-weight: 500;
    color: var(--text-muted);
    background: var(--background-secondary);
    border: 1px solid var(--background-modifier-border);
    border-radius: 999px;
    padding: 1px 8px;
    text-decoration: none;
}

.markdown-preview-view.dinhtree-paper p > em:only-child > a.external-link[href^="zotero://open-pdf/"]:hover {
    color: var(--text-accent);
    border-color: var(--text-accent);
}

/* Academic booktabs-style tables */
.markdown-preview-view.dinhtree-paper table {
    width: 100%;
    border-collapse: collapse;
    margin: 1.4em 0;
    font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif;
    font-size: 13.5px;
    line-height: 1.45;
    border-top: 2px solid var(--text-normal);
    border-bottom: 2px solid var(--text-normal);
}

.markdown-preview-view.dinhtree-paper thead th {
    border-bottom: 1.5px solid var(--text-muted);
    font-weight: 600;
    text-align: left;
    padding: 7px 10px;
    background: transparent;
}

.markdown-preview-view.dinhtree-paper tbody td {
    border: none;
    border-bottom: 1px solid var(--background-modifier-border);
    padding: 6px 10px;
    vertical-align: top;
}

.markdown-preview-view.dinhtree-paper tbody tr:hover td {
    background-color: var(--background-secondary);
}

/* Figures & captions */
.markdown-preview-view.dinhtree-paper img {
    display: block;
    margin: 1.25em auto 0.5em;
    max-width: 100%;
    height: auto;
    border-radius: 4px;
}

/* Display math spacing */
.markdown-preview-view.dinhtree-paper mjx-container[display="true"] {
    margin: 1.15em 0 !important;
    overflow-x: auto;
}

/* Hide distracting ^sdt-* / ^bibN block ID noise in Live Preview */
.markdown-source-view.dinhtree-paper .cm-blockid {
    opacity: 0.28;
    font-size: 0.72em;
}
`;
}
