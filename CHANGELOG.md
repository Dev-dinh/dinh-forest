# Changelog

All notable changes to **Dinh-Forest (Dinhtree Open-Access Edition)** are documented in this file.

## [0.10.1] - 2026-12-09

### Changed
- **Public Open-Access Release (`Dev-dinh/dinh-forest`):** Prepared standalone open-access distribution using OpenAlex, Semantic Scholar, Zotero's built-in Find Available PDF, and user-configured Actions & Tags rules, removing third-party book fetcher plugin hooks and pointing update metadata to `Dev-dinh/dinh-forest`.

## [0.10.0] - 2026-12-07

### Added
- **Local Zotero SDT Reader & Persistent Cache:** Opening papers from the Citation Graph or Zotero Reader uses local Zotero SDT extraction (`openItemAsSDTMarkdown`) with no cloud API key required, persisting results and `Save Snapshot` outputs into `mktero-cache/v1`.
- **Multi-Seed Citation Graph Workspace:** Added Gravity, Timeline, and Radial layouts, detached Pop-Out window support, zero-select Shadow DOM filter pills, directional Cited-By/References toggles, Shared-Only/Bridges/Camps analysis, PDF coverage HUD, Zotero sub-collection saver, and JSON+Markdown workspace persistence.
- **Open Beside Vertical Reading Stack:** Dockable (`◧`/`◨`) and resizable side reader embedded inside the Citation Graph supporting inline `Dinhtree | PDF` switching, scroll/page state retention across up to 12 stacked papers, and direct citation context extraction from SDT-cached seeds.
- **4-Tier Zotero DB Matching & Live Rescue:** Canonical identifier normalization (`DOI`, `arXiv`, `ISBN`, `OpenAlex`), multi-word surname handling, working-paper year-shift tolerance, HTML-stripped title matching, high-overlap token similarity (`>= 0.85` Jaccard), PDF-priority duplicate selection, and real-time Zotero DB rescue when opening nodes in Reading Stack.
- **Inline `Open PDF` Behaviour:** Clicking `Open PDF` in the graph Details panel opens the paper directly inside the Open Beside Reading Stack in `PDF` mode using 0-based page indexing without jumping to a separate Zotero tab.
- **Obsidian & Full-Text Integrations:** Literature Map and Canvas exporters, `_Graphs` workspace summaries, plus optional bridges for OpenAlex, Semantic Scholar, Zotero Find Available PDF, and Actions & Tags.
