# Dinh-Forest (Dinhtree Open-Access Edition)

**Zotero 7–10 Local SDT Markdown Reader, Multi-Seed Citation Graph, Open Beside Reading Stack & Obsidian Research Bridge**

[![Zotero](https://img.shields.io/badge/Zotero-7.0%20--%2010.0.*-CC2936?style=flat-square)](https://www.zotero.org/)
[![Version](https://img.shields.io/badge/version-0.10.1-2563EB?style=flat-square)](https://github.com/Dev-dinh/dinh-forest/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-10B981?style=flat-square)](LICENSE)

Dinh-Forest (the public open-access edition of Dinhtree) turns Zotero PDFs into structured, source-linked Markdown natively on your machine, connects your literature through a multi-seed interactive Citation Graph with a dockable inline Reading Stack, and bridges papers and graph workspaces straight into Obsidian.

---

## Core Capabilities

### 1. Local Zotero SDT Reader & Persistent Cache
- **Zero-API Local Conversion:** Reads Zotero's built-in Structured Document Text (SDT) locally without sending PDFs or requiring cloud API tokens.
- **Save Snapshot & Disk Caching:** `Save Snapshot` and SDT reads persist directly into the profile cache (`mktero-cache/v1`), enabling instant reopening across Dinhtree tabs, the Open Beside Reading Stack, and Citation Context extraction with zero re-scanning.
- **Rich Scientific Formatting:** Renders KaTeX equations, reconstructed tables, syntax-highlighted code blocks, figure crops, footnote/equation hover previews, and bi-directional PDF source jumps.
- **Bi-Directional Highlights & Annotations:** Native Zotero highlights sync into Markdown views with inline notes and Zotero Note clipboard export.

### 2. Multi-Seed Citation Graph
- **Layouts:** Switch between **Gravity** (force-directed), **Timeline** (chronological), and **Radial** views in a persistent Zotero tab or detached **Pop-Out** window.
- **Multi-Seed Thesis Analysis:** Add multiple seed papers to uncover **Shared References**, **Shared Cited-By**, **Bridges**, and research **Camps**.
- **Zero-Select Shadow DOM Filtering:** Responsive pill filters for direction (`Both directions`, `References`, `Cited-By`), library membership, overlap kinds, year range, and hop depth.
- **4-Tier Zotero DB Matching:** Matches references and citations against your Zotero library across canonical DOIs/arXiv/ISBN/OpenAlex IDs, multi-word surnames, working-paper vs. published year shifts, HTML-formatted titles, and token Jaccard similarity, prioritizing PDF-backed duplicates.
- **PDF Coverage HUD & Zotero Sub-Collection Saver:** Live coverage stats across active graph nodes, plus direct saving of selected papers into custom Zotero sub-collections.
- **Persistent Workspaces:** Save named graph snapshots as both `.graph.json` and readable Markdown summaries (`_Graphs/`) for instant reload without re-querying APIs.

### 3. Open Beside Vertical Reading Stack
- **Inline Reading Workspace:** Dock the Side Reader left (`◧`) or right (`◨`) with drag-to-resize splitter width inside the Citation Graph.
- **Inline `Dinhtree | PDF` Switching:** Switch seamlessly between Markdown and 0-based page-accurate embedded PDF rendering without leaving the graph; clicking `Open PDF` from Details opens directly inside the stack.
- **Live Zotero DB Rescue:** Even if a cached graph node appears external, clicking `Open Beside` checks your Zotero database in real time, rescues existing items/PDFs, and promotes the node to local.
- **In-Text Citation Contexts:** Extracts surrounding citation sentences from SDT-cached seed papers when inspecting referenced works.

### 4. Obsidian Research Bridge & Full-Text Waterfall
- **Obsidian Export:** Exports formatted literature notes, Citation Literature Maps, Obsidian `.canvas` boards, and `_Graphs` workspace summaries directly into your Obsidian vault.
- **Full-Text Acquisition Waterfall:** Resolves open-access PDFs via OpenAlex, Semantic Scholar, and Zotero's built-in Find Available PDF, with optional **Actions & Tags** plugin integration when installed.

---

## Installation

1. Download `dinhtree-0.10.1.xpi` from the [GitHub Releases](https://github.com/Dev-dinh/dinh-forest/releases) page (or build from source below).
2. Open Zotero (`7.0` – `10.0.*`).
3. Go to **Tools → Plugins** (or **Add-ons**), click the gear icon, and choose **Install Plugin From File...**.
4. Select `dinhtree-0.10.1.xpi` and restart Zotero if prompted.

Automatic updates point to `https://github.com/Dev-dinh/dinh-forest/releases/latest/download/updates.json` in [manifest.json](manifest.json).

---

## Development & Verification

**Requirements:** Node.js `>= 24.15.0` (or `22.22+` for local builds), npm `10+`.

```bash
# Install exact locked dependencies
npm ci

# Syntax-check all modules and scripts
npm run check

# Run the full Node.js test suite
npm test

# Build release XPI, SHA-256 digest, and updates.json into build/
npm run build

# Build and package the standalone reader preview tarball
npm run package:preview
```

### Build Outputs
- `build/dinhtree-<version>.xpi` — Installable Zotero XPI package
- `build/dinhtree-<version>.xpi.sha256` — SHA-256 checksum
- `build/updates.json` — Zotero auto-update manifest pointing to GitHub Releases

---

## Project Structure

```text
dinh-forest/
├── src/
│   ├── bootstrap.js          # Zotero lifecycle, SDT cache, toolbar/menu & bridge orchestration
│   ├── citations/            # Graph builder, multi-seed overlaps, layout, API clients
│   ├── cache/                # Markdown, citation graph, readiness & workspace persistent stores
│   ├── core/                 # Document service, import service, annotations & revision sessions
│   ├── editor/               # Popups, inline Markdown editor, DOM helpers & math/figure previews
│   ├── extractors/           # Zotero SDT, MinerU & Mistral extractors
│   ├── figures/              # Worker-backed figure restoration & label recovery pipeline
│   ├── markdown/             # SDT-to-Markdown, Obsidian notes, Lit-Map & Canvas exporters
│   ├── pdf/                  # PDF.js page cropping, text locator & outline extraction
│   ├── platform/             # Zotero library adapters, clipboards, dialogs & plugin bridges
│   └── ui/                   # Citation Graph window, Reading Stack, Preferences & context menus
├── ui/                       # Preferences XHTML/CSS/JS, Citation Graph & Reader styles, icons
├── preview/                  # Standalone browser preview harness
├── scripts/                  # esbuild XPI packager, preview builder & corpus validation scripts
├── test/                     # Node test suite covering graph, cache, SDT, UI & Zotero adapters
└── docs/                     # Architecture & usage guides
```

---

## License & Attribution

Licensed under the [MIT License](LICENSE).

Dinh-Forest / Dinhtree (`Dev-dinh`) is built on top of the open-source foundation of [Mktero](https://github.com/tenglvjun/mktero) by Tony (`MIT License`).
