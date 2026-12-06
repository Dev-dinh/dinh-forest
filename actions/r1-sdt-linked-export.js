// dinhtree SDT linked export r1 — Actions & Tags action body
if (item) return "";

const mainWindow = require("window");
const VERSION = "r1";
const ACTION_TITLE = "dinhtree SDT linked export r1";

const alertUser = message => {
    try {
        Zotero.alert(mainWindow, ACTION_TITLE, String(message));
    } catch (_) {
        try { mainWindow.alert(String(message)); } catch (_) {}
    }
};

alertUser("r1 başladı. Açık Reading Mode (SDT) belgesi hazırlanıyor.");

const cleanText = value => String(value || "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const safeSegment = value => cleanText(value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/g, "")
    .slice(0, 120) || "makale";
const markdownText = value => String(value || "")
    .replace(/\\/g, "\\\\")
    .replace(/([\[\]*_`])/g, "\\$1");
const tableText = value => cleanText(value).replace(/\|/g, "\\|");
const normalizeAnchor = value => {
    const normalized = String(value || "")
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^A-Za-z0-9_-]+/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-|-$/g, "")
        .toLowerCase();
    return normalized ? `sdt-${normalized.replace(/^sdt-/, "")}` : "";
};
const hashText = value => {
    let hash = 0x811c9dc5;
    for (const character of String(value || "")) {
        hash ^= character.codePointAt(0);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
};
const wait = milliseconds => Zotero.Promise.delay(milliseconds);

const activeReader = Zotero.Reader?._readers?.[Zotero.Reader._readers.length - 1];
if (!activeReader) {
    alertUser("Reader bulunamadı. Önce PDF'yi açın ve Reading Mode'u etkinleştirin.");
    return "❌ r1: Reader bulunamadı.";
}

let sdtView = activeReader._internalReader?._primarySDTView;
let sdtDocument = sdtView?._iframeDocument;
let content = sdtDocument?.getElementById("sdt-content");
for (let attempt = 0; !content && attempt < 30; attempt += 1) {
    await wait(250);
    sdtView = activeReader._internalReader?._primarySDTView;
    sdtDocument = sdtView?._iframeDocument;
    content = sdtDocument?.getElementById("sdt-content");
}
if (!content) {
    alertUser("Reading Mode (SDT) yüklenmedi. PDF Reader'da Reading Mode'u açıp tekrar deneyin.");
    return "❌ r1: SDT içeriği bulunamadı.";
}

const attachment = Zotero.Items.get(activeReader.itemID);
if (!attachment?.isPDFAttachment?.()) {
    alertUser("Açık Reader kaydı PDF eki değil.");
    return "❌ r1: PDF eki bulunamadı.";
}
const parent = attachment.parentItemID
    ? Zotero.Items.get(attachment.parentItemID)
    : attachment;
const title = cleanText(parent?.getField?.("title")) || "Makale";
const year = String(parent?.getField?.("date") || "").match(/\d{4}/)?.[0] || "NoYear";
const creators = parent?.getCreators?.() || [];
const firstAuthor = cleanText(
    creators[0]?.lastName || creators[0]?.name || creators[0]?.firstName
) || "Unknown";
const doi = cleanText(parent?.getField?.("DOI"));
const journal = cleanText(parent?.getField?.("publicationTitle"));

const downloadsRoot = PathUtils.join(
    Services.dirsvc.get("Home", Ci.nsIFile).path,
    "Downloads",
    VERSION
);
await IOUtils.makeDirectory(downloadsRoot, {
    ignoreExisting: true,
    createAncestors: true,
});
const baseFolderName = safeSegment(`${firstAuthor} - ${year} - ${title}`);
let outputDirectory = PathUtils.join(downloadsRoot, baseFolderName);
for (let suffix = 2; await IOUtils.exists(outputDirectory); suffix += 1) {
    outputDirectory = PathUtils.join(downloadsRoot, `${baseFolderName} - ${suffix}`);
}
const imagesDirectory = PathUtils.join(outputDirectory, "images");
await IOUtils.makeDirectory(imagesDirectory, {
    ignoreExisting: true,
    createAncestors: true,
});

let libraryScope = "library";
try {
    const library = Zotero.Libraries.get(attachment.libraryID);
    if (library?.libraryType === "group") {
        const group = Zotero.Groups.getByLibraryID(attachment.libraryID);
        if (group?.id) libraryScope = `groups/${group.id}`;
    }
} catch (_) {}
const zoteroPageLink = pageIndex => Number.isSafeInteger(pageIndex)
    ? `zotero://open-pdf/${libraryScope}/items/${encodeURIComponent(attachment.key)}?page=${pageIndex + 1}`
    : "";

const nodeConstants = sdtDocument.defaultView?.Node || globalThis.Node;
const pageMarkers = Array.from(content.querySelectorAll(
    "[data-page-index], [data-page-number], [data-page]"
));
const rawPageInfo = element => {
    const holder = element?.closest?.(
        "[data-page-index], [data-page-number], [data-page]"
    );
    if (!holder) return null;
    const indexValue = holder.getAttribute("data-page-index");
    const numberValue = holder.getAttribute("data-page-number")
        || holder.getAttribute("data-page");
    const index = indexValue !== null && indexValue !== ""
        ? Number(indexValue)
        : Number(numberValue) - 1;
    return Number.isSafeInteger(index) && index >= 0
        ? { pageIndex: index, pageElement: holder }
        : null;
};
const pageInfoFor = element => {
    const direct = rawPageInfo(element);
    if (direct) return direct;
    let result = null;
    for (const marker of pageMarkers) {
        if (marker === element || marker.contains?.(element)) {
            result = rawPageInfo(marker);
            continue;
        }
        const position = marker.compareDocumentPosition?.(element) || 0;
        if (nodeConstants && position & nodeConstants.DOCUMENT_POSITION_FOLLOWING) {
            result = rawPageInfo(marker);
        }
    }
    return result;
};
const normalizedBBox = (element, pageElement) => {
    const elementRect = element?.getBoundingClientRect?.();
    const pageRect = pageElement?.getBoundingClientRect?.();
    if (!elementRect || !pageRect || pageRect.width <= 0 || pageRect.height <= 0
        || elementRect.width <= 0 || elementRect.height <= 0) return null;
    const clamp = value => Math.max(0, Math.min(1000, Math.round(value)));
    const bbox = [
        clamp((elementRect.left - pageRect.left) / pageRect.width * 1000),
        clamp((elementRect.top - pageRect.top) / pageRect.height * 1000),
        clamp((elementRect.right - pageRect.left) / pageRect.width * 1000),
        clamp((elementRect.bottom - pageRect.top) / pageRect.height * 1000),
    ];
    return bbox[2] > bbox[0] && bbox[3] > bbox[1] ? bbox : null;
};

const elementAnchors = new Map();
const usedAnchors = new Set();
const anchorFor = (element, ordinal = 0) => {
    if (elementAnchors.has(element)) return elementAnchors.get(element);
    let base = normalizeAnchor(element?.id);
    if (!base) {
        const info = pageInfoFor(element);
        base = `sdt-r1-${hashText(`${info?.pageIndex ?? "x"}:${ordinal}:${cleanText(element?.textContent).slice(0, 240)}`)}`;
    }
    let anchor = base;
    for (let suffix = 2; usedAnchors.has(anchor); suffix += 1) {
        anchor = `${base}-${suffix}`;
    }
    usedAnchors.add(anchor);
    elementAnchors.set(element, anchor);
    return anchor;
};
for (const [index, element] of Array.from(content.querySelectorAll("[id]")).entries()) {
    anchorFor(element, index);
}

const footnoteDefinitions = new Map();
const footnoteID = value => normalizeAnchor(value || "note").replace(/^sdt-/, "note-");
for (const element of content.querySelectorAll(
    "[role='doc-endnote'], li.footnote, .footnotes li, .notes li"
)) {
    const rawID = element.id || element.getAttribute("data-footnote-id")
        || cleanText(element.textContent).match(/^\[?(\d+)\]?/)?.[1];
    const id = footnoteID(rawID);
    if (id && !footnoteDefinitions.has(id)) {
        footnoteDefinitions.set(id, cleanText(element.textContent)
            .replace(/^\[?\d+\]?[.):]?\s*/, ""));
    }
}

const inlineMarkdown = node => {
    if (!node) return "";
    if (node.nodeType === 3) return markdownText(node.textContent);
    if (node.nodeType !== 1) return "";
    const tag = node.tagName.toLowerCase();
    const classes = String(node.className || "");
    if (["script", "style", "noscript"].includes(tag)) return "";
    if (classes.includes("sdt-math")) {
        const tex = cleanText(node.getAttribute("aria-label") || node.textContent);
        return tex ? `$${tex}$` : "";
    }
    if (tag === "br") return "  \n";
    if (tag === "sub") return `<sub>${cleanText(node.textContent)}</sub>`;
    if (tag === "sup" && !node.querySelector("a")) {
        return `<sup>${cleanText(node.textContent)}</sup>`;
    }
    const children = () => Array.from(node.childNodes).map(inlineMarkdown).join("");
    if (tag === "strong" || tag === "b") return `**${children()}**`;
    if (tag === "em" || tag === "i") return `*${children()}*`;
    if (tag === "code") return `\`${cleanText(node.textContent).replace(/`/g, "\\`")}\``;
    if (tag === "a") {
        const href = String(node.getAttribute("href") || "");
        const label = children() || markdownText(cleanText(node.textContent));
        if (href.startsWith("#")) {
            const target = sdtDocument.getElementById(href.slice(1));
            const raw = cleanText(node.textContent);
            const isNote = /^\[?\d+\]?$/.test(raw)
                || String(node.className || "").includes("footnote")
                || node.getAttribute("role") === "doc-noteref";
            if (isNote) return `[^${footnoteID(target?.id || raw)}]`;
            return target ? `[[#^${anchorFor(target)}|${label}]]` : label;
        }
        if (/^(?:https?:|zotero:|mailto:)/i.test(href)) return `[${label}](${href})`;
        return label;
    }
    return children();
};

const decodeDataURL = source => {
    const comma = String(source || "").indexOf(",");
    if (comma < 0) throw new Error("Geçersiz data URL");
    const metadata = source.slice(0, comma);
    const payload = source.slice(comma + 1);
    if (/;base64/i.test(metadata)) {
        const binary = atob(payload);
        return new Uint8Array(Array.from(binary, character => character.charCodeAt(0)));
    }
    return new TextEncoder().encode(decodeURIComponent(payload));
};
const imageBytes = async source => {
    if (/^data:/i.test(source)) return decodeDataURL(source);
    if (/^blob:/i.test(source)) {
        const response = await fetch(source);
        if (!response.ok) throw new Error(`Görsel HTTP ${response.status}`);
        return new Uint8Array(await response.arrayBuffer());
    }
    throw new Error("SDT görsel kaynağı desteklenmiyor");
};

const figureElements = Array.from(content.querySelectorAll(
    ".sdt-source-crop, figure"
)).filter(element => !element.parentElement?.closest?.(".sdt-source-crop, figure"));
let loadCursor = 0;
const loadFigureWorker = async () => {
    while (loadCursor < figureElements.length) {
        const figure = figureElements[loadCursor++];
        if (figure.querySelector("img, svg, canvas")) continue;
        try {
            await sdtView._loadSourceCrop?.(figure);
        } catch (_) {}
    }
};
await Promise.all(Array.from(
    { length: Math.min(8, Math.max(1, figureElements.length)) },
    () => loadFigureWorker()
));

const sourceMap = [];
const figureMap = [];
const links = [];
const diagnostics = {
    version: VERSION,
    blocks: 0,
    mappedBlocks: 0,
    pageOnlyBlocks: 0,
    figuresFound: figureElements.length,
    figuresExported: 0,
    figureFailures: [],
    internalLinks: 0,
    unresolvedInternalLinks: 0,
};
let markdown = "";
const append = value => { markdown += value; };
const appendMappedBlock = (element, type, body, ordinal, extra = {}) => {
    const normalized = String(body || "").trim();
    if (!normalized) return null;
    if (markdown && !markdown.endsWith("\n\n")) append("\n\n");
    const from = markdown.length;
    append(normalized);
    const anchor = anchorFor(element, ordinal);
    append(`\n\n^${anchor}`);
    const page = pageInfoFor(element);
    const bbox = normalizedBBox(element, page?.pageElement);
    const pageURL = zoteroPageLink(page?.pageIndex);
    if (pageURL) append(`\n\n[Zotero p.${page.pageIndex + 1}](${pageURL})`);
    const to = markdown.length;
    append("\n\n");
    diagnostics.blocks += 1;
    if (page) {
        sourceMap.push({
            type,
            markdownFrom: from,
            markdownTo: to,
            locations: [{
                pageIndex: page.pageIndex,
                ...(bbox ? { bbox } : {}),
            }],
            sdtAnchor: anchor,
            mappingQuality: bbox ? "page-and-bbox" : "page-only",
            ...extra,
        });
        if (bbox) diagnostics.mappedBlocks += 1;
        else diagnostics.pageOnlyBlocks += 1;
    }
    return { from, to, anchor, pageIndex: page?.pageIndex, bbox };
};

const figureSet = new Set(figureElements);
const blockSelector = [
    "h1", "h2", "h3", "h4", "h5", "h6", "p", "li", "table",
    "pre", "blockquote", ".sdt-math", ".sdt-source-crop", "figure",
].join(",");
const blocks = Array.from(content.querySelectorAll(blockSelector)).filter(element => {
    if (element.matches("[role='doc-endnote'], .footnotes li, .notes li")) return false;
    if (figureSet.has(element)) return true;
    if (element.closest(".sdt-source-crop, figure")) return false;
    const parentBlock = element.parentElement?.closest?.(blockSelector);
    return !parentBlock || parentBlock === content;
});

const serializeTable = table => {
    const rows = Array.from(table.querySelectorAll("tr")).map(row => (
        Array.from(row.querySelectorAll(":scope > th, :scope > td"))
            .map(cell => tableText(cell.textContent))
    )).filter(row => row.length);
    if (!rows.length) return "";
    const width = Math.max(...rows.map(row => row.length));
    const normalized = rows.map(row => row.concat(Array(width - row.length).fill("")));
    return [
        `| ${normalized[0].join(" | ")} |`,
        `| ${Array(width).fill("---").join(" | ")} |`,
        ...normalized.slice(1).map(row => `| ${row.join(" | ")} |`),
    ].join("\n");
};

let figureOrdinal = 0;
for (const [ordinal, element] of blocks.entries()) {
    const tag = element.tagName.toLowerCase();
    const classes = String(element.className || "");
    if (figureSet.has(element)) {
        figureOrdinal += 1;
        try {
            const image = element.querySelector("img");
            const svg = element.querySelector("svg");
            const canvas = element.querySelector("canvas");
            const label = cleanText(
                element.getAttribute("aria-label")
                || image?.getAttribute("alt")
                || element.querySelector("figcaption")?.textContent
                || `Figure ${figureOrdinal}`
            );
            let bytes;
            let extension = "png";
            let mimeType = "image/png";
            if (svg) {
                const clone = svg.cloneNode(true);
                if (!clone.getAttribute("xmlns")) {
                    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
                }
                bytes = new TextEncoder().encode(
                    new XMLSerializer().serializeToString(clone)
                );
                extension = "svg";
                mimeType = "image/svg+xml";
            } else {
                let source = image?.currentSrc || image?.src || "";
                if (!source && canvas) source = canvas.toDataURL("image/png");
                bytes = await imageBytes(source);
                const match = source.match(/^data:(image\/[A-Za-z0-9.+-]+)/i);
                mimeType = match?.[1] || "image/png";
                extension = /jpe?g/i.test(mimeType)
                    ? "jpg"
                    : /webp/i.test(mimeType) ? "webp" : "png";
            }
            const filename = `figure-${String(figureOrdinal).padStart(3, "0")}.${extension}`;
            const assetPath = `images/${filename}`;
            await IOUtils.write(PathUtils.join(imagesDirectory, filename), bytes);
            const mapped = appendMappedBlock(
                element,
                "image",
                `![${markdownText(label)}](${assetPath})`,
                ordinal,
                { assetPath }
            );
            if (mapped) {
                figureMap.push({
                    id: mapped.anchor,
                    label,
                    assetPath,
                    mimeType,
                    markdownFrom: mapped.from,
                    markdownTo: mapped.to,
                    pageIndex: mapped.pageIndex ?? null,
                    bbox: mapped.bbox,
                });
                diagnostics.figuresExported += 1;
            }
        } catch (error) {
            diagnostics.figureFailures.push({
                ordinal: figureOrdinal,
                message: error?.message || String(error),
            });
        }
        continue;
    }
    if (/^h[1-6]$/.test(tag)) {
        appendMappedBlock(
            element,
            "heading",
            `${"#".repeat(Number(tag.slice(1)))} ${inlineMarkdown(element)}`,
            ordinal
        );
    } else if (tag === "table") {
        appendMappedBlock(element, "table", serializeTable(element), ordinal);
    } else if (tag === "pre") {
        appendMappedBlock(element, "code", `\`\`\`\n${element.textContent}\n\`\`\``, ordinal);
    } else if (tag === "blockquote") {
        const quote = cleanText(element.textContent).split("\n")
            .map(line => `> ${line}`).join("\n");
        appendMappedBlock(element, "blockquote", quote, ordinal);
    } else if (classes.includes("sdt-math")) {
        const tex = cleanText(element.getAttribute("aria-label") || element.textContent);
        appendMappedBlock(element, "interline_equation", `$$\n${tex}\n$$`, ordinal);
    } else if (tag === "li") {
        appendMappedBlock(element, "text", `- ${inlineMarkdown(element)}`, ordinal);
    } else {
        appendMappedBlock(element, "text", inlineMarkdown(element), ordinal);
    }
}

if (footnoteDefinitions.size) {
    append("\n## Footnotes\n\n");
    for (const [id, definition] of footnoteDefinitions) {
        append(`[^${id}]: ${markdownText(definition)}\n\n`);
    }
}

for (const link of content.querySelectorAll("a[href^='#']")) {
    const href = String(link.getAttribute("href") || "");
    const target = sdtDocument.getElementById(href.slice(1));
    const record = {
        text: cleanText(link.textContent),
        sourceAnchor: anchorFor(link.closest(blockSelector) || link),
        sourceID: link.closest("[id]")?.id || null,
        targetID: href.slice(1),
        targetAnchor: target ? anchorFor(target) : null,
        resolved: Boolean(target),
    };
    links.push(record);
    diagnostics.internalLinks += 1;
    if (!target) diagnostics.unresolvedInternalLinks += 1;
}

const yaml = [
    "---",
    `title: "${title.replace(/"/g, "'")}"`,
    `author: "${firstAuthor.replace(/"/g, "'")}"`,
    `year: "${year}"`,
    `doi: "${doi.replace(/"/g, "'")}"`,
    `journal: "${journal.replace(/"/g, "'")}"`,
    `zotero_attachment_key: "${attachment.key}"`,
    `dinhtree_export_version: "${VERSION}"`,
    "---",
    "",
].join("\n");
const finalMarkdown = yaml + markdown.trim() + "\n";

const bundleManifest = {
    version: VERSION,
    provider: "zotero-sdt",
    createdAt: new Date().toISOString(),
    source: {
        attachmentKey: attachment.key,
        libraryID: attachment.libraryID,
        title,
        year,
        doi,
    },
    files: {
        markdown: "article.md",
        sourceMap: "source-map.json",
        figureMap: "figure-map.json",
        linksMap: "links-map.json",
        diagnostics: "diagnostics.json",
    },
};

await IOUtils.writeUTF8(PathUtils.join(outputDirectory, "article.md"), finalMarkdown);
await IOUtils.writeUTF8(
    PathUtils.join(outputDirectory, "source-map.json"),
    JSON.stringify({ version: 1, provider: "zotero-sdt-r1", entries: sourceMap }, null, 2)
);
await IOUtils.writeUTF8(
    PathUtils.join(outputDirectory, "figure-map.json"),
    JSON.stringify({ version: 1, provider: "zotero-sdt-r1", figures: figureMap }, null, 2)
);
await IOUtils.writeUTF8(
    PathUtils.join(outputDirectory, "links-map.json"),
    JSON.stringify({ version: 1, links }, null, 2)
);
await IOUtils.writeUTF8(
    PathUtils.join(outputDirectory, "diagnostics.json"),
    JSON.stringify(diagnostics, null, 2)
);
await IOUtils.writeUTF8(
    PathUtils.join(outputDirectory, "manifest.json"),
    JSON.stringify(bundleManifest, null, 2)
);

const resultMessage = [
    "✅ r1 SDT export tamamlandı.",
    `📁 ${outputDirectory}`,
    `🧭 ${diagnostics.mappedBlocks} bbox, ${diagnostics.pageOnlyBlocks} yalnız-sayfa eşlemesi`,
    `🖼️ ${diagnostics.figuresExported}/${diagnostics.figuresFound} figür`,
    `🔗 ${diagnostics.internalLinks - diagnostics.unresolvedInternalLinks}/${diagnostics.internalLinks} iç bağlantı`,
].join("\n");
alertUser(resultMessage);
return resultMessage;
