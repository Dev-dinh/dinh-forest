import {
    forceCenter,
    forceCollide,
    forceLink,
    forceManyBody,
    forceSimulation,
    forceX,
    forceY,
} from 'd3-force';
import { createLocalization } from '../i18n/localization.js';
import {
    createLucideIcon,
    LUCIDE_ICONS,
} from '../icons/lucide-icon.js';
import {
    classifyCitationRoles,
    computeColumnsPositions,
    computeGravityPositions,
    computeTimelinePositions,
    createCitationGraphRandom,
    detectCitationClusters,
    filterCitationGraph,
    findShortestCitationPath,
    formatAPACitationLabel,
    formatAPAListLabel,
    formatFullAPACitation,
    rankReadingGaps,
    seedCitationGraphPositions,
} from '../citations/citation-graph-layout.js';
import {
    suggestSubcollectionName,
} from '../platform/zotero-collection-saver.js';
import { appendRenderedMarkdown } from '../editor/rendered-markdown-dom.js';
import { AIAgentDrawer } from './ai-agent-drawer.js';

const XHTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
const BUNDLED_CITATION_GRAPH_STYLES
    = typeof __MKTERO_CITATION_GRAPH_STYLES__ === 'string'
        ? __MKTERO_CITATION_GRAPH_STYLES__
        : null;
const DEFAULT_WIDTH = 800;
const DEFAULT_HEIGHT = 600;
const MIN_SCALE = 0.25;
const MAX_SCALE = 4;
const SEARCH_LIMIT = 20;

export function createCitationGraphView({
    document,
    stylesheetText = BUNDLED_CITATION_GRAPH_STYLES,
    localization = createLocalization(),
    isPoppedOut = false,
    onTogglePopOut = null,
    onRefresh = null,
    onOpenPaper = null,
    onOpenPDF = null,
    onOpenBeside = null,
    onLoadSideReader = null,
    onImportPaper = null,
    onFetchBook = null,
    onExportLitMap = null,
    onExportCanvas = null,
    onOpenObsidianFile = null,
    onSendToDinhBatch = null,
    agentService = null,
    researchTools = null,
    onGetCitationContexts = null,
    onOpenInObsidian = null,
    resolveObsidianPathForNode = null,
    onSearchLibraryPapers = null,
    bookFetchers = null,
    onAddSeed = null,
    onRemoveSeed = null,
    onExpandNode = null,
    onSaveToCollection = null,
    onListCollections = null,
    onSaveWorkspace = null,
    onListWorkspaces = null,
    onLoadWorkspace = null,
    onDeleteWorkspace = null,
    onImportWorkspaceJSON = null,
    onFindFullText = null,
    customActionsRules = null,
    preferredCustomRuleID = '',
    onRunCustomAction = null,
    onError = null,
    createSimulation = createDefaultSimulation,
    createResizeObserver = null,
    requestAnimationFrame = null,
    cancelAnimationFrame = null,
    measure = null,
} = {}) {
    return new CitationGraphView({
        document,
        stylesheetText,
        localization,
        isPoppedOut,
        onTogglePopOut,
        onRefresh,
        onOpenPaper,
        onOpenPDF,
        onOpenBeside,
        onLoadSideReader,
        onImportPaper,
        onFetchBook,
        onExportLitMap,
        onExportCanvas,
        onOpenObsidianFile,
        onSendToDinhBatch,
        agentService,
        researchTools,
        onGetCitationContexts,
        onOpenInObsidian,
        resolveObsidianPathForNode,
        onSearchLibraryPapers,
        bookFetchers,
        onAddSeed,
        onRemoveSeed,
        onExpandNode,
        onSaveToCollection,
        onListCollections,
        onSaveWorkspace,
        onListWorkspaces,
        onLoadWorkspace,
        onDeleteWorkspace,
        onImportWorkspaceJSON,
        onFindFullText,
        customActionsRules,
        preferredCustomRuleID,
        onRunCustomAction,
        onError,
        createSimulation,
        createResizeObserver,
        requestAnimationFrame,
        cancelAnimationFrame,
        measure,
    });
}

class CitationGraphView {
    constructor({
        document,
        stylesheetText,
        localization,
        isPoppedOut,
        onTogglePopOut,
        onRefresh,
        onOpenPaper,
        onOpenPDF,
        onOpenBeside,
        onLoadSideReader,
        onImportPaper,
        onFetchBook,
        onExportLitMap,
        onExportCanvas,
        onOpenObsidianFile,
        onSendToDinhBatch,
        agentService,
        researchTools,
        onGetCitationContexts,
        onOpenInObsidian,
        resolveObsidianPathForNode,
        onSearchLibraryPapers,
        bookFetchers,
        onAddSeed,
        onRemoveSeed,
        onExpandNode,
        onSaveToCollection,
        onListCollections,
        onSaveWorkspace,
        onListWorkspaces,
        onLoadWorkspace,
        onDeleteWorkspace,
        onImportWorkspaceJSON,
        onFindFullText,
        customActionsRules,
        preferredCustomRuleID,
        onRunCustomAction,
        onError,
        createSimulation,
        createResizeObserver,
        requestAnimationFrame,
        cancelAnimationFrame,
        measure,
    }) {
        if (!document?.createElementNS) {
            throw new Error(localization.t('error.citationGraphViewUnavailable'));
        }
        if (!stylesheetText) {
            throw new Error(localization.t('error.citationGraphStylesUnavailable'));
        }
        this.document = document;
        this.ownerWindow = document.defaultView || globalThis;
        this.localization = localization;
        this.t = localization.t.bind(localization);
        this.isPoppedOut = Boolean(isPoppedOut);
        this.onTogglePopOut = onTogglePopOut;
        this.onRefresh = onRefresh;
        this.onOpenPaper = onOpenPaper;
        this.onOpenPDF = onOpenPDF;
        this.onOpenBeside = onOpenBeside;
        this.onLoadSideReader = onLoadSideReader;
        this.onImportPaper = onImportPaper;
        this.onFetchBook = onFetchBook;
        this.onExportLitMap = onExportLitMap;
        this.onExportCanvas = onExportCanvas;
        this.onOpenObsidianFile = onOpenObsidianFile;
        this.onSendToDinhBatch = onSendToDinhBatch;
        this.agentService = agentService || null;
        this.researchTools = researchTools || null;
        this.onGetCitationContexts = onGetCitationContexts;
        this.onOpenInObsidian = onOpenInObsidian;
        this.resolveObsidianPathForNode = resolveObsidianPathForNode;
        this.onSearchLibraryPapers = onSearchLibraryPapers;
        this.bookFetchers = bookFetchers || { zlibrary: false, lgfetcher: false };
        this.onAddSeed = onAddSeed;
        this.onRemoveSeed = onRemoveSeed;
        this.onExpandNode = onExpandNode;
        this.onSaveToCollection = onSaveToCollection;
        this.onListCollections = onListCollections;
        this.onSaveWorkspace = onSaveWorkspace;
        this.onListWorkspaces = onListWorkspaces;
        this.onLoadWorkspace = onLoadWorkspace;
        this.onDeleteWorkspace = onDeleteWorkspace;
        this.onImportWorkspaceJSON = onImportWorkspaceJSON;
        this.onFindFullText = onFindFullText;
        this.customActionsRules = typeof customActionsRules === 'function'
            ? (customActionsRules() || [])
            : (Array.isArray(customActionsRules) ? customActionsRules : []);
        this.preferredCustomRuleID = String(preferredCustomRuleID || '');
        this.onRunCustomAction = onRunCustomAction;
        this.layoutMode = 'gravity';
        this.columnsMeta = null;
        this.timelineMeta = null;
        this.selectedNodeID = null;
        this.hoveredNodeID = null;
        this.importedNodeIDs = new Set();
        this.fullTextPendingIDs = new Set();
        this.pinnedNodeIDs = new Set();
        this.expandingNodeIDs = new Set();
        this.activeProviderFilter = 'all';
        this.unresolvedOnly = false;
        this.sharedOnly = false;
        this.campsMode = false;
        this.clusterByNodeID = new Map();
        this.activePath = null;
        this.gapsOpen = false;
        this._saveModal = null;
        this._saveWorkspacePopover = null;
        this._workspacesPopover = null;
        this.sideDrawerCleanup = null;
        this.sideDrawerController = null;
        this.sideDrawerDock = 'right';
        this.sideDrawerWidth = 440;
        this.sideDrawerNode = null;
        this.sideDrawerOpen = false;
        this.sideDrawerDockButtons = [];
        this.detailsCollapsed = false;
        this.sideReaderStack = [];
        this.activeSideStackID = '';
        this.sideStackCollapsed = false;
        this.sideDrawerBodyEl = null;
        this.legendCollapsed = false;
        this.statusMessage = '';
        this.onError = onError;
        this.createSimulation = createSimulation;
        this.measure = measure || (() => this.measureCanvas());
        this.requestFrame = requestAnimationFrame
            || this.ownerWindow.requestAnimationFrame?.bind(this.ownerWindow)
            || (callback => this.ownerWindow.setTimeout(callback, 16));
        this.cancelFrame = cancelAnimationFrame
            || this.ownerWindow.cancelAnimationFrame?.bind(this.ownerWindow)
            || (id => this.ownerWindow.clearTimeout(id));
        this.nodes = [];
        this.edges = [];
        this.nodeByID = new Map();
        this.snapshot = null;
        this.selectedItemID = null;
        this.filter = 'all';
        this.graphFilters = {
            direction: 'both',
            showReferences: true,
            showCitedBy: true,
            showCrossEdges: true,
            locality: '',
            soloSeedID: '',
            overlapKind: '',
            yearFrom: '',
            yearTo: '',
            hopDepth: 1,
            sharedOnly: false,
        };
        this.transform = { x: 0, y: 0, scale: 1 };
        this.frameID = null;
        this.simulation = null;
        this.destroyed = false;
        this.pointer = null;
        this.listeners = [];
        this.navigationError = '';
        this.keepFocusedNodeCentered = false;
        this.motionQuery = this.ownerWindow.matchMedia?.(
            '(prefers-reduced-motion: reduce)'
        ) || null;
        this.themeQuery = this.ownerWindow.matchMedia?.(
            '(prefers-color-scheme: dark)'
        ) || null;

        this.root = this.element('div', 'citation-graph-host');
        if (!this.root.attachShadow) {
            throw new Error(this.message('error.citationGraphViewUnavailable'));
        }
        this.mount = this.root.attachShadow({ mode: 'open' });
        this.mount.appendChild(this.element('style', '', stylesheetText));
        this.buildInterface();
        this.bindControls();
        this.resizeObserver = this.createObserver(createResizeObserver);
        this.resizeObserver?.observe?.(this.root);
        this.resizeObserver?.observe?.(this.canvasWrap);
        this.resizeCanvas();
    }

    resize() {
        if (this.destroyed) return;
        const previousWidth = this.cssWidth;
        const previousHeight = this.cssHeight;
        this.resizeCanvas();
        if (this.nodes.length
            && (this.cssWidth !== previousWidth
                || this.cssHeight !== previousHeight)) {
            this.keepFocusedNodeCentered = Boolean(this.selectedNode());
            this.startSimulation();
            this.centerNode(this.selectedNode());
        }
        this.scheduleDraw();
    }

    buildInterface() {
        const shell = this.element('div', 'citation-graph-shell');
        const toolbar = this.element('header', 'citation-graph-toolbar');
        const identity = this.element('div', 'citation-graph-identity');
        this.libraryName = this.element('h1', 'citation-graph-title');
        this.counts = this.element('div', 'citation-graph-counts');
        identity.append(this.libraryName, this.counts);

        const searchWrap = this.element('div', 'citation-graph-search-wrap');
        this.search = this.element('input', 'citation-graph-search');
        this.search.type = 'search';
        this.search.autocomplete = 'off';
        this.search.placeholder = this.message('graph.searchPlaceholder');
        this.search.setAttribute(
            'aria-label',
            this.message('graph.search')
        );
        this.searchResults = this.element(
            'div',
            'citation-graph-search-results'
        );
        this.searchResults.setAttribute('role', 'listbox');
        searchWrap.append(this.search, this.searchResults);

        const filters = this.element('div', 'citation-graph-filters');
        filters.setAttribute('role', 'group');
        filters.setAttribute(
            'aria-label',
            this.message('graph.filter')
        );
        this.allFilter = this.textButton(
            this.message('graph.filterAll'),
            'citation-graph-filter'
        );
        this.allFilter.dataset.filter = 'all';
        this.connectedFilter = this.textButton(
            this.message('graph.filterConnected'),
            'citation-graph-filter'
        );
        this.connectedFilter.dataset.filter = 'connected';
        this.sharedOnlyFilter = this.textButton(
            this.message('graph.sharedOnly'),
            'citation-graph-filter citation-graph-shared-filter'
        );
        this.sharedOnlyFilter.dataset.filter = 'shared';
        this.sharedOnlyFilter.setAttribute('aria-pressed', 'false');
        this.sharedOnlyFilter.disabled = true;

        this.directionGroup = this.element('div', 'citation-graph-pill-group');
        this.directionGroup.setAttribute('aria-label', this.message('graph.direction'));
        this.refsToggleBtn = this.textButton(
            this.message('graph.toggleRefs', { count: 0 }),
            'citation-graph-pill is-refs'
        );
        this.refsToggleBtn.dataset.dirToggle = 'refs';
        this.refsToggleBtn.setAttribute('aria-pressed', 'true');
        this.citedByToggleBtn = this.textButton(
            this.message('graph.toggleCitedBy', { count: 0 }),
            'citation-graph-pill is-citedby'
        );
        this.citedByToggleBtn.dataset.dirToggle = 'cited-by';
        this.citedByToggleBtn.setAttribute('aria-pressed', 'true');
        this.crossEdgesToggleBtn = this.textButton(
            this.message('graph.toggleCross'),
            'citation-graph-pill is-cross'
        );
        this.crossEdgesToggleBtn.dataset.dirToggle = 'cross';
        this.crossEdgesToggleBtn.setAttribute('aria-pressed', 'true');
        this.directionGroup.append(this.refsToggleBtn, this.citedByToggleBtn, this.crossEdgesToggleBtn);

        this.localityGroup = this.element('div', 'citation-graph-pill-group');
        this.localityGroup.setAttribute('aria-label', this.message('graph.locality'));
        this.localityButtons = [
            ['all', 'graph.localityAll'],
            ['local', 'graph.localityLocal'],
            ['external', 'graph.localityExternal'],
        ].map(([value, key]) => {
            const btn = this.textButton(this.message(key), 'citation-graph-pill');
            btn.dataset.locality = value;
            btn.setAttribute('aria-pressed', String(value === 'all'));
            this.localityGroup.appendChild(btn);
            return btn;
        });

        this.layoutGroup = this.element('div', 'citation-graph-pill-group');
        this.layoutGroup.setAttribute('aria-label', this.message('graph.layout'));
        this.layoutButtons = [
            ['gravity', 'graph.layoutGravity'],
            ['columns', 'graph.layoutColumns'],
            ['timeline', 'graph.layoutTimeline'],
            ['force', 'graph.layoutForce'],
        ].map(([value, key]) => {
            const btn = this.textButton(this.message(key), 'citation-graph-pill');
            btn.dataset.layout = value;
            btn.setAttribute('aria-pressed', String(value === this.layoutMode));
            this.layoutGroup.appendChild(btn);
            return btn;
        });

        this.yearWrap = this.element('div', 'citation-graph-year-wrap');
        this.yearFromFilter = this.numberFilter(
            this.message('graph.yearFrom'),
            'graph-year-from'
        );
        this.yearToFilter = this.numberFilter(
            this.message('graph.yearTo'),
            'graph-year-to'
        );
        this.yearClearBtn = this.textButton('×', 'citation-graph-year-clear');
        this.yearClearBtn.title = 'Clear year filter';
        this.yearClearBtn.setAttribute('aria-label', 'Clear year filter');
        this.yearClearBtn.hidden = true;
        this.yearWrap.append(this.yearFromFilter, this.yearToFilter, this.yearClearBtn);

        this.hopGroup = this.element('div', 'citation-graph-pill-group');
        this.hopGroup.setAttribute('aria-label', this.message('graph.hopDepth'));
        this.hopButtons = [1, 2, 3].map(depth => {
            const btn = this.textButton(
                this.message('graph.hopValue', { count: depth }),
                'citation-graph-pill'
            );
            btn.dataset.hop = String(depth);
            btn.setAttribute('aria-pressed', String(depth === 1));
            this.hopGroup.appendChild(btn);
            return btn;
        });

        this.visibleCount = this.element(
            'span',
            'citation-graph-visible-count sr-only'
        );
        this.visibleCount.setAttribute('aria-live', 'polite');
        filters.append(
            this.allFilter,
            this.connectedFilter,
            this.sharedOnlyFilter,
            this.directionGroup,
            this.localityGroup,
            this.layoutGroup,
            this.yearWrap,
            this.hopGroup,
            this.visibleCount
        );

        const actions = this.element('div', 'citation-graph-actions');
        if (typeof this.onTogglePopOut === 'function') {
            this.popOutButton = this.textButton(
                this.message(this.isPoppedOut ? 'graph.dockToTab' : 'graph.popOut'),
                'citation-graph-tool-button'
            );
            this.popOutButton.dataset.action = 'toggle-pop-out';
            actions.appendChild(this.popOutButton);
        }
        this.gapsButton = this.textButton(
            this.message('graph.gaps'),
            'citation-graph-tool-button'
        );
        this.gapsButton.dataset.action = 'toggle-gaps';
        this.gapsButton.setAttribute('aria-pressed', 'false');
        actions.appendChild(this.gapsButton);

        this.campsButton = this.textButton(
            this.message('graph.camps'),
            'citation-graph-tool-button'
        );
        this.campsButton.dataset.action = 'toggle-camps';
        this.campsButton.setAttribute('aria-pressed', 'false');
        actions.appendChild(this.campsButton);

        if (typeof this.onSaveToCollection === 'function') {
            this.saveToZoteroButton = this.textButton(
                this.message('graph.saveToZotero'),
                'citation-graph-tool-button citation-graph-save-zotero-btn'
            );
            this.saveToZoteroButton.dataset.action = 'save-to-zotero';
            actions.appendChild(this.saveToZoteroButton);
        }
        if (typeof this.onSaveWorkspace === 'function') {
            this.saveWorkspaceWrap = this.element('div', 'citation-graph-popover-anchor');
            this.saveWorkspaceButton = this.textButton(
                this.message('graph.workspaceSave'),
                'citation-graph-tool-button'
            );
            this.saveWorkspaceButton.dataset.action = 'save-workspace';
            this.saveWorkspaceWrap.appendChild(this.saveWorkspaceButton);
            actions.appendChild(this.saveWorkspaceWrap);
        }
        if (typeof this.onListWorkspaces === 'function') {
            this.workspacesWrap = this.element('div', 'citation-graph-popover-anchor');
            this.workspacesButton = this.textButton(
                `${this.message('graph.workspaces')} ▾`,
                'citation-graph-tool-button'
            );
            this.workspacesButton.dataset.action = 'toggle-workspaces';
            this.workspacesWrap.appendChild(this.workspacesButton);
            actions.appendChild(this.workspacesWrap);
        }

        if (typeof this.onExportLitMap === 'function') {
            this.exportLitMapButton = this.textButton(
                this.message('graph.exportLitMap'),
                'citation-graph-export-litmap'
            );
            this.exportLitMapButton.dataset.action = 'export-lit-map';
            actions.appendChild(this.exportLitMapButton);
        }
        if (typeof this.onExportCanvas === 'function') {
            this.exportCanvasButton = this.textButton(
                this.message('graph.exportCanvas'),
                'citation-graph-tool-button'
            );
            this.exportCanvasButton.dataset.action = 'export-canvas';
            actions.appendChild(this.exportCanvasButton);
        }
        if (this.agentService) {
            this.aiAgentButton = this.textButton(
                'Ask AI',
                'citation-graph-tool-button'
            );
            this.aiAgentButton.dataset.action = 'toggle-ai-drawer';
            actions.appendChild(this.aiAgentButton);
        }
        this.refreshButton = this.iconButton(
            'refresh',
            LUCIDE_ICONS.refreshCw,
            this.message('graph.refresh')
        );
        this.zoomOutButton = this.iconButton(
            'zoom-out',
            LUCIDE_ICONS.zoomOut,
            this.message('graph.zoomOut')
        );
        this.zoomInButton = this.iconButton(
            'zoom-in',
            LUCIDE_ICONS.zoomIn,
            this.message('graph.zoomIn')
        );
        this.resetButton = this.iconButton(
            'reset',
            LUCIDE_ICONS.rotateCcw,
            this.message('graph.resetView')
        );
        this.toggleSideReaderButton = this.textButton(
            '◧',
            'citation-graph-sidebar-toggle'
        );
        this.toggleSideReaderButton.dataset.action = 'toggle-side-reader';
        this.toggleSideReaderButton.title = this.message('sideReader.toggleLeftSidebar');
        this.toggleSideReaderButton.setAttribute('aria-label', this.message('sideReader.toggleLeftSidebar'));
        this.toggleSideReaderButton.setAttribute('aria-pressed', 'false');
        this.toggleDetailsButton = this.textButton(
            '◨',
            'citation-graph-sidebar-toggle'
        );
        this.toggleDetailsButton.dataset.action = 'toggle-details-sidebar';
        this.toggleDetailsButton.title = this.message('sideReader.toggleRightSidebar');
        this.toggleDetailsButton.setAttribute('aria-label', this.message('sideReader.toggleRightSidebar'));
        this.toggleDetailsButton.setAttribute('aria-pressed', 'true');
        actions.append(
            this.refreshButton,
            this.zoomOutButton,
            this.zoomInButton,
            this.resetButton,
            this.toggleSideReaderButton,
            this.toggleDetailsButton
        );
        toolbar.append(identity, searchWrap, filters, actions);

        this.content = this.element('div', 'citation-graph-content');
        this.canvasWrap = this.element('div', 'citation-graph-canvas-wrap');
        this.canvas = this.element('canvas', 'citation-graph-canvas');
        this.canvas.setAttribute('aria-hidden', 'true');
        this.emptyState = this.element('div', 'citation-graph-empty');
        this.emptyState.hidden = true;
        this.status = this.element('div', 'citation-graph-status');
        this.status.setAttribute('role', 'status');
        this.status.setAttribute('aria-live', 'polite');
        this.hoverDetails = this.element('div', 'citation-graph-hover');
        this.hoverDetails.hidden = true;
        this.hoverDetails.setAttribute('role', 'tooltip');
        this.hoverTitle = this.element('strong', 'citation-graph-hover-title');
        this.hoverMeta = this.element('span', 'citation-graph-hover-meta');
        this.hoverDetails.append(this.hoverTitle, this.hoverMeta);
        this.legend = this.buildLegend();
        this.pathBanner = this.textButton('', 'citation-graph-path-banner');
        this.pathBanner.hidden = true;
        this.gapsDrawer = this.element('aside', 'citation-graph-gaps-drawer');
        this.gapsDrawer.hidden = true;
        this.canvasWrap.append(
            this.canvas,
            this.resetLayoutButton = this.textButton(
                this.message('graph.positionsMovedReset'),
                'citation-graph-reset-layout-pill'
            ),
            this.pathBanner,
            this.gapsDrawer,
            this.emptyState,
            this.legend,
            this.status,
            this.toastBanner = this.element('div', 'citation-graph-toast'),
            this.hoverDetails
        );
        this.toastBanner.hidden = true;
        this._toastTimer = null;
        this.resetLayoutButton.hidden = true;
        this.resetLayoutButton.dataset.action = 'reset-layout';

        this.subbar = this.element('div', 'citation-graph-subbar');
        this.subbar.hidden = true;
        this.seedsBar = this.element('div', 'citation-graph-seeds-bar');
        this.providersBar = this.element('div', 'citation-graph-providers-bar');
        this.subbar.append(this.seedsBar, this.providersBar);

        this.details = this.element('aside', 'citation-graph-details');
        this.details.setAttribute(
            'aria-label',
            this.message('graph.details')
        );
        this.sideResizer = this.element('div', 'citation-graph-side-resizer');
        this.sideResizer.hidden = true;
        this.sideResizer.setAttribute('role', 'separator');
        this.sideResizer.setAttribute('aria-orientation', 'vertical');
        this.sideResizer.setAttribute('aria-label', this.message('sideReader.resize'));
        this.sideDrawer = this.element('aside', 'citation-graph-side-drawer');
        this.sideDrawer.hidden = true;
        this.aiAgentDrawer = this.agentService
            ? new AIAgentDrawer({
                document: this.document,
                agentService: this.agentService,
                researchTools: this.researchTools,
                onOpenObsidianFile: this.onOpenObsidianFile,
                onError: this.onError,
                getContext: () => {
                    const seed = this.seedNode();
                    const selected = this.selectedNode();
                    return {
                        itemID: seed?.itemID ?? selected?.itemID ?? null,
                        libraryID: this.snapshot?.libraryID ?? 1,
                        paperTitle: seed?.title || selected?.title || '',
                        selectedNode: selected && selected !== seed ? selected : null,
                        nodes: this.nodes,
                        edges: this.edges,
                        seeds: this.nodes.filter(n => n.isSeed),
                    };
                },
            })
            : null;
        this.content.append(this.canvasWrap, this.sideResizer, this.details, this.sideDrawer);
        if (this.aiAgentDrawer) {
            this.content.appendChild(this.aiAgentDrawer.root);
        }
        shell.append(toolbar, this.subbar, this.content);
        this.mount.appendChild(shell);
        this.context = this.canvas.getContext?.('2d') || null;
    }

    bindControls() {
        this.listen(this.search, 'input', () => this.renderSearchResults());
        this.listen(this.searchResults, 'click', event => {
            const button = event.target?.closest?.('button[data-node-id], button[data-item-id]');
            const node = this.nodeForControl(button);
            if (!node) return;
            this.focus(node.id);
            this.searchResults.hidden = true;
        });
        this.listen(this.details, 'click', event => {
            const button = event.target?.closest?.('button');
            if (!button) return;
            if (button.dataset.action === 'open-paper') {
                this.openPaper(this.selectedNode());
                return;
            }
            if (button.dataset.action === 'open-pdf') {
                const selected = this.selectedNode();
                if (selected) {
                    if (typeof this.onLoadSideReader === 'function') {
                        void this.openEmbeddedSideReader(selected, { preferredMode: 'pdf' });
                    }
                    else {
                        this.openPaperPDF(selected);
                    }
                }
                return;
            }
            if (button.dataset.action === 'open-beside') {
                const selected = this.selectedNode();
                if (selected) {
                    if (typeof this.onLoadSideReader === 'function') {
                        void this.openEmbeddedSideReader(selected);
                    }
                    else {
                        this.onOpenBeside?.(selected);
                    }
                }
                return;
            }
            if (button.dataset.action === 'open-obsidian') {
                const selected = this.selectedNode();
                if (selected) void this.handleOpenInObsidian(selected);
                return;
            }
            if (button.dataset.action === 'ask-agent-node') {
                const selected = this.selectedNode();
                if (selected && this.aiAgentDrawer) {
                    this.aiAgentDrawer.open({
                        prompt: `Trace how the active paper cites "${selected.title || selected.id}" (${selected.year || 'n.d.'}): explain the exact claim/method being cited and pinpoint where in the target paper it corresponds.`,
                        autoRun: true,
                    });
                }
                return;
            }
            if (button.dataset.action === 'send-dinh-batch') {
                const selected = this.selectedNode();
                if (selected && typeof this.onSendToDinhBatch === 'function') {
                    button.disabled = true;
                    void Promise.resolve(this.onSendToDinhBatch({ items: [selected] }))
                        .then(res => {
                            if (res?.ok) {
                                this.statusMessage = `Queued in ${res.mode === 'dinh-batch' ? 'dinh-batch' : 'Zotero'} (${res.count})`;
                                this.renderStatus();
                            }
                        })
                        .catch(err => this.onError?.(err))
                        .finally(() => {
                            if (!this.destroyed && button.isConnected) button.disabled = false;
                        });
                }
                return;
            }
            if (button.dataset.action === 'find-path') {
                const selected = this.selectedNode();
                if (selected) this.findPathToSelected(selected);
                return;
            }
            if (button.dataset.action === 'fetch-book') {
                const selected = this.selectedNode();
                if (selected) void this.handleFetchBook(button.dataset.fetcher || 'zlibrary', selected, button);
                return;
            }
            if (button.dataset.action === 'find-fulltext') {
                const selected = this.selectedNode();
                if (selected) void this.handleFindFullText(selected, button);
                return;
            }
            if (button.dataset.action === 'run-custom-action') {
                const selected = this.selectedNode();
                if (selected) void this.handleRunCustomAction(selected, button.dataset.ruleId || '', button);
                return;
            }
            if (button.dataset.action === 'import-paper') {
                this.importPaper(this.selectedNode(), button);
                return;
            }
            if (button.dataset.action === 'copy-apa') {
                this.copyAPACitation(button.dataset.apa || '', button);
                return;
            }
            if (button.dataset.action === 'add-seed') {
                const selected = this.selectedNode();
                if (selected) this.onAddSeed?.(selected);
                return;
            }
            if (button.dataset.action === 'remove-seed') {
                const selected = this.selectedNode();
                if (selected) this.onRemoveSeed?.(selected);
                return;
            }
            if (button.dataset.action === 'expand-node') {
                const selected = this.selectedNode();
                if (selected) this.handleExpandNode(selected, button);
                return;
            }
            const node = this.nodeForControl(button);
            if (node) this.focus(node.id);
        });
        this.listen(this.resetLayoutButton, 'click', () => this.resetLayout());
        this.listen(this.seedsBar, 'click', event => {
            const btn = event.target?.closest?.('button[data-seed-remove-id]');
            if (btn) {
                const target = this.nodeByID.get(btn.dataset.seedRemoveId);
                if (target) this.onRemoveSeed?.(target);
                return;
            }
            const soloBtn = event.target?.closest?.('button[data-seed-solo-id]');
            if (soloBtn) {
                const id = soloBtn.dataset.seedSoloId || '';
                this.graphFilters.soloSeedID = this.graphFilters.soloSeedID === id ? '' : id;
                this.renderSubbar();
                this.filtersChanged();
                return;
            }
            const addToggle = event.target?.closest?.('button[data-action="toggle-add-seed"]');
            if (addToggle) {
                this.toggleAddSeedPopover();
                return;
            }
            const pickBtn = event.target?.closest?.('button[data-pick-seed-id]');
            if (pickBtn) {
                const chosen = this._addSeedCandidates?.find(c => String(c.id || c.itemID) === pickBtn.dataset.pickSeedId)
                    || this.nodeByID.get(pickBtn.dataset.pickSeedId);
                if (chosen) {
                    this.closeAddSeedPopover();
                    this.onAddSeed?.(chosen);
                }
            }
        });
        this.listen(this.providersBar, 'click', event => {
            const overlapBtn = event.target?.closest?.('button[data-overlap-filter]');
            if (overlapBtn) {
                const kind = overlapBtn.dataset.overlapFilter || '';
                const nextKind = this.graphFilters.overlapKind === kind ? '' : kind;
                this.graphFilters.overlapKind = nextKind;
                if (nextKind && this.sharedOnly) {
                    this.sharedOnly = false;
                    this.graphFilters.sharedOnly = false;
                }
                this.renderSubbar();
                this.filtersChanged();
                return;
            }
            const unresBtn = event.target?.closest?.('button[data-action="toggle-unresolved"]');
            if (unresBtn) {
                this.unresolvedOnly = !this.unresolvedOnly;
                this.renderSubbar();
                this.renderSearchResults();
                this.updateFilterControls();
                this.scheduleDraw();
                return;
            }
            const pill = event.target?.closest?.('button[data-provider-id]');
            if (!pill) return;
            const pid = pill.dataset.providerId || 'all';
            this.activeProviderFilter = pid;
            this.renderSubbar();
            this.renderSearchResults();
            this.updateFilterControls();
            this.scheduleDraw();
        });
        this.listen(this.details, 'dblclick', event => {
            const button = event.target?.closest?.('button[data-node-id], button[data-item-id]');
            const node = this.nodeForControl(button);
            if (node && !node.external && node.local !== false) this.openPaper(node);
        });
        this.listen(this.allFilter, 'click', () => this.setFilter('all'));
        this.listen(
            this.connectedFilter,
            'click',
            () => this.setFilter('connected')
        );
        this.listen(this.sharedOnlyFilter, 'click', () => {
            if (this.sharedOnlyFilter.disabled) return;
            this.sharedOnly = !this.sharedOnly;
            this.graphFilters.sharedOnly = this.sharedOnly;
            if (this.sharedOnly && this.graphFilters.overlapKind) {
                this.graphFilters.overlapKind = '';
                this.renderSubbar();
            }
            this.filtersChanged();
        });
        if (this.popOutButton) {
            this.listen(this.popOutButton, 'click', () => {
                void this.onTogglePopOut?.();
            });
        }
        if (this.gapsButton) {
            this.listen(this.gapsButton, 'click', () => this.toggleGapsDrawer());
        }
        if (this.campsButton) {
            this.listen(this.campsButton, 'click', () => {
                this.campsMode = !this.campsMode;
                this.campsButton.setAttribute('aria-pressed', String(this.campsMode));
                this.renderDetails();
                this.scheduleDraw();
            });
        }
        if (this.saveToZoteroButton) {
            this.listen(this.saveToZoteroButton, 'click', () => {
                void this.openSaveToZoteroModal();
            });
        }
        if (this.saveWorkspaceButton) {
            this.listen(this.saveWorkspaceButton, 'click', () => {
                this.toggleSaveWorkspacePopover();
            });
        }
        if (this.workspacesButton) {
            this.listen(this.workspacesButton, 'click', () => {
                void this.toggleWorkspacesPopover();
            });
        }
        if (this.sideResizer) {
            this.listen(this.sideResizer, 'pointerdown', event => this.startSideDrawerResize(event));
        }
        if (this.toggleSideReaderButton) {
            this.listen(this.toggleSideReaderButton, 'click', () => this.toggleSideReaderSidebar());
        }
        if (this.toggleDetailsButton) {
            this.listen(this.toggleDetailsButton, 'click', () => this.toggleDetailsSidebar());
        }
        if (this.pathBanner) {
            this.listen(this.pathBanner, 'click', () => this.clearActivePath());
        }
        if (this.exportLitMapButton) {
            this.listen(this.exportLitMapButton, 'click', () => {
                void this.handleExportLitMap();
            });
        }
        if (this.exportCanvasButton) {
            this.listen(this.exportCanvasButton, 'click', () => {
                void this.handleExportCanvas();
            });
        }
        if (this.aiAgentButton) {
            this.listen(this.aiAgentButton, 'click', () => {
                this.aiAgentDrawer?.toggle?.();
                this.scheduleDraw();
            });
        }
        this.listen(this.refsToggleBtn, 'click', () => {
            this.graphFilters.showReferences = !(this.graphFilters.showReferences !== false);
            this.syncLegacyDirection();
            this.filtersChanged();
        });
        this.listen(this.citedByToggleBtn, 'click', () => {
            this.graphFilters.showCitedBy = !(this.graphFilters.showCitedBy !== false);
            this.syncLegacyDirection();
            this.filtersChanged();
        });
        this.listen(this.crossEdgesToggleBtn, 'click', () => {
            this.graphFilters.showCrossEdges = !(this.graphFilters.showCrossEdges !== false);
            this.filtersChanged();
        });
        for (const btn of this.localityButtons) {
            this.listen(btn, 'click', () => {
                const locality = btn.dataset.locality || 'all';
                this.graphFilters.locality = locality === 'all' ? '' : locality;
                this.filtersChanged();
            });
        }
        for (const btn of this.layoutButtons) {
            this.listen(btn, 'click', () => {
                const next = btn.dataset.layout || 'gravity';
                this.layoutMode = ['gravity', 'columns', 'timeline', 'force'].includes(next)
                    ? next
                    : 'gravity';
                this.updateFilterControls();
                this.startSimulation();
                this.scheduleDraw();
            });
        }
        this.listen(this.yearFromFilter, 'input', () => {
            this.graphFilters.yearFrom = this.yearFromFilter.value;
            this.filtersChanged();
        });
        this.listen(this.yearToFilter, 'input', () => {
            this.graphFilters.yearTo = this.yearToFilter.value;
            this.filtersChanged();
        });
        this.listen(this.yearClearBtn, 'click', () => {
            this.graphFilters.yearFrom = '';
            this.graphFilters.yearTo = '';
            this.filtersChanged();
        });
        for (const btn of this.hopButtons) {
            this.listen(btn, 'click', () => {
                this.graphFilters.hopDepth = Number(btn.dataset.hop) || 1;
                this.filtersChanged();
            });
        }
        this.listen(this.refreshButton, 'click', () => this.onRefresh?.());
        this.listen(this.zoomOutButton, 'click', () => this.zoomBy(0.8));
        this.listen(this.zoomInButton, 'click', () => this.zoomBy(1.25));
        this.listen(this.resetButton, 'click', () => this.resetView());
        this.listen(this.canvas, 'wheel', event => this.handleWheel(event));
        this.listen(
            this.canvas,
            'pointerdown',
            event => this.handlePointerDown(event)
        );
        this.listen(
            this.canvas,
            'pointermove',
            event => this.handlePointerMove(event)
        );
        this.listen(
            this.canvas,
            'pointerup',
            event => this.handlePointerUp(event)
        );
        this.listen(
            this.canvas,
            'pointercancel',
            event => this.handlePointerUp(event)
        );
        this.listen(this.canvas, 'pointerleave', () => this.hideHoverDetails());
        this.listen(this.canvas, 'dblclick', event => {
            const node = this.hitTest(event);
            if (node) this.openPaper(node);
        });
        if (this.motionQuery?.addEventListener) {
            this.listen(this.motionQuery, 'change', () => this.startSimulation());
        }
        if (this.themeQuery?.addEventListener) {
            this.listen(this.themeQuery, 'change', () => this.scheduleDraw());
        }
    }

    render(snapshot) {
        if (this.destroyed || !snapshot) return;
        const hadSnapshot = Boolean(this.snapshot);
        const previousRequestedSelection = this.snapshot?.selectedItemID;
        const previousNodes = new Map(this.nodes.map(node => [node.id, node]));
        this.snapshot = snapshot;
        this.nodes = (Array.isArray(snapshot.nodes) ? snapshot.nodes : []).map(
            node => {
                const previous = previousNodes.get(node.id);
                const keepPin = previous?.pinned || this.pinnedNodeIDs.has(node.id);
                return {
                    ...node,
                    x: Number.isFinite(previous?.x) ? previous.x : undefined,
                    y: Number.isFinite(previous?.y) ? previous.y : undefined,
                    vx: finite(previous?.vx, 0),
                    vy: finite(previous?.vy, 0),
                    ...(keepPin && Number.isFinite(previous?.x) ? { fx: previous.x, fy: previous.y, pinned: true } : {}),
                };
            }
        );
        seedCitationGraphPositions(this.nodes, {
            width: this.cssWidth || DEFAULT_WIDTH,
            height: this.cssHeight || DEFAULT_HEIGHT,
        });
        this.nodeByID = new Map(this.nodes.map(node => [node.id, node]));
        this.edges = normalizeEdges(snapshot.edges, this.nodeByID);
        this.clusterByNodeID = detectCitationClusters(this.nodes, this.edges);
        if (this.gapsOpen) this.renderGapsDrawer();
        this.libraryName.textContent = snapshot.libraryName
            || this.message('graph.title');
        this.counts.textContent = `${this.countMessage(
            'paper',
            this.nodes.length
        )} · ${this.countMessage('citation', this.edges.length)}`;
        this.renderSubbar();
        this.renderStatus();
        this.startSimulation();
        this.updateFilterControls();
        this.renderSearchResults();

        const selectedStillExists = this.nodes.some(node => (
            (this.selectedNodeID && node.id === this.selectedNodeID)
            || sameItemID(node.itemID, this.selectedItemID)
        ));
        const requestedSelection = snapshot.selectedItemID;
        const hasRequestedSelection = requestedSelection !== null
            && requestedSelection !== undefined;
        const requestedSelectionChanged = hasRequestedSelection && (
            !hadSnapshot
            || !sameItemID(requestedSelection, previousRequestedSelection)
        );
        if (hasRequestedSelection
            && (!selectedStillExists || requestedSelectionChanged)) {
            this.focus(requestedSelection, { center: true });
        }
        else if (!selectedStillExists) {
            this.selectedItemID = this.nodes[0]?.itemID ?? null;
            this.selectedNodeID = this.nodes[0]?.id ?? null;
            this.renderDetails();
        }
        else {
            this.renderDetails();
        }
        if (this.layoutMode !== 'force' && this.nodes.length > 8 && !hadSnapshot) {
            this.keepFocusedNodeCentered = false;
            this.fitViewportIfOverflowing({ centerBox: true });
        }
        this.scheduleDraw();
    }

    focus(itemIDOrNodeID, { center = true } = {}) {
        if (this.destroyed) return false;
        const node = this.nodes.find(candidate => (
            candidate.id === String(itemIDOrNodeID ?? '')
            || sameItemID(candidate.itemID, itemIDOrNodeID)
        ));
        if (!node) return false;
        this.selectedNodeID = node.id;
        this.selectedItemID = node.itemID ?? null;
        this.updateFilterControls();
        this.renderSearchResults();
        if (center) {
            if (this.layoutMode === 'force' || this.nodes.length <= 8) {
                this.keepFocusedNodeCentered = true;
                this.centerNode(node);
            }
            else {
                this.keepFocusedNodeCentered = false;
                this.fitViewportIfOverflowing({ centerBox: true });
            }
        }
        this.renderDetails();
        this.scheduleDraw();
        return true;
    }

    destroy() {
        if (this.destroyed) return;
        this.destroyed = true;
        this.clearSideReaderStack();
        this.closeEmbeddedSideReader({ skipResize: true });
        this.closeSaveToZoteroModal();
        this.closeSaveWorkspacePopover();
        this.closeWorkspacesPopover();
        this.closeAddSeedPopover();
        this.hideExportToast();
        this.aiAgentDrawer?.destroy?.();
        this.aiAgentDrawer = null;
        if (this.frameID !== null) {
            this.cancelFrame(this.frameID);
            this.frameID = null;
        }
        this.simulation?.stop?.();
        this.simulation = null;
        this.resizeObserver?.disconnect?.();
        this.resizeObserver = null;
        for (const dispose of this.listeners.splice(0)) dispose();
        this.mount.replaceChildren();
        this.nodes = [];
        this.edges = [];
        this.nodeByID.clear();
    }

    seedNode() {
        const requested = this.snapshot?.selectedItemID;
        if (requested !== null && requested !== undefined) {
            const match = this.nodes.find(node => (
                !node.external && sameItemID(node.itemID, requested)
            ));
            if (match) return match;
        }
        return this.selectedNode();
    }

    activeSeedIDs() {
        const set = new Set();
        for (const id of Array.isArray(this.snapshot?.seedNodeIDs) ? this.snapshot.seedNodeIDs : []) {
            if (id) set.add(String(id));
        }
        for (const node of this.nodes) {
            if (node?.isSeed && node?.id) set.add(String(node.id));
        }
        const primary = this.seedNode()?.id;
        if (primary) set.add(String(primary));
        return [...set];
    }

    startSimulation() {
        this.simulation?.stop?.();
        const width = this.cssWidth || DEFAULT_WIDTH;
        const height = this.cssHeight || DEFAULT_HEIGHT;
        const seedIDs = this.activeSeedIDs();
        const seedID = seedIDs[0] || '';
        if (this.layoutMode === 'gravity') {
            this.timelineMeta = null;
            this.columnsMeta = null;
            computeGravityPositions(this.nodes, this.edges, {
                width,
                height,
                focusNodeID: seedID,
                focusNodeIDs: seedIDs,
            });
        }
        else if (this.layoutMode === 'columns') {
            this.timelineMeta = null;
            this.columnsMeta = computeColumnsPositions(this.nodes, this.edges, {
                width,
                height,
                focusNodeID: seedID,
                focusNodeIDs: seedIDs,
            });
        }
        else if (this.layoutMode === 'timeline') {
            this.columnsMeta = null;
            this.timelineMeta = computeTimelinePositions(this.nodes, {
                width,
                height,
                focusNodeID: seedID,
                focusNodeIDs: seedIDs,
                edges: this.edges,
            });
        }
        else {
            this.timelineMeta = null;
            this.columnsMeta = null;
            const roles = classifyCitationRoles(this.nodes, this.edges, seedID, seedIDs);
            for (const node of this.nodes) {
                node.role = roles.get(node.id) || 'other';
            }
        }
        this.simulation = this.createSimulation(this.nodes, this.edges, {
            width,
            height,
            layoutMode: this.layoutMode,
        });
        if (this.prefersReducedMotion()) {
            this.simulation?.stop?.();
            this.simulation?.tick?.(240);
            if (this.layoutMode === 'force' || this.nodes.length <= 8) {
                this.centerNode(this.selectedNode());
            }
            else {
                this.fitViewportIfOverflowing({ centerBox: true });
            }
            this.keepFocusedNodeCentered = false;
            this.scheduleDraw();
            return;
        }
        if (this.layoutMode !== 'force' && this.nodes.length > 8) {
            this.keepFocusedNodeCentered = false;
            this.fitViewportIfOverflowing({ centerBox: true });
        }
        this.simulation?.on?.('tick', () => {
            if (this.keepFocusedNodeCentered) {
                this.centerNode(this.selectedNode());
            }
            this.scheduleDraw();
        });
        this.simulation?.on?.('end', () => {
            if (this.destroyed) return;
            if (this.keepFocusedNodeCentered) {
                this.centerNode(this.selectedNode());
                this.keepFocusedNodeCentered = false;
            }
            else if (this.nodes.length > 8) {
                this.fitViewportIfOverflowing({ centerBox: false });
            }
            this.scheduleDraw();
        });
    }

    fitViewportIfOverflowing({ centerBox = false } = {}) {
        const visible = this.visibleNodes();
        if (visible.length <= 8) return;
        const width = this.cssWidth || DEFAULT_WIDTH;
        const height = this.cssHeight || DEFAULT_HEIGHT;
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const node of visible) {
            if (!Number.isFinite(node.x) || !Number.isFinite(node.y)) continue;
            const r = nodeRadius(node) + 36;
            minX = Math.min(minX, node.x - r);
            maxX = Math.max(maxX, node.x + r);
            minY = Math.min(minY, node.y - nodeRadius(node) - 18);
            maxY = Math.max(maxY, node.y + nodeRadius(node) + 28);
        }
        if (!Number.isFinite(minX) || !Number.isFinite(maxX)) return;
        const boxW = Math.max(1, maxX - minX);
        const boxH = Math.max(1, maxY - minY);
        const overflows = boxW > width - 24
            || boxH > height - 24
            || minX < 8
            || maxX > width - 8
            || minY < 8
            || maxY > height - 8;
        if (!overflows && !centerBox) return;
        const scale = overflows
            ? clamp(Math.min((width - 36) / boxW, (height - 36) / boxH), MIN_SCALE, 1)
            : 1;
        const centerX = (minX + maxX) / 2;
        const centerY = (minY + maxY) / 2;
        this.transform = {
            scale,
            x: width / 2 - centerX * scale,
            y: height / 2 - centerY * scale,
        };
    }

    createObserver(factory) {
        if (typeof factory === 'function') {
            return factory(() => this.resize());
        }
        const Observer = this.ownerWindow.ResizeObserver
            || globalThis.ResizeObserver;
        return typeof Observer === 'function'
            ? new Observer(() => this.resize())
            : null;
    }

    resizeCanvas() {
        if (this.destroyed) return;
        const measured = this.measure() || {};
        const width = Math.max(1, finite(measured.width, DEFAULT_WIDTH));
        const height = Math.max(1, finite(measured.height, DEFAULT_HEIGHT));
        const ratio = Math.max(1, finite(this.ownerWindow.devicePixelRatio, 1));
        this.cssWidth = width;
        this.cssHeight = height;
        this.canvas.style.width = `${width}px`;
        this.canvas.style.height = `${height}px`;
        this.canvas.width = Math.round(width * ratio);
        this.canvas.height = Math.round(height * ratio);
        this.pixelRatio = ratio;
        this.scheduleDraw();
    }

    measureCanvas() {
        const bounds = this.canvasWrap.getBoundingClientRect?.();
        return {
            width: bounds?.width || this.canvasWrap.clientWidth || DEFAULT_WIDTH,
            height: bounds?.height || this.canvasWrap.clientHeight || DEFAULT_HEIGHT,
        };
    }

    scheduleDraw() {
        if (this.destroyed || this.frameID !== null) return;
        this.frameID = this.requestFrame(() => {
            this.frameID = null;
            this.draw();
        });
    }

    draw() {
        const context = this.context;
        if (!context || this.destroyed) return;
        const ratio = this.pixelRatio || 1;
        context.setTransform?.(ratio, 0, 0, ratio, 0, 0);
        context.clearRect?.(0, 0, this.cssWidth, this.cssHeight);
        const visible = this.visibleNodes();
        const visibleIDs = new Set(visible.map(node => node.id));
        context.save?.();
        context.translate?.(this.transform.x, this.transform.y);
        context.scale?.(this.transform.scale, this.transform.scale);
        if (this.layoutMode === 'columns' && this.columnsMeta?.bands?.length) {
            this.drawColumnBands(context, this.columnsMeta);
        }
        if (this.layoutMode === 'timeline' && this.timelineMeta?.ticks?.length) {
            this.drawTimelineAxis(context, this.timelineMeta);
        }
        this.drawEdges(context, visibleIDs);
        this.drawNodes(context, visibleIDs);
        context.restore?.();
    }

    drawColumnBands(context, meta) {
        const height = this.cssHeight || DEFAULT_HEIGHT;
        const scale = this.transform.scale || 1;
        const bandHeight = Math.max(120, height - 24);
        for (const band of meta.bands) {
            const isRef = band.role === 'reference';
            const color = isRef ? '#7c3aed' : '#d97706';
            const fill = isRef ? 'rgba(124, 58, 237, 0.06)' : 'rgba(217, 119, 6, 0.06)';
            const stroke = isRef ? 'rgba(124, 58, 237, 0.28)' : 'rgba(217, 119, 6, 0.28)';
            const label = this.message(
                isRef ? 'graph.bandEarlier' : 'graph.bandLater',
                { count: band.count }
            );
            context.save?.();
            context.fillStyle = fill;
            context.strokeStyle = stroke;
            context.lineWidth = 1.2 / scale;
            context.setLineDash?.([3 / scale, 5 / scale]);
            context.beginPath?.();
            if (typeof context.roundRect === 'function') {
                context.roundRect(band.x, 12, band.width, bandHeight, 14);
            }
            else {
                context.rect?.(band.x, 12, band.width, bandHeight);
            }
            context.fill?.();
            context.stroke?.();
            context.setLineDash?.([]);
            context.fillStyle = color;
            context.font = `600 ${11.5 / scale}px system-ui, sans-serif`;
            context.textAlign = 'center';
            context.textBaseline = 'middle';
            context.fillText?.(label, band.x + band.width / 2, 30);
            context.restore?.();
        }
    }

    drawTimelineAxis(context, meta) {
        const height = this.cssHeight || DEFAULT_HEIGHT;
        context.save?.();
        context.strokeStyle = 'rgba(100, 116, 139, 0.22)';
        context.lineWidth = 1 / this.transform.scale;
        context.fillStyle = 'rgba(100, 116, 139, 0.85)';
        context.font = `${11 / Math.max(0.6, Math.sqrt(this.transform.scale))}px sans-serif`;
        context.textAlign = 'center';
        for (const tick of meta.ticks) {
            context.beginPath?.();
            context.moveTo?.(tick.x, 24);
            context.lineTo?.(tick.x, height - 28);
            context.stroke?.();
            context.fillText?.(tick.label, tick.x, height - 10);
        }
        context.restore?.();
    }

    drawEdges(context, visibleIDs) {
        const seedSet = new Set(this.activeSeedIDs());
        const hoveredID = this.hoveredNodeID && visibleIDs.has(this.hoveredNodeID)
            ? this.hoveredNodeID
            : '';
        const activePathEdges = this.activePath?.edgeKeys || null;
        const scale = this.transform.scale || 1;
        context.lineCap = 'round';
        for (const edge of this.edges) {
            if (!visibleIDs.has(edge.source.id) || !visibleIDs.has(edge.target.id)) {
                continue;
            }
            const isCrossEdge = Boolean(edge.crossEdge);
            const fromSeed = seedSet.has(edge.source.id);
            const toSeed = seedSet.has(edge.target.id);
            const isRefEdge = !isCrossEdge && (fromSeed || (!toSeed && edge.target.role === 'reference'));
            const isCiteEdge = !isCrossEdge && !isRefEdge && (toSeed || edge.source.role === 'citation');
            if (isCrossEdge && this.graphFilters.showCrossEdges === false) continue;
            if (!isCrossEdge && isRefEdge && this.graphFilters.showReferences === false) continue;
            if (!isCrossEdge && isCiteEdge && this.graphFilters.showCitedBy === false) continue;
            const isOverlapEdge = Number(edge.target?.seedOverlapCount) >= 2
                || Number(edge.source?.seedOverlapCount) >= 2;
            const isPathEdge = activePathEdges?.has(`${edge.source.id}->${edge.target.id}`) || false;
            const isIncidentHover = !hoveredID
                || edge.source.id === hoveredID
                || edge.target.id === hoveredID;
            context.save?.();
            if (isPathEdge) {
                context.setLineDash?.([]);
                context.lineWidth = 3.2 / scale;
                context.globalAlpha = 0.98;
            }
            else if (activePathEdges) {
                context.setLineDash?.(isCrossEdge ? [2 / scale, 4 / scale] : []);
                context.lineWidth = 1.0 / scale;
                context.globalAlpha = 0.1;
            }
            else if (isCrossEdge) {
                context.setLineDash?.([2 / scale, 4 / scale]);
                context.lineWidth = (isIncidentHover && hoveredID ? 1.8 : 1.05) / scale;
                context.globalAlpha = hoveredID ? (isIncidentHover ? 0.78 : 0.08) : 0.28;
            }
            else if (isCiteEdge) {
                // Cited-By (Newer paper -> Seed): clearly dashed warm orange
                context.setLineDash?.([7 / scale, 4 / scale]);
                context.lineWidth = (hoveredID && isIncidentHover ? 2.6 : (isOverlapEdge ? 2.1 : 1.65)) / scale;
                context.globalAlpha = hoveredID ? (isIncidentHover ? 0.92 : 0.1) : (isOverlapEdge ? 0.78 : 0.56);
            }
            else {
                // References (Seed -> Referenced paper): solid indigo
                context.setLineDash?.([]);
                context.lineWidth = (hoveredID && isIncidentHover ? 2.6 : (isOverlapEdge ? 2.1 : 1.65)) / scale;
                context.globalAlpha = hoveredID ? (isIncidentHover ? 0.92 : 0.1) : (isOverlapEdge ? 0.78 : 0.54);
            }
            const strokeColor = isPathEdge
                ? '#ec4899'
                : isCrossEdge
                    ? '#94a3b8'
                    : isRefEdge
                        ? '#6366f1'
                        : isCiteEdge
                            ? '#ea580c'
                            : '#64748b';
            context.strokeStyle = strokeColor;
            context.fillStyle = strokeColor;

            const sx0 = edge.source.x;
            const sy0 = edge.source.y;
            const tx0 = edge.target.x;
            const ty0 = edge.target.y;
            const dx = tx0 - sx0;
            const dy = ty0 - sy0;
            const dist = Math.hypot(dx, dy) || 1;
            const sourceR = nodeRadius(edge.source);
            const targetR = nodeRadius(edge.target) + 5 / Math.sqrt(scale);
            const sx = sx0 + (dx / dist) * sourceR;
            const sy = sy0 + (dy / dist) * sourceR;
            const endX = tx0 - (dx / dist) * targetR;
            const endY = ty0 - (dy / dist) * targetR;
            const cdx = endX - sx;
            const bend = Math.abs(cdx) < 32 ? 28 : 0;
            const cx1 = sx + cdx * 0.5;
            const cy1 = sy - bend;
            const cx2 = sx + cdx * 0.5;
            const cy2 = endY + bend;

            context.beginPath?.();
            context.moveTo?.(sx, sy);
            if (typeof context.bezierCurveTo === 'function') {
                context.bezierCurveTo(cx1, cy1, cx2, cy2, endX, endY);
            }
            else {
                context.lineTo?.(endX, endY);
            }
            context.stroke?.();

            context.setLineDash?.([]);
            const tdx = endX - cx2;
            const tdy = endY - cy2;
            const endAngle = (Math.hypot(tdx, tdy) > 0.5)
                ? Math.atan2(tdy, tdx)
                : Math.atan2(dy, dx);
            const arrowSize = (hoveredID && isIncidentHover ? 7.5 : 6.2) / Math.sqrt(scale);
            context.beginPath?.();
            context.moveTo?.(endX, endY);
            context.lineTo?.(
                endX - Math.cos(endAngle - Math.PI / 6.2) * arrowSize,
                endY - Math.sin(endAngle - Math.PI / 6.2) * arrowSize
            );
            context.lineTo?.(
                endX - Math.cos(endAngle + Math.PI / 6.2) * arrowSize,
                endY - Math.sin(endAngle + Math.PI / 6.2) * arrowSize
            );
            context.closePath?.();
            context.fill?.();

            // Midpoint directional chevron on non-cross edges so flow direction is readable in dense areas
            if (!isCrossEdge && dist > 64) {
                const t = 0.52;
                const mt = 1 - t;
                const midX = mt * mt * mt * sx + 3 * mt * mt * t * cx1 + 3 * mt * t * t * cx2 + t * t * t * endX;
                const midY = mt * mt * mt * sy + 3 * mt * mt * t * cy1 + 3 * mt * t * t * cy2 + t * t * t * endY;
                const dxt = 3 * mt * mt * (cx1 - sx) + 6 * mt * t * (cx2 - cx1) + 3 * t * t * (endX - cx2);
                const dyt = 3 * mt * mt * (cy1 - sy) + 6 * mt * t * (cy2 - cy1) + 3 * t * t * (endY - cy2);
                const midAngle = Math.atan2(dyt, dxt);
                const chevSize = 4.6 / Math.sqrt(scale);
                context.beginPath?.();
                context.moveTo?.(midX + Math.cos(midAngle) * chevSize * 0.55, midY + Math.sin(midAngle) * chevSize * 0.55);
                context.lineTo?.(
                    midX - Math.cos(midAngle - Math.PI / 5.5) * chevSize,
                    midY - Math.sin(midAngle - Math.PI / 5.5) * chevSize
                );
                context.lineTo?.(
                    midX - Math.cos(midAngle + Math.PI / 5.5) * chevSize,
                    midY - Math.sin(midAngle + Math.PI / 5.5) * chevSize
                );
                context.closePath?.();
                context.fill?.();
            }
            context.restore?.();
        }
    }

    drawNodes(context, visibleIDs) {
        const seed = this.seedNode();
        const seedSet = new Set(this.activeSeedIDs());
        const selected = this.selectedNode();
        const labelColor = this.canvasTextColor();
        const surfaceFill = this.canvasSurfaceColor();
        const scale = this.transform.scale || 1;
        const hoveredID = this.hoveredNodeID && visibleIDs.has(this.hoveredNodeID)
            ? this.hoveredNodeID
            : '';
        let neighborIDs = null;
        if (hoveredID) {
            neighborIDs = new Set([hoveredID]);
            for (const edge of this.edges) {
                if (!visibleIDs.has(edge.source.id) || !visibleIDs.has(edge.target.id)) {
                    continue;
                }
                if (edge.source.id === hoveredID) neighborIDs.add(edge.target.id);
                else if (edge.target.id === hoveredID) neighborIDs.add(edge.source.id);
            }
        }

        const drawNodeShape = (cx, cy, r, isBook) => {
            context.beginPath?.();
            if (isBook) {
                const half = r * 0.92;
                const corner = Math.max(2.5, r * 0.34);
                if (typeof context.roundRect === 'function') {
                    context.roundRect(cx - half, cy - half, half * 2, half * 2, corner);
                }
                else {
                    context.rect?.(cx - half, cy - half, half * 2, half * 2);
                }
            }
            else {
                context.arc?.(cx, cy, r, 0, Math.PI * 2);
            }
        };

        const visibleNodes = [];
        for (const node of this.nodes) {
            if (!visibleIDs.has(node.id)) continue;
            visibleNodes.push(node);
            const radius = nodeRadius(node);
            const isSeed = seedSet.has(node.id) || node.role === 'seed' || Boolean(node.isSeed);
            const isSelected = selected?.id === node.id;
            const overlapKind = !isSeed ? (node.overlapKind || (Number(node.seedOverlapCount) >= 2 ? 'shared-reference' : '')) : '';
            const isOverlap = Boolean(overlapKind);
            const isBook = node.itemType === 'book' || node.itemType === 'bookSection' || Boolean(node.isbn);
            const isPinned = Boolean(node.pinned || this.pinnedNodeIDs.has(node.id));
            const isExternal = Boolean(node.external || node.local === false);
            const isIsolated = !isSeed && !node.degree;
            const pathNodeSet = this.activePath?.nodeSet || null;
            const inPath = pathNodeSet?.has(node.id) || false;
            const dimmed = (neighborIDs && !neighborIDs.has(node.id)) || (pathNodeSet && !inPath);
            const campInfo = this.campsMode ? this.clusterByNodeID.get(node.id) : null;

            const overlapColor = overlapKind === 'bridge'
                ? '#ec4899'
                : overlapKind === 'shared-cited-by'
                    ? '#06b6d4'
                    : '#fbbf24';
            const overlapGlow = overlapKind === 'bridge'
                ? 'rgba(236, 72, 153, 0.32)'
                : overlapKind === 'shared-cited-by'
                    ? 'rgba(6, 182, 212, 0.32)'
                    : 'rgba(251, 191, 36, 0.35)';

            context.save?.();
            if (dimmed) context.globalAlpha = 0.24;
            if (isOverlap) {
                if (overlapKind === 'bridge') {
                    // Rotated diamond keystone halo for Bridge nodes
                    const d = radius + 7.5;
                    context.beginPath?.();
                    context.moveTo?.(node.x, node.y - d);
                    context.lineTo?.(node.x + d, node.y);
                    context.lineTo?.(node.x, node.y + d);
                    context.lineTo?.(node.x - d, node.y);
                    context.closePath?.();
                    context.strokeStyle = overlapColor;
                    context.lineWidth = 2.6 / scale;
                    context.stroke?.();
                }
                else {
                    drawNodeShape(node.x, node.y, radius + 6, isBook);
                    context.strokeStyle = overlapColor;
                    context.lineWidth = 2.8 / scale;
                    context.stroke?.();
                    drawNodeShape(node.x, node.y, radius + 9, isBook);
                    context.strokeStyle = overlapGlow;
                    context.lineWidth = 2 / scale;
                    context.stroke?.();
                }
            }
            if (isSeed) {
                drawNodeShape(node.x, node.y, radius + 5, isBook);
                context.strokeStyle = 'rgba(16, 185, 129, 0.38)';
                context.lineWidth = 2.6 / scale;
                context.stroke?.();
            }
            else if (isSelected) {
                drawNodeShape(node.x, node.y, radius + 4, isBook);
                context.strokeStyle = '#2563eb';
                context.lineWidth = 2.4 / scale;
                context.stroke?.();
            }

            drawNodeShape(node.x, node.y, radius, isBook);
            if (isSeed) {
                context.fillStyle = '#10b981';
                context.strokeStyle = '#ffffff';
                context.lineWidth = 2 / scale;
            }
            else if (campInfo?.color) {
                context.fillStyle = isExternal ? surfaceFill : campInfo.color;
                context.strokeStyle = campInfo.color;
                context.lineWidth = 2.6 / scale;
            }
            else if (isOverlap) {
                context.fillStyle = isExternal ? surfaceFill : '#0d9488';
                context.strokeStyle = overlapColor;
                context.lineWidth = 2.5 / scale;
            }
            else if (isIsolated) {
                context.fillStyle = '#6b7280';
                context.strokeStyle = 'rgba(255,255,255,.8)';
                context.lineWidth = 1.2 / scale;
            }
            else if (!isExternal) {
                context.fillStyle = '#0d9488';
                context.strokeStyle = '#ecfeff';
                context.lineWidth = 1.6 / scale;
            }
            else {
                context.fillStyle = surfaceFill;
                context.strokeStyle = node.role === 'reference' ? '#6366f1' : '#ea580c';
                context.lineWidth = 2 / scale;
            }
            context.fill?.();
            context.stroke?.();
            if (isPinned) {
                context.beginPath?.();
                context.arc?.(node.x + radius * 0.72, node.y - radius * 0.72, 3.2 / scale, 0, Math.PI * 2);
                context.fillStyle = '#2563eb';
                context.fill?.();
                context.strokeStyle = '#ffffff';
                context.lineWidth = 1 / scale;
                context.stroke?.();
            }
            if (!isExternal && node.hasMarkdown) {
                context.beginPath?.();
                context.arc?.(node.x + radius * 0.68, node.y + radius * 0.68, 3 / scale, 0, Math.PI * 2);
                context.fillStyle = '#10b981';
                context.fill?.();
                context.strokeStyle = '#ffffff';
                context.lineWidth = 1 / scale;
                context.stroke?.();
            }
            context.restore?.();
        }

        const hovered = hoveredID
            ? visibleNodes.find(node => node.id === hoveredID) || null
            : null;
        const priorityNodes = [];
        if (selected && visibleIDs.has(selected.id)) priorityNodes.push(selected);
        for (const n of visibleNodes) {
            if ((n.isSeed || n === seed) && !priorityNodes.includes(n)) priorityNodes.push(n);
        }
        for (const n of visibleNodes) {
            if (Number(n.seedOverlapCount) >= 2 && !priorityNodes.includes(n)) priorityNodes.push(n);
        }
        if (hovered && !priorityNodes.includes(hovered)) priorityNodes.push(hovered);

        const drawSecondaryLabels = scale >= 0.52;
        const secondaryCandidates = drawSecondaryLabels
            ? visibleNodes
                .filter(node => !priorityNodes.includes(node) && (!neighborIDs || neighborIDs.has(node.id)))
                .sort((left, right) => {
                    const leftLocal = !(left.external || left.local === false);
                    const rightLocal = !(right.external || right.local === false);
                    if (leftLocal !== rightLocal) return leftLocal ? -1 : 1;
                    const citationsDiff = (right.citationCount || 0) - (left.citationCount || 0);
                    if (citationsDiff !== 0) return citationsDiff;
                    const degreeDiff = (right.degree || 0) - (left.degree || 0);
                    if (degreeDiff !== 0) return degreeDiff;
                    return (right.year || 0) - (left.year || 0);
                })
            : [];
        const maxSecondary = neighborIDs
            ? secondaryCandidates.length
            : visibleNodes.length > 20 && scale < 1.35
                ? 18
                : secondaryCandidates.length;

        const placedBoxes = [];
        const labelForNode = node => formatAPACitationLabel(node, {
            focus: Boolean(node.isSeed) || node === seed || node === selected,
        });
        context.save?.();
        context.font = `${11 / scale}px system-ui, sans-serif`;
        const createLabelBox = node => {
            const text = labelForNode(node);
            const radius = nodeRadius(node);
            const centerX = finite(node.x, 0) * scale + this.transform.x;
            const topY = (finite(node.y, 0) + radius) * scale + 5 + this.transform.y;
            const measured = typeof context.measureText === 'function'
                ? context.measureText(text)?.width * scale
                : 0;
            const width = Math.max(64, measured || text.length * 7.2);
            const height = 18;
            const padX = 10;
            const padY = 6;
            return {
                text,
                left: centerX - width / 2 - padX,
                right: centerX + width / 2 + padX,
                top: topY - padY,
                bottom: topY + height + padY,
            };
        };
        const overlapsExisting = box => placedBoxes.some(existing => !(
            box.right < existing.left
            || box.left > existing.right
            || box.bottom < existing.top
            || box.top > existing.bottom
        ));

        const priorityEntries = priorityNodes.map(node => {
            const box = createLabelBox(node);
            placedBoxes.push(box);
            return { node, text: box.text };
        });

        const secondaryEntries = [];
        for (const node of secondaryCandidates) {
            if (secondaryEntries.length >= maxSecondary) break;
            const box = createLabelBox(node);
            if (overlapsExisting(box)) continue;
            placedBoxes.push(box);
            secondaryEntries.push({ node, text: box.text });
        }

        const haloColor = this.canvasHaloColor();
        context.font = `${11 / scale}px system-ui, sans-serif`;
        context.textAlign = 'center';
        context.textBaseline = 'top';
        for (const { node, text } of [...secondaryEntries, ...[...priorityEntries].reverse()]) {
            const x = node.x;
            const y = node.y + nodeRadius(node) + 5 / scale;
            context.lineWidth = 3 / scale;
            context.strokeStyle = haloColor;
            context.lineJoin = 'round';
            context.strokeText?.(text, x, y);
            context.fillStyle = labelColor;
            context.fillText?.(text, x, y);
        }
        context.restore?.();
    }

    renderSubbar() {
        if (!this.subbar || !this.seedsBar || !this.providersBar) return;
        this.seedsBar.replaceChildren();
        this.providersBar.replaceChildren();

        const seedIDs = this.activeSeedIDs();
        const seedNodes = seedIDs.map(id => this.nodeByID.get(id)).filter(Boolean);
        if (this.graphFilters.soloSeedID && !seedIDs.includes(this.graphFilters.soloSeedID)) {
            this.graphFilters.soloSeedID = '';
        }
        if (seedNodes.length < 2) {
            this.graphFilters.overlapKind = '';
            this.graphFilters.soloSeedID = '';
        }
        if (seedNodes.length || typeof this.onAddSeed === 'function') {
            this.seedsBar.appendChild(this.element('span', 'citation-graph-subbar-label', `${this.message('graph.activeSeeds')}:`));
            for (const sNode of seedNodes) {
                const pill = this.element('span', 'citation-graph-seed-pill');
                const labelText = formatAPACitationLabel(sNode, { focus: false }) || sNode.title || sNode.id;
                if (seedNodes.length > 1) {
                    const soloBtn = this.textButton(labelText, 'citation-graph-seed-solo-btn');
                    soloBtn.dataset.seedSoloId = sNode.id;
                    soloBtn.setAttribute('aria-pressed', String(this.graphFilters.soloSeedID === sNode.id));
                    soloBtn.title = `Isolate network for ${sNode.title || labelText}`;
                    pill.appendChild(soloBtn);
                }
                else {
                    pill.appendChild(this.element('span', '', labelText));
                }
                if (seedNodes.length > 1 && typeof this.onRemoveSeed === 'function') {
                    const rm = this.textButton('×', 'citation-graph-seed-remove');
                    rm.dataset.seedRemoveId = sNode.id;
                    rm.title = this.message('graph.removeSeed');
                    rm.setAttribute('aria-label', this.message('graph.removeSeed'));
                    pill.appendChild(rm);
                }
                this.seedsBar.appendChild(pill);
            }
            if (typeof this.onSearchLibraryPapers === 'function' && typeof this.onAddSeed === 'function') {
                const wrap = this.element('div', 'citation-graph-add-seed-wrap');
                const addBtn = this.textButton(this.message('graph.addSeedFromLibrary'), 'citation-graph-add-seed-btn');
                addBtn.dataset.action = 'toggle-add-seed';
                wrap.appendChild(addBtn);
                this._addSeedWrap = wrap;
                this.seedsBar.appendChild(wrap);
            }
        }

        if (seedNodes.length > 1) {
            let sharedRefs = 0;
            let sharedCites = 0;
            let bridges = 0;
            for (const n of this.nodes) {
                if (n.isSeed) continue;
                const kinds = Array.isArray(n.overlapKinds) && n.overlapKinds.length
                    ? n.overlapKinds
                    : (n.overlapKind ? [n.overlapKind] : []);
                if (kinds.includes('bridge')) bridges++;
                if (kinds.includes('shared-reference')) sharedRefs++;
                if (kinds.includes('shared-cited-by')) sharedCites++;
            }
            const overlapDefs = [
                ['shared-reference', `${this.message('graph.sharedRefs')} (${sharedRefs})`, 'is-gold'],
                ['shared-cited-by', `${this.message('graph.sharedCitedBy')} (${sharedCites})`, 'is-cyan'],
                ['bridge', `${this.message('graph.bridges')} (${bridges})`, 'is-rose'],
            ];
            for (const [kind, text, cls] of overlapDefs) {
                const btn = this.textButton(text, `citation-graph-provider-pill citation-graph-overlap-pill ${cls}`);
                btn.dataset.overlapFilter = kind;
                btn.setAttribute('aria-pressed', String(this.graphFilters.overlapKind === kind));
                this.providersBar.appendChild(btn);
            }
        }

        const nonSeedNodes = this.nodes.filter(n => !n.isSeed && !seedIDs.includes(n.id));
        if (nonSeedNodes.length) {
            const inLib = nonSeedNodes.filter(n => !n.external && n.local !== false).length;
            const pct = Math.round((inLib / nonSeedNodes.length) * 100);
            this.providersBar.appendChild(this.element(
                'span',
                'citation-graph-coverage-pill is-library',
                this.message('graph.libraryCoverage', {
                    local: inLib,
                    total: nonSeedNodes.length,
                    pct,
                })
            ));
        }

        const seedSet = new Set(seedIDs);
        const pdfNodes = this.nodes.filter(n => !n.isSeed && !seedSet.has(n.id) && n.sources?.includes('pdf'));
        if (pdfNodes.length) {
            const withDOI = pdfNodes.filter(n => n.doi).length;
            const withISBN = pdfNodes.filter(n => n.isbn).length;
            const resolved = pdfNodes.filter(n => n.doi || n.isbn || n.arxivID || n.openAlexID).length;
            const unresolved = pdfNodes.length - resolved;
            const pct = Math.round((resolved / pdfNodes.length) * 100);
            const tierCls = pct >= 85 ? 'is-ok' : (pct >= 60 ? 'is-mid' : 'is-warn');
            this.providersBar.appendChild(this.element(
                'span',
                `citation-graph-coverage-pill ${tierCls}`,
                this.message('graph.pdfCoverageFull', {
                    resolved,
                    total: pdfNodes.length,
                    pct,
                    dois: withDOI,
                    isbns: withISBN,
                })
            ));
            if (unresolved > 0) {
                const unresBtn = this.textButton(
                    `${this.message('graph.unresolvedOnly')} (${unresolved})`,
                    'citation-graph-provider-pill'
                );
                unresBtn.dataset.action = 'toggle-unresolved';
                unresBtn.setAttribute('aria-pressed', String(this.unresolvedOnly));
                this.providersBar.appendChild(unresBtn);
            }
        }

        if (this.snapshot?.cachedWorkspaceAt) {
            const timeStr = new Date(this.snapshot.cachedWorkspaceAt).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
            });
            this.providersBar.appendChild(this.element(
                'span',
                'citation-graph-coverage-pill is-cached',
                this.message('graph.workspaceCachedBadge', { time: timeStr })
            ));
        }

        const stats = this.snapshot?.providerStats || {};
        const defs = [
            ['all', 'graph.providerAll'],
            ['pdf', 'graph.providerPdf'],
            ['openalex', 'graph.providerOpenAlex'],
            ['crossref', 'graph.providerCrossref'],
            ['semantic-scholar', 'graph.providerS2'],
            ['scopus', 'graph.providerScopus'],
        ];
        const hasStats = Object.keys(stats).length > 0 || seedNodes.length > 1;
        if (hasStats) {
            for (const [pid, labelKey] of defs) {
                if (pid !== 'all' && !stats[pid] && !this.nodes.some(n => n.sources?.includes(pid))) {
                    continue;
                }
                const st = stats[pid];
                const stateCls = st?.status === 'ok'
                    ? 'is-ok'
                    : (st?.status === 'rate-limited' || st?.status === 'auth-required' || st?.status === 'error' || st?.status === 'timeout')
                        ? 'is-warn'
                        : '';
                const countSuffix = pid !== 'all' && Number.isSafeInteger(st?.count) && st.count > 0
                    ? ` (${st.count})`
                    : '';
                const btn = this.textButton('', `citation-graph-provider-pill ${stateCls}`.trim());
                btn.dataset.providerId = pid;
                btn.setAttribute('aria-pressed', String(this.activeProviderFilter === pid));
                if (pid !== 'all') {
                    btn.appendChild(this.element('span', 'citation-graph-provider-dot'));
                }
                btn.appendChild(this.element('span', '', `${this.message(labelKey)}${countSuffix}`));
                this.providersBar.appendChild(btn);
            }
        }

        this.subbar.hidden = !this.seedsBar.childNodes.length && !this.providersBar.childNodes.length;
    }

    buildLegend() {
        const box = this.element('div', 'citation-graph-legend');
        const toggle = this.textButton(this.message('graph.legendTitle'), 'citation-graph-legend-toggle');
        toggle.type = 'button';
        toggle.setAttribute('aria-expanded', 'true');
        const body = this.element('div', 'citation-graph-legend-body');
        const addEdgeKey = (cls, labelKey) => {
            const item = this.element('span', 'citation-graph-legend-item');
            item.append(
                this.element('span', `citation-graph-legend-line ${cls}`),
                this.element('span', '', this.message(labelKey))
            );
            body.appendChild(item);
        };
        const addNodeKey = (cls, labelKey) => {
            const item = this.element('span', 'citation-graph-legend-item');
            item.append(
                this.element('span', `citation-graph-legend-dot ${cls}`),
                this.element('span', '', this.message(labelKey))
            );
            body.appendChild(item);
        };
        addEdgeKey('is-ref', 'graph.legendRefEdge');
        addEdgeKey('is-cite', 'graph.legendCiteEdge');
        addEdgeKey('is-cross', 'graph.legendCrossEdge');
        addNodeKey('is-seed', 'graph.legendSeed');
        addNodeKey('is-local', 'graph.legendLocal');
        addNodeKey('is-shared-ref', 'graph.legendSharedRef');
        addNodeKey('is-shared-cite', 'graph.legendSharedCite');
        addNodeKey('is-bridge', 'graph.legendBridge');
        addNodeKey('is-book', 'graph.legendBook');
        toggle.addEventListener('click', () => {
            this.legendCollapsed = !this.legendCollapsed;
            body.hidden = this.legendCollapsed;
            toggle.setAttribute('aria-expanded', String(!this.legendCollapsed));
        });
        box.append(toggle, body);
        return box;
    }

    toggleAddSeedPopover() {
        if (!this._addSeedWrap) return;
        if (this._addSeedPopover) {
            this.closeAddSeedPopover();
            return;
        }
        const pop = this.element('div', 'citation-graph-add-seed-popover');
        const input = this.element('input', 'citation-graph-search citation-graph-add-seed-input');
        input.type = 'search';
        input.placeholder = this.message('graph.searchLibraryPlaceholder');
        const list = this.element('div', 'citation-graph-add-seed-list');
        pop.append(input, list);
        this._addSeedWrap.appendChild(pop);
        this._addSeedPopover = pop;
        const renderChoices = async q => {
            try {
                const active = new Set(this.activeSeedIDs());
                const papers = (await this.onSearchLibraryPapers?.(q)) || [];
                const filtered = papers.filter(p => !active.has(String(p.id || '')));
                this._addSeedCandidates = filtered;
                list.replaceChildren();
                if (!filtered.length) {
                    list.appendChild(this.element('div', 'citation-graph-search-empty', this.message('graph.noSearchResults')));
                    return;
                }
                for (const p of filtered) {
                    const btn = this.textButton(
                        formatAPAListLabel(p) || p.title || this.message('graph.untitled'),
                        'citation-graph-search-result'
                    );
                    btn.dataset.pickSeedId = String(p.id || p.itemID);
                    list.appendChild(btn);
                }
            }
            catch {}
        };
        input.addEventListener('input', () => { void renderChoices(input.value); });
        void renderChoices('');
        input.focus?.();
    }

    closeAddSeedPopover() {
        this._addSeedPopover?.remove?.();
        this._addSeedPopover = null;
    }

    renderStatus() {
        const { status = 'complete', progress = {} } = this.snapshot || {};
        this.refreshButton.disabled = status === 'refreshing';
        const warnings = Array.isArray(this.snapshot?.warnings)
            ? this.snapshot.warnings
            : [];
        const messages = [];
        const pendingRateLimit = warnings.find(warning => (
            warning?.code === 'rate-limited' && warning.pending
        ));
        if (this.navigationError) {
            messages.push(this.navigationError);
        }
        else if (this.statusMessage) {
            messages.push(this.statusMessage);
        }
        else if (status === 'loading') {
            messages.push(this.message('graph.loadingCache'));
        }
        else if (status === 'refreshing' && pendingRateLimit) {
            messages.push(this.message('graph.rateLimitedRetry', {
                seconds: Math.max(
                    1,
                    Math.ceil((pendingRateLimit.retryAfterMs || 0) / 1_000)
                ),
            }));
        }
        else if (status === 'refreshing') {
            const key = warnings.some(warning => warning?.code === 'stale-cache')
                ? 'graph.refreshingCached'
                : 'graph.refreshing';
            messages.push(this.message(key, {
                completed: progress.completed || 0,
                total: progress.total || 0,
            }));
        }
        else if (status === 'partial') {
            messages.push(this.message('graph.partialCached'));
        }
        else if (status === 'error') {
            messages.push(this.snapshot?.error || this.message('graph.loadFailed'));
        }
        else if (status === 'cancelled') {
            messages.push(this.message('graph.cancelled'));
        }
        else if (this.nodes.length && this.nodes.every(node => (
            !node.doi && !node.arxivID
        ))) {
            messages.push(this.message('graph.noIdentifiers'));
        }
        else if (this.nodes.length && !this.edges.length) {
            messages.push(this.message('graph.noEdges'));
        }
        else if (status === 'complete' && (this.snapshot?.servedFromDB || this.snapshot?.cachedWorkspaceAt) && this.nodes.length) {
            messages.push(this.message('graph.dbServed', { count: this.nodes.length }));
        }
        this.appendWarningStatus(messages, warnings);
        this.status.textContent = messages.join(' · ');
        this.emptyState.hidden = status === 'loading' || this.nodes.length > 0;
        this.emptyState.textContent = this.message('graph.empty');
    }

    appendWarningStatus(messages, warnings) {
        const unresolved = warningCount(warnings, 'unresolved-papers');
        const truncated = warningCount(warnings, 'references-truncated');
        const missing = warningCount(warnings, 'missing-identifiers');
        const ambiguous = warningCount(warnings, 'ambiguous-identifier');
        if (unresolved) {
            messages.push(this.message('graph.unresolvedWarning', {
                count: unresolved,
            }));
        }
        if (truncated) {
            messages.push(this.message('graph.truncatedWarning', {
                count: truncated,
            }));
        }
        if (missing && !messages.includes(this.message('graph.noIdentifiers'))) {
            messages.push(this.message('graph.missingIdentifiersWarning', {
                count: missing,
            }));
        }
        if (ambiguous) {
            messages.push(this.message('graph.ambiguousWarning', {
                count: ambiguous,
            }));
        }
    }

    renderSearchResults() {
        if (!this.searchResults) return;
        this.searchResults.replaceChildren();
        const query = String(this.search.value || '').trim().toLocaleLowerCase();
        if (!query) {
            this.searchResults.hidden = true;
            return;
        }
        const matches = this.visibleNodes().filter(node => (
            String(node.title || '').toLocaleLowerCase().includes(query)
            || String(node.doi || '').toLocaleLowerCase().includes(query)
            || String(node.arxivID || '').toLocaleLowerCase().includes(query)
        )).slice(0, SEARCH_LIMIT);
        for (const node of matches) {
            const button = this.textButton(
                node.title || this.message('graph.untitled'),
                'citation-graph-search-result'
            );
            button.setAttribute('role', 'option');
            button.dataset.nodeId = node.id;
            if (node.itemID !== null && node.itemID !== undefined) {
                button.dataset.itemId = String(node.itemID);
            }
            this.searchResults.appendChild(button);
        }
        if (!matches.length) {
            this.searchResults.appendChild(this.element(
                'div',
                'citation-graph-search-empty',
                this.message('graph.noSearchResults')
            ));
        }
        this.searchResults.hidden = false;
    }

    renderDetails() {
        if (!this.details) return;
        this.details.replaceChildren();
        const node = this.selectedNode();
        if (!node) {
            this.details.appendChild(this.element(
                'p',
                'citation-graph-details-empty',
                this.message('graph.selectPaper')
            ));
            return;
        }
        const heading = this.element(
            'h2',
            'citation-graph-paper-title',
            node.title || this.message('graph.untitled')
        );
        const metadata = this.element('dl', 'citation-graph-metadata');
        this.appendMetadata(metadata, this.message('graph.year'), node.year);
        this.appendMetadata(metadata, 'DOI', node.doi);
        this.appendMetadata(metadata, 'ISBN', node.isbn);
        this.appendMetadata(metadata, 'arXiv', node.arxivID);
        this.appendMetadata(
            metadata,
            this.message('graph.authors'),
            Array.isArray(node.authors) && node.authors.length
                ? node.authors.slice(0, 5).join(', ')
                : ''
        );
        this.appendMetadata(metadata, this.message('graph.venue'), node.venue);
        this.appendMetadata(
            metadata,
            this.message('graph.externalCitationsCount'),
            node.citationCount
        );
        this.appendMetadata(
            metadata,
            this.message('graph.referencesCount'),
            node.outDegree
        );
        this.appendMetadata(
            metadata,
            this.message('graph.citedByCount'),
            node.inDegree
        );
        const isExternal = Boolean(node.external || node.local === false);
        const isBook = node.itemType === 'book' || node.itemType === 'bookSection' || Boolean(node.isbn);
        const badgesRow = this.element('div', 'citation-graph-badges-row');
        const scopeBadge = this.element(
            'span',
            `citation-graph-scope-badge ${isExternal ? 'is-external' : 'is-local'}`,
            this.message(isExternal ? 'graph.externalBadge' : 'graph.inLibraryBadge')
        );
        badgesRow.appendChild(scopeBadge);
        if (isBook) {
            badgesRow.appendChild(this.element(
                'span',
                'citation-graph-book-badge',
                this.message('graph.bookBadge')
            ));
        }
        if (Number(node.inTextCount) > 0) {
            badgesRow.appendChild(this.element(
                'span',
                'citation-graph-intext-badge',
                this.message('graph.citedInText', { count: node.inTextCount })
            ));
        }
        const campInfo = this.campsMode ? this.clusterByNodeID.get(node.id) : null;
        if (campInfo?.label) {
            badgesRow.appendChild(this.element(
                'span',
                'citation-graph-camp-badge',
                this.message('graph.campBadge', { label: campInfo.label, size: campInfo.size })
            ));
        }
        if (Number(node.seedOverlapCount) >= 2) {
            const kinds = Array.isArray(node.overlapKinds) && node.overlapKinds.length
                ? node.overlapKinds
                : [node.overlapKind || 'shared-reference'];
            for (const overlapKind of kinds) {
                const badgeKey = overlapKind === 'bridge'
                    ? 'graph.bridgeBadge'
                    : overlapKind === 'shared-cited-by'
                        ? 'graph.sharedCitedByBadge'
                        : 'graph.sharedRefBadge';
                const badgeCount = overlapKind === 'shared-reference' && Array.isArray(node.refBySeedIDs) && node.refBySeedIDs.length
                    ? node.refBySeedIDs.length
                    : overlapKind === 'shared-cited-by' && Array.isArray(node.citesSeedIDs) && node.citesSeedIDs.length
                        ? node.citesSeedIDs.length
                        : node.seedOverlapCount;
                badgesRow.appendChild(this.element(
                    'span',
                    `citation-graph-overlap-badge is-${overlapKind}`,
                    this.message(badgeKey, { count: badgeCount })
                ));
            }
        }
        let connectedSeedsNote = null;
        if (Array.isArray(node.connectedSeedIDs) && node.connectedSeedIDs.length && this.activeSeedIDs().length > 1) {
            const seedLabels = node.connectedSeedIDs
                .map(id => this.nodeByID.get(id))
                .filter(Boolean)
                .map(n => formatAPACitationLabel(n, { focus: false }) || n.title);
            if (seedLabels.length) {
                connectedSeedsNote = this.element(
                    'div',
                    'citation-graph-connected-seeds',
                    `${this.message('graph.connectedSeeds')}: ${seedLabels.join(', ')}`
                );
            }
        }
        let sourceBadges = null;
        if (Array.isArray(node.sources) && node.sources.length) {
            sourceBadges = this.element('div', 'citation-graph-source-badges');
            for (const src of node.sources) {
                sourceBadges.appendChild(this.element(
                    'span',
                    'citation-graph-source-badge',
                    src
                ));
            }
        }
        const actionRow = this.element('div', 'citation-graph-action-row');
        let actionButton;
        if (isExternal) {
            const alreadyImported = this.importedNodeIDs.has(node.id);
            actionButton = this.textButton(
                this.message(alreadyImported ? 'graph.importedPaper' : 'graph.importPaper'),
                'citation-graph-import-paper'
            );
            actionButton.dataset.action = 'import-paper';
            actionButton.disabled = alreadyImported || typeof this.onImportPaper !== 'function';
        }
        else {
            actionButton = this.textButton(
                this.message('graph.openWithMktero'),
                'citation-graph-open-paper'
            );
            actionButton.dataset.action = 'open-paper';
            actionButton.appendChild(createLucideIcon(
                this.document,
                LUCIDE_ICONS.externalLink,
                { size: 15 }
            ));
        }
        actionRow.appendChild(actionButton);
        if (!isExternal && node.hasPDF && (typeof this.onLoadSideReader === 'function' || typeof this.onOpenPDF === 'function')) {
            const pdfBtn = this.textButton(
                this.message('sideReader.openPDF'),
                'citation-graph-tool-button citation-graph-open-pdf'
            );
            pdfBtn.dataset.action = 'open-pdf';
            actionRow.appendChild(pdfBtn);
        }
        if (typeof this.onLoadSideReader === 'function' || (!isExternal && typeof this.onOpenBeside === 'function')) {
            const besideBtn = this.textButton(
                this.message('graph.openBeside'),
                'citation-graph-seed-button'
            );
            besideBtn.dataset.action = 'open-beside';
            actionRow.appendChild(besideBtn);
        }
        if (typeof this.onOpenInObsidian === 'function') {
            const obsBtn = this.textButton(
                this.message('graph.openInObsidian'),
                'citation-graph-tool-button citation-graph-obsidian-button'
            );
            obsBtn.dataset.action = 'open-obsidian';
            obsBtn.hidden = true;
            actionRow.appendChild(obsBtn);
            if (typeof this.resolveObsidianPathForNode === 'function') {
                void Promise.resolve(this.resolveObsidianPathForNode(node)).then(found => {
                    if (!this.destroyed && obsBtn.isConnected && found?.notePath) {
                        obsBtn.hidden = false;
                    }
                }).catch(() => {});
            }
        }
        const lacksPDF = isExternal || !node.hasPDF;
        if (lacksPDF && typeof this.onFindFullText === 'function') {
            const isFinding = this.fullTextPendingIDs.has(node.id);
            const ftBtn = this.textButton(
                this.message(isFinding ? 'graph.findingFullText' : 'graph.findFullText'),
                'citation-graph-fetcher-button'
            );
            ftBtn.dataset.action = 'find-fulltext';
            ftBtn.disabled = isFinding;
            actionRow.appendChild(ftBtn);
        }
        if (this.aiAgentDrawer) {
            const agentBtn = this.textButton(
                'Ask Agent',
                'citation-graph-tool-button'
            );
            agentBtn.dataset.action = 'ask-agent-node';
            actionRow.appendChild(agentBtn);
        }
        if (lacksPDF && typeof this.onSendToDinhBatch === 'function') {
            const batchBtn = this.textButton(
                'Send to dinh-batch',
                'citation-graph-fetcher-button'
            );
            batchBtn.dataset.action = 'send-dinh-batch';
            actionRow.appendChild(batchBtn);
        }
        const canFetchBook = lacksPDF && typeof this.onFetchBook === 'function';
        if (canFetchBook && this.bookFetchers?.zlibrary) {
            const zlibBtn = this.textButton(
                this.message(isExternal ? 'graph.importAndZLibrary' : 'graph.findViaZLibrary'),
                'citation-graph-fetcher-button'
            );
            zlibBtn.dataset.action = 'fetch-book';
            zlibBtn.dataset.fetcher = 'zlibrary';
            actionRow.appendChild(zlibBtn);
        }
        if (canFetchBook && this.bookFetchers?.lgfetcher) {
            const lgBtn = this.textButton(
                this.message(isExternal ? 'graph.importAndLGFetcher' : 'graph.findViaLGFetcher'),
                'citation-graph-fetcher-button'
            );
            lgBtn.dataset.action = 'fetch-book';
            lgBtn.dataset.fetcher = 'lgfetcher';
            actionRow.appendChild(lgBtn);
        }
        const activeCustomRule = this.preferredCustomRuleID
            ? (this.customActionsRules || []).find(r => r.id === this.preferredCustomRuleID)
            : null;
        if (activeCustomRule && typeof this.onRunCustomAction === 'function') {
            const customBtn = this.textButton(
                this.message('graph.runCustomAction', { name: activeCustomRule.name }),
                'citation-graph-fetcher-button'
            );
            customBtn.dataset.action = 'run-custom-action';
            customBtn.dataset.ruleId = activeCustomRule.id;
            actionRow.appendChild(customBtn);
        }

        const activeSeeds = Array.isArray(this.snapshot?.seedNodeIDs) ? this.snapshot.seedNodeIDs : [];
        const isCurrentSeed = Boolean(node.isSeed || activeSeeds.includes(node.id) || this.seedNode()?.id === node.id);
        if (typeof this.onAddSeed === 'function' || typeof this.onRemoveSeed === 'function') {
            if (isCurrentSeed && activeSeeds.length > 1 && typeof this.onRemoveSeed === 'function') {
                const seedBtn = this.textButton(this.message('graph.removeSeed'), 'citation-graph-seed-button is-active');
                seedBtn.dataset.action = 'remove-seed';
                actionRow.appendChild(seedBtn);
            }
            else if (!isCurrentSeed && typeof this.onAddSeed === 'function') {
                const seedBtn = this.textButton(this.message('graph.addSeed'), 'citation-graph-seed-button');
                seedBtn.dataset.action = 'add-seed';
                actionRow.appendChild(seedBtn);
            }
        }
        if (typeof this.onExpandNode === 'function') {
            const isExpanding = this.expandingNodeIDs.has(node.id);
            const expBtn = this.textButton(
                this.message(isExpanding ? 'graph.expandingNode' : 'graph.expandNode'),
                'citation-graph-expand-button'
            );
            expBtn.dataset.action = 'expand-node';
            expBtn.disabled = isExpanding;
            actionRow.appendChild(expBtn);
        }
        if (!isCurrentSeed && this.activeSeedIDs().length > 0) {
            const pathBtn = this.textButton(
                this.message('graph.findPath'),
                'citation-graph-seed-button'
            );
            pathBtn.dataset.action = 'find-path';
            actionRow.appendChild(pathBtn);
        }
        const apaString = formatFullAPACitation(node);
        const apaSection = this.element('section', 'citation-graph-apa-section');
        const apaHeader = this.element('div', 'citation-graph-apa-header');
        apaHeader.appendChild(this.element('h3', '', this.message('graph.apaCitation')));
        const copyApaButton = this.textButton(
            this.message('graph.copyApa'),
            'citation-graph-copy-apa'
        );
        copyApaButton.dataset.action = 'copy-apa';
        copyApaButton.dataset.apa = apaString;
        apaHeader.appendChild(copyApaButton);
        const apaTextEl = this.element('p', 'citation-graph-apa-text', apaString);
        apaSection.append(apaHeader, apaTextEl);

        const abstractSection = this.element('section', 'citation-graph-abstract-section');
        abstractSection.appendChild(this.element('h3', '', this.message('graph.abstract')));
        const abstractText = String(node.abstract || '').trim();
        abstractSection.appendChild(this.element(
            'p',
            `citation-graph-abstract${abstractText ? '' : ' is-empty'}`,
            abstractText || this.message('graph.abstractEmpty')
        ));
        const references = this.relationshipSection(
            this.message('graph.references'),
            'references',
            this.edges
                .filter(edge => edge.source.id === node.id)
                .map(edge => edge.target)
        );
        const citedBy = this.relationshipSection(
            this.message('graph.citedBy'),
            'cited-by',
            this.edges
                .filter(edge => edge.target.id === node.id)
                .map(edge => edge.source)
        );
        const contextSection = this.buildCitationContextSection(node);
        this.details.append(
            badgesRow,
            heading,
            ...(connectedSeedsNote ? [connectedSeedsNote] : []),
            metadata,
            ...(sourceBadges ? [sourceBadges] : []),
            actionRow,
            apaSection,
            ...(contextSection ? [contextSection] : []),
            abstractSection,
            references,
            citedBy
        );
    }

    copyAPACitation(text, button) {
        if (!text) return;
        const markCopied = () => {
            if (!button) return;
            const original = button.textContent;
            button.textContent = this.message('graph.copiedApa');
            this.ownerWindow?.setTimeout?.(() => {
                if (!this.destroyed && button.isConnected) {
                    button.textContent = original;
                }
            }, 1_800);
        };
        const clipboard = this.ownerWindow?.navigator?.clipboard;
        if (clipboard?.writeText) {
            Promise.resolve(clipboard.writeText(text)).then(markCopied).catch(() => {});
            return;
        }
        markCopied();
    }

    relationshipSection(title, relation, nodes) {
        const section = this.element('section', 'citation-graph-relations');
        section.dataset.relation = relation;
        section.appendChild(this.element('h3', '', `${title} (${nodes.length})`));
        const list = this.element('ul', 'citation-graph-relation-list');
        for (const node of nodes) {
            const item = this.element('li');
            const button = this.textButton(
                formatAPAListLabel(node) || node.title || this.message('graph.untitled'),
                'citation-graph-relation-button'
            );
            button.dataset.nodeId = node.id;
            if (node.itemID !== null && node.itemID !== undefined) {
                button.dataset.itemId = String(node.itemID);
            }
            item.appendChild(button);
            list.appendChild(item);
        }
        if (!nodes.length) {
            list.appendChild(this.element(
                'li',
                'citation-graph-relation-empty',
                this.message('graph.noRelations')
            ));
        }
        section.appendChild(list);
        return section;
    }

    appendMetadata(list, label, value) {
        if (value === null || value === undefined || value === '') return;
        list.append(
            this.element('dt', '', label),
            this.element('dd', '', String(value))
        );
    }

    setFilter(filter) {
        this.filter = filter === 'connected' ? 'connected' : 'all';
        this.updateFilterControls();
        this.renderSearchResults();
        this.scheduleDraw();
    }

    syncLegacyDirection() {
        const refs = this.graphFilters.showReferences !== false;
        const cited = this.graphFilters.showCitedBy !== false;
        if (refs && cited) this.graphFilters.direction = 'both';
        else if (refs && !cited) this.graphFilters.direction = 'references';
        else if (!refs && cited) this.graphFilters.direction = 'cited-by';
        else this.graphFilters.direction = 'both';
    }

    computeToolbarCounts() {
        const seedIDs = this.activeSeedIDs();
        const seedSet = new Set(seedIDs);
        const refNodeIDs = new Set();
        const citedNodeIDs = new Set();
        for (const edge of this.edges) {
            if (edge?.crossEdge) continue;
            const sID = edge?.source?.id;
            const tID = edge?.target?.id;
            if (!sID || !tID) continue;
            if (seedSet.has(sID) && !seedSet.has(tID)) refNodeIDs.add(tID);
            if (seedSet.has(tID) && !seedSet.has(sID)) citedNodeIDs.add(sID);
        }
        let local = 0;
        let external = 0;
        for (const node of this.nodes) {
            if (!node || node.isSeed || seedSet.has(node.id)) continue;
            if (node.external || node.local === false) external++;
            else local++;
            if (node.role === 'reference' || node.relation === 'reference') refNodeIDs.add(node.id);
            else if (node.role === 'citation' || node.relation === 'cited-by') citedNodeIDs.add(node.id);
        }
        return {
            refs: refNodeIDs.size,
            citedBy: citedNodeIDs.size,
            local,
            external,
            total: local + external,
        };
    }

    updateFilterControls() {
        const seedTotal = this.activeSeedIDs().length;
        const counts = this.computeToolbarCounts();
        this.allFilter.setAttribute('aria-pressed', String(this.filter === 'all'));
        this.connectedFilter.setAttribute(
            'aria-pressed',
            String(this.filter === 'connected')
        );
        if (this.sharedOnlyFilter) {
            if (seedTotal < 2 && this.sharedOnly) {
                this.sharedOnly = false;
                this.graphFilters.sharedOnly = false;
            }
            const overlapTotal = seedTotal >= 2
                ? this.nodes.filter(n => !n.isSeed && Number(n.seedOverlapCount) >= 2).length
                : 0;
            this.sharedOnlyFilter.textContent = seedTotal >= 2
                ? `${this.message('graph.sharedOnly')} (${overlapTotal})`
                : this.message('graph.sharedOnly');
            this.sharedOnlyFilter.disabled = seedTotal < 2;
            this.sharedOnlyFilter.setAttribute('aria-pressed', String(Boolean(this.sharedOnly && seedTotal >= 2)));
        }
        if (this.refsToggleBtn) {
            this.refsToggleBtn.textContent = `${this.message('graph.toggleRefs')} (${counts.refs})`;
            this.refsToggleBtn.setAttribute('aria-pressed', String(this.graphFilters.showReferences !== false));
        }
        if (this.citedByToggleBtn) {
            this.citedByToggleBtn.textContent = `${this.message('graph.toggleCitedBy')} (${counts.citedBy})`;
            this.citedByToggleBtn.setAttribute('aria-pressed', String(this.graphFilters.showCitedBy !== false));
        }
        if (this.crossEdgesToggleBtn) {
            this.crossEdgesToggleBtn.setAttribute('aria-pressed', String(this.graphFilters.showCrossEdges !== false));
        }
        const activeLocality = this.graphFilters.locality || 'all';
        for (const btn of this.localityButtons || []) {
            const loc = btn.dataset.locality || 'all';
            if (loc === 'all') {
                btn.textContent = `${this.message('graph.localityAll')} (${counts.total})`;
            }
            else if (loc === 'local') {
                btn.textContent = `${this.message('graph.localityLocal')} (${counts.local})`;
            }
            else if (loc === 'external') {
                btn.textContent = `${this.message('graph.localityExternal')} (${counts.external})`;
            }
            btn.setAttribute('aria-pressed', String(activeLocality === loc));
        }
        const activeLayout = this.layoutMode || 'gravity';
        for (const btn of this.layoutButtons || []) {
            btn.setAttribute('aria-pressed', String(btn.dataset.layout === activeLayout));
        }
        const activeHop = String(this.graphFilters.hopDepth || 1);
        for (const btn of this.hopButtons || []) {
            btn.setAttribute('aria-pressed', String(btn.dataset.hop === activeHop));
        }
        this.setControlValue(this.yearFromFilter, this.graphFilters.yearFrom);
        this.setControlValue(this.yearToFilter, this.graphFilters.yearTo);
        if (this.yearClearBtn) {
            this.yearClearBtn.hidden = !this.graphFilters.yearFrom && !this.graphFilters.yearTo;
        }
        this.visibleCount.textContent = String(this.visibleNodes().length);
    }

    setControlValue(control, value) {
        if (!control) return;
        const normalized = String(value ?? '');
        if ('value' in control) control.value = normalized;
        control.setAttribute('value', normalized);
        for (const option of control.querySelectorAll?.('option') || []) {
            if (option.getAttribute('value') === normalized) {
                option.setAttribute('selected', 'selected');
            } else {
                option.removeAttribute('selected');
            }
        }
    }

    visibleNodes() {
        const provider = this.activeProviderFilter || 'all';
        const seedIDs = this.activeSeedIDs();
        const seedSet = new Set(seedIDs);
        const candidates = this.nodes.filter(node => {
            if (this.filter === 'connected' && !(node.degree > 0)) return false;
            if (this.unresolvedOnly && !seedSet.has(node.id)) {
                const isUnresolved = node.sources?.includes('pdf') && !node.doi && !node.isbn && !node.arxivID && !node.openAlexID;
                if (!isUnresolved) return false;
            }
            if (provider !== 'all') {
                const isSeed = Boolean(node.isSeed) || seedSet.has(node.id);
                if (!isSeed && (!Array.isArray(node.sources) || !node.sources.includes(provider))) {
                    return false;
                }
            }
            return true;
        });
        const filtered = filterCitationGraph({
            nodes: candidates,
            edges: this.edges,
            focusNodeID: seedIDs[0] || this.selectedNode()?.id || '',
            focusNodeIDs: seedIDs,
            filters: { ...this.graphFilters, sharedOnly: Boolean(this.sharedOnly) },
        }).nodes;
        const strictDirectionOrSlice = this.graphFilters.showReferences === false
            || this.graphFilters.showCitedBy === false
            || Boolean(this.graphFilters.soloSeedID)
            || Boolean(this.graphFilters.overlapKind);
        if (this.filter !== 'all' || (this.sharedOnly && seedIDs.length > 1) || this.unresolvedOnly || strictDirectionOrSlice) {
            return filtered;
        }
        const visibleIDs = new Set(filtered.map(node => node.id));
        const isolated = filterCitationGraph({
            nodes: candidates.filter(node => node.degree === 0),
            edges: [],
            filters: { ...this.graphFilters, hopDepth: null, sharedOnly: false },
        }).nodes;
        return filtered.concat(isolated.filter(node => !visibleIDs.has(node.id)));
    }

    filtersChanged() {
        this.updateFilterControls();
        this.renderSearchResults();
        this.scheduleDraw();
    }

    selectedNode() {
        if (this.selectedNodeID && this.nodeByID.has(this.selectedNodeID)) {
            return this.nodeByID.get(this.selectedNodeID);
        }
        return this.nodes.find(node => sameItemID(
            node.itemID,
            this.selectedItemID
        )) || null;
    }

    async importPaper(node, button, extraOptions = {}) {
        if (!node || typeof this.onImportPaper !== 'function') return null;
        const focus = this.nodes.find(candidate => !candidate.external && sameItemID(
            candidate.itemID,
            this.snapshot?.selectedItemID
        )) || this.seedNode();
        const relation = node.relation === 'cited-by' ? 'cited-by' : 'reference';
        if (button) {
            button.disabled = true;
            button.textContent = this.message('graph.importingPaper');
        }
        this.navigationError = '';
        this.statusMessage = '';
        try {
            const res = await this.onImportPaper(node, { focusNode: focus, relationKind: relation, ...extraOptions });
            if (res?.status === 'failed') {
                throw new Error(res.errorCode || 'REFERENCE_IMPORT_FAILED');
            }
            this.importedNodeIDs.add(node.id);
            const itemID = res?.itemID ?? res?.importedItemID ?? res?.match?.itemID ?? null;
            if (itemID) {
                node.external = false;
                node.local = true;
                node.itemID = itemID;
                node.hasPDF = Boolean(res?.hasPDF || res?.match?.hasPDF || res?.state === 'imported' || res?.state === 'present');
            }
            this.statusMessage = res?.alreadyExisted
                ? this.message('graph.alreadyInLibraryLinked')
                : this.message('graph.importedLinked');
            this.renderStatus();
            this.renderDetails();
            this.scheduleDraw();
            return res;
        }
        catch (error) {
            this.navigationError = this.message('graph.importFailed');
            if (button) {
                button.textContent = this.message('graph.importPaper');
                button.disabled = false;
            }
            try {
                this.onError?.(error);
            }
            catch {}
            this.renderStatus();
            return null;
        }
    }

    async handleFetchBook(provider, node, button) {
        if (!node || typeof this.onFetchBook !== 'function') return;
        const original = button?.textContent || '';
        if (button) button.disabled = true;
        try {
            let targetNode = node;
            if ((node.external || node.local === false) && !node.itemID && typeof this.onImportPaper === 'function') {
                const imported = await this.importPaper(node, null);
                if (!imported?.itemID) return;
            }
            await this.onFetchBook(provider, targetNode);
        }
        catch (error) {
            this.navigationError = error?.message || this.message('graph.importFailed');
            this.onError?.(error);
            this.renderStatus();
        }
        finally {
            if (button && button.isConnected) {
                button.disabled = false;
                if (original) button.textContent = original;
            }
        }
    }

    async handleFindFullText(node, button) {
        if (!node || typeof this.onFindFullText !== 'function') return;
        this.fullTextPendingIDs.add(node.id);
        this.navigationError = '';
        this.statusMessage = this.message('graph.findingFullText');
        this.renderDetails();
        this.renderStatus();
        try {
            let targetNode = node;
            if ((node.external || node.local === false) && !node.itemID && typeof this.onImportPaper === 'function') {
                const imported = await this.importPaper(node, null, { skipAutoFindFullText: true });
                if (!imported?.itemID) return;
            }
            const res = await this.onFindFullText(targetNode);
            if (res?.hasPDF) {
                targetNode.hasPDF = true;
            }
            this.statusMessage = this.message('graph.findFullTextTriggered');
        }
        catch (error) {
            this.navigationError = error?.message || this.message('graph.importFailed');
            this.onError?.(error);
        }
        finally {
            this.fullTextPendingIDs.delete(node.id);
            this.renderDetails();
            this.renderStatus();
        }
    }

    async handleRunCustomAction(node, ruleID, button) {
        if (!node || typeof this.onRunCustomAction !== 'function') return;
        const original = button?.textContent || '';
        if (button) button.disabled = true;
        try {
            let targetNode = node;
            if ((node.external || node.local === false) && !node.itemID && typeof this.onImportPaper === 'function') {
                const imported = await this.importPaper(node, null, { skipAutoFindFullText: true });
                if (!imported?.itemID) return;
            }
            const res = await this.onRunCustomAction(targetNode, ruleID);
            this.statusMessage = this.message('graph.customActionTriggered', {
                name: res?.ruleName || original || ruleID,
            });
            this.renderStatus();
        }
        catch (error) {
            this.navigationError = error?.message || this.message('graph.importFailed');
            this.onError?.(error);
            this.renderStatus();
        }
        finally {
            if (button && button.isConnected) {
                button.disabled = false;
                if (original) button.textContent = original;
            }
        }
    }

    async openSaveToZoteroModal() {
        if (typeof this.onSaveToCollection !== 'function') return;
        this.closeSaveToZoteroModal();
        this.closeSaveWorkspacePopover();
        this.closeWorkspacesPopover();

        const seedIDs = new Set(this.activeSeedIDs());
        const seeds = this.nodes.filter(n => seedIDs.has(n.id) || n.isSeed);
        const visible = this.visibleNodes();
        const inLibrary = this.nodes.filter(n => !n.external && n.local !== false);
        const shared = this.nodes.filter(n => !n.isSeed && Number(n.seedOverlapCount) >= 2);
        const collections = (await this.onListCollections?.()) || [{
            id: null,
            pathLabel: this.message('graph.saveParentRoot'),
            depth: 0,
        }];

        let selectedParentID = collections[0]?.id ?? null;
        let selectedScope = 'visible';

        const backdrop = this.element('div', 'citation-graph-modal-backdrop');
        const modal = this.element('div', 'citation-graph-modal');
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-modal', 'true');
        modal.setAttribute('aria-label', this.message('graph.saveModalTitle'));

        const header = this.element('div', 'citation-graph-modal-header');
        header.appendChild(this.element('h2', 'citation-graph-modal-title', this.message('graph.saveModalTitle')));
        const closeBtn = this.textButton('×', 'citation-graph-drawer-close');
        closeBtn.addEventListener('click', () => this.closeSaveToZoteroModal());
        header.appendChild(closeBtn);

        const body = this.element('div', 'citation-graph-modal-body');

        const parentLabel = this.element('label', 'citation-graph-modal-label', this.message('graph.saveParentFolder'));
        const colTree = this.element('div', 'citation-graph-col-tree');
        colTree.setAttribute('role', 'listbox');
        const colButtons = [];
        for (const col of collections) {
            const btn = this.textButton(
                col.id === null ? this.message('graph.saveParentRoot') : (col.pathLabel || col.name),
                'citation-graph-col-option'
            );
            btn.style.paddingLeft = `${10 + Math.min(4, Number(col.depth) || 0) * 14}px`;
            btn.setAttribute('aria-selected', String(col.id === selectedParentID));
            btn.addEventListener('click', () => {
                selectedParentID = col.id;
                for (const b of colButtons) b.setAttribute('aria-selected', String(b === btn));
            });
            colButtons.push(btn);
            colTree.appendChild(btn);
        }

        const nameLabel = this.element('label', 'citation-graph-modal-label', this.message('graph.saveSubfolderName'));
        const nameInput = this.element('input', 'citation-graph-modal-input');
        nameInput.type = 'text';
        nameInput.value = suggestSubcollectionName({ seeds });

        const scopeLabel = this.element('label', 'citation-graph-modal-label', this.message('graph.saveScopeLabel'));
        const scopeGroup = this.element('div', 'citation-graph-pill-group');
        const scopeDefs = [
            ['visible', this.message('graph.saveScopeVisible', { count: visible.length })],
            ['all', this.message('graph.saveScopeAll', { count: this.nodes.length })],
            ['local', this.message('graph.saveScopeLocal', { count: inLibrary.length })],
            ['shared', this.message('graph.saveScopeShared', { count: shared.length })],
        ];
        const scopeBtns = [];
        for (const [scopeKey, text] of scopeDefs) {
            const btn = this.textButton(text, 'citation-graph-pill');
            btn.dataset.saveScope = scopeKey;
            btn.setAttribute('aria-pressed', String(scopeKey === selectedScope));
            btn.addEventListener('click', () => {
                selectedScope = scopeKey;
                for (const sb of scopeBtns) sb.setAttribute('aria-pressed', String(sb === btn));
            });
            scopeBtns.push(btn);
            scopeGroup.appendChild(btn);
        }

        const makeCheck = (text, checked) => {
            const row = this.element('label', 'citation-graph-modal-check');
            const input = this.element('input');
            input.type = 'checkbox';
            input.checked = checked;
            row.append(input, this.element('span', '', text));
            return { row, input };
        };
        const importMissingCheck = makeCheck(this.message('graph.saveImportMissing'), false);
        const linkRelatedCheck = makeCheck(this.message('graph.saveLinkRelated'), true);
        const findFullTextCheck = makeCheck(this.message('graph.saveRunFindFullText'), false);

        const statusLine = this.element('div', 'citation-graph-modal-status');
        statusLine.hidden = true;

        const footer = this.element('div', 'citation-graph-modal-footer');
        const cancelBtn = this.textButton(this.message('graph.saveCancel'), 'citation-graph-tool-button');
        cancelBtn.addEventListener('click', () => this.closeSaveToZoteroModal());
        const confirmBtn = this.textButton(this.message('graph.saveConfirm'), 'citation-graph-open-paper');
        confirmBtn.dataset.action = 'confirm-save-subcollection';
        confirmBtn.addEventListener('click', async () => {
            const targetNodes = selectedScope === 'all'
                ? this.nodes
                : selectedScope === 'local'
                    ? inLibrary
                    : selectedScope === 'shared'
                        ? shared
                        : visible;
            confirmBtn.disabled = true;
            statusLine.hidden = false;
            statusLine.textContent = this.message('graph.savingCollection');
            try {
                const res = await this.onSaveToCollection({
                    parentCollectionID: selectedParentID,
                    subcollectionName: nameInput.value,
                    nodes: targetNodes,
                    seeds,
                    includeSeeds: true,
                    linkRelated: linkRelatedCheck.input.checked,
                    importMissing: importMissingCheck.input.checked,
                    runFindFullText: findFullTextCheck.input.checked,
                    onProgress: prog => {
                        if (!this.destroyed && statusLine.isConnected) {
                            statusLine.textContent = `${this.message('graph.savingCollection')} (${prog.completed + 1}/${prog.total})`;
                        }
                    },
                });
                const doneText = this.message('graph.saveDone', {
                    name: res?.collectionName || res?.subcollectionName || nameInput.value,
                    added: res?.addedExisting || 0,
                    imported: res?.importedNew || 0,
                });
                this.statusMessage = doneText;
                this.renderStatus();
                this.closeSaveToZoteroModal();
            }
            catch (error) {
                statusLine.textContent = error?.message || this.message('graph.importFailed');
                confirmBtn.disabled = false;
                this.onError?.(error);
            }
        });
        footer.append(cancelBtn, confirmBtn);

        body.append(
            parentLabel,
            colTree,
            nameLabel,
            nameInput,
            scopeLabel,
            scopeGroup,
            importMissingCheck.row,
            linkRelatedCheck.row,
            findFullTextCheck.row,
            statusLine
        );
        modal.append(header, body, footer);
        backdrop.appendChild(modal);
        backdrop.addEventListener('click', event => {
            if (event.target === backdrop) this.closeSaveToZoteroModal();
        });
        this.mount.appendChild(backdrop);
        this._saveModal = backdrop;
        nameInput.focus?.();
    }

    closeSaveToZoteroModal() {
        this._saveModal?.remove?.();
        this._saveModal = null;
    }

    toggleSaveWorkspacePopover() {
        if (!this.saveWorkspaceWrap || typeof this.onSaveWorkspace !== 'function') return;
        if (this._saveWorkspacePopover) {
            this.closeSaveWorkspacePopover();
            return;
        }
        this.closeWorkspacesPopover();
        const seedIDs = new Set(this.activeSeedIDs());
        const seeds = this.nodes.filter(n => seedIDs.has(n.id) || n.isSeed);
        const pop = this.element('div', 'citation-graph-action-popover');
        const label = this.element('label', 'citation-graph-modal-label', this.message('graph.workspaceNameLabel'));
        const input = this.element('input', 'citation-graph-modal-input');
        input.type = 'text';
        input.value = suggestSubcollectionName({ seeds });
        const obsRow = this.element('label', 'citation-graph-modal-check');
        const obsCheck = this.element('input');
        obsCheck.type = 'checkbox';
        obsCheck.checked = true;
        obsRow.append(obsCheck, this.element('span', '', this.message('graph.workspaceAlsoObsidian')));
        const saveBtn = this.textButton(this.message('graph.workspaceSave'), 'citation-graph-open-paper');
        saveBtn.dataset.action = 'confirm-save-workspace';
        saveBtn.addEventListener('click', async () => {
            saveBtn.disabled = true;
            try {
                await this.handleSaveWorkspace({
                    name: input.value,
                    exportToObsidian: obsCheck.checked,
                });
                this.closeSaveWorkspacePopover();
            }
            finally {
                if (saveBtn.isConnected) saveBtn.disabled = false;
            }
        });
        pop.append(label, input, obsRow, saveBtn);
        this.saveWorkspaceWrap.appendChild(pop);
        this._saveWorkspacePopover = pop;
        input.focus?.();
    }

    closeSaveWorkspacePopover() {
        this._saveWorkspacePopover?.remove?.();
        this._saveWorkspacePopover = null;
    }

    async handleSaveWorkspace({ name = '', exportToObsidian = true } = {}) {
        if (typeof this.onSaveWorkspace !== 'function') return null;
        try {
            const res = await this.onSaveWorkspace({
                name,
                exportToObsidian,
                uiState: this.captureUIState(),
            });
            if (res?.name) {
                this.statusMessage = this.message('graph.workspaceSaved', { name: res.name });
                this.renderStatus();
            }
            return res;
        }
        catch (error) {
            this.navigationError = error?.message || this.message('graph.loadFailed');
            this.onError?.(error);
            this.renderStatus();
            return null;
        }
    }

    async toggleWorkspacesPopover() {
        if (!this.workspacesWrap || typeof this.onListWorkspaces !== 'function') return;
        if (this._workspacesPopover) {
            this.closeWorkspacesPopover();
            return;
        }
        this.closeSaveWorkspacePopover();
        const pop = this.element('div', 'citation-graph-action-popover citation-graph-workspaces-popover');
        const list = this.element('div', 'citation-graph-workspaces-list');
        pop.appendChild(list);

        const renderList = async () => {
            list.replaceChildren();
            const entries = (await this.onListWorkspaces()) || [];
            if (!entries.length) {
                list.appendChild(this.element('div', 'citation-graph-search-empty', this.message('graph.workspacesEmpty')));
                return;
            }
            for (const entry of entries) {
                const row = this.element('div', 'citation-graph-workspace-row');
                const openBtn = this.textButton('', 'citation-graph-workspace-open');
                openBtn.dataset.workspaceId = entry.id;
                openBtn.append(
                    this.element('strong', '', entry.name || 'Workspace'),
                    this.element('span', 'citation-graph-workspace-meta', `${entry.nodeCount || 0} papers · ${entry.auto ? 'Auto' : 'Saved'}`)
                );
                openBtn.addEventListener('click', async () => {
                    this.closeWorkspacesPopover();
                    await this.onLoadWorkspace?.(entry.id);
                });
                row.appendChild(openBtn);
                if (typeof this.onDeleteWorkspace === 'function') {
                    const delBtn = this.textButton('×', 'citation-graph-seed-remove');
                    delBtn.title = 'Delete workspace';
                    delBtn.addEventListener('click', async () => {
                        await this.onDeleteWorkspace(entry.id);
                        await renderList();
                    });
                    row.appendChild(delBtn);
                }
                list.appendChild(row);
            }
        };

        if (typeof this.onImportWorkspaceJSON === 'function') {
            const footer = this.element('div', 'citation-graph-workspaces-footer');
            const fileInput = this.element('input');
            fileInput.type = 'file';
            fileInput.accept = '.json,application/json';
            fileInput.hidden = true;
            fileInput.addEventListener('change', async () => {
                const file = fileInput.files?.[0];
                if (!file) return;
                const text = await file.text();
                this.closeWorkspacesPopover();
                await this.onImportWorkspaceJSON(text);
            });
            const importBtn = this.textButton(this.message('graph.workspaceImportJson'), 'citation-graph-tool-button');
            importBtn.addEventListener('click', () => fileInput.click());
            footer.append(fileInput, importBtn);
            pop.appendChild(footer);
        }

        this.workspacesWrap.appendChild(pop);
        this._workspacesPopover = pop;
        await renderList();
    }

    closeWorkspacesPopover() {
        this._workspacesPopover?.remove?.();
        this._workspacesPopover = null;
    }

    async handleExportLitMap() {
        if (typeof this.onExportLitMap !== 'function') return;
        const seedIDs = new Set(this.activeSeedIDs());
        const seeds = this.nodes.filter(n => seedIDs.has(n.id) || n.isSeed);
        if (this.exportLitMapButton) this.exportLitMapButton.disabled = true;
        this.navigationError = '';
        try {
            const res = await this.onExportLitMap({
                seeds,
                nodes: this.nodes,
                edges: this.edges,
            });
            if (res?.status === 'exported') {
                this.statusMessage = this.message('graph.litMapExported');
                this.showExportToast(this.message('graph.litMapExported'), res);
                this.renderStatus();
            }
        }
        catch (error) {
            this.navigationError = this.message('graph.litMapFailed');
            this.onError?.(error);
            this.renderStatus();
        }
        finally {
            if (this.exportLitMapButton) this.exportLitMapButton.disabled = false;
        }
    }

    async handleExportCanvas() {
        if (typeof this.onExportCanvas !== 'function') return;
        const seedIDs = new Set(this.activeSeedIDs());
        const seeds = this.nodes.filter(n => seedIDs.has(n.id) || n.isSeed);
        if (this.exportCanvasButton) this.exportCanvasButton.disabled = true;
        this.navigationError = '';
        try {
            const res = await this.onExportCanvas({
                seeds,
                nodes: this.nodes,
                edges: this.edges,
            });
            if (res?.status === 'exported') {
                this.statusMessage = this.message('graph.canvasExported');
                this.showExportToast(this.message('graph.canvasExported'), res);
                this.renderStatus();
            }
        }
        catch (error) {
            this.navigationError = this.message('graph.canvasFailed');
            this.onError?.(error);
            this.renderStatus();
        }
        finally {
            if (this.exportCanvasButton) this.exportCanvasButton.disabled = false;
        }
    }

    showExportToast(message, exportResult = null) {
        if (!this.toastBanner) return;
        this.hideExportToast();
        this.toastBanner.replaceChildren();
        const text = this.element('span', 'citation-graph-toast-text');
        text.textContent = message;
        this.toastBanner.appendChild(text);
        if (exportResult?.path && typeof this.onOpenObsidianFile === 'function') {
            const btn = this.textButton(
                this.message('graph.openInObsidian'),
                'citation-graph-toast-btn'
            );
            btn.addEventListener('click', () => {
                void Promise.resolve(this.onOpenObsidianFile(exportResult)).catch(err => this.onError?.(err));
            });
            this.toastBanner.appendChild(btn);
        }
        const closeBtn = this.textButton('×', 'citation-graph-toast-close');
        closeBtn.setAttribute('aria-label', 'Close');
        closeBtn.addEventListener('click', () => this.hideExportToast());
        this.toastBanner.appendChild(closeBtn);
        this.toastBanner.hidden = false;
        const setTimer = this.ownerWindow?.setTimeout || setTimeout;
        this._toastTimer = setTimer(() => this.hideExportToast(), 8_000);
    }

    hideExportToast() {
        if (this._toastTimer) {
            const clearTimer = this.ownerWindow?.clearTimeout || clearTimeout;
            try { clearTimer(this._toastTimer); } catch {}
            this._toastTimer = null;
        }
        if (this.toastBanner) {
            this.toastBanner.hidden = true;
            this.toastBanner.replaceChildren();
        }
    }

    async handleOpenInObsidian(node) {
        if (!node || typeof this.onOpenInObsidian !== 'function') return;
        try {
            await this.onOpenInObsidian(node);
        }
        catch (error) {
            this.navigationError = error?.message || this.message('graph.openFailed');
            this.onError?.(error);
            this.renderStatus();
        }
    }

    buildCitationContextSection(node) {
        if (!node || typeof this.onGetCitationContexts !== 'function' || node.isSeed) {
            return null;
        }
        const seedIDs = this.activeSeedIDs();
        const activeSeeds = seedIDs.map(id => this.nodeByID.get(id)).filter(Boolean);
        const section = this.element('section', 'citation-graph-context-section');
        section.hidden = true;
        void Promise.resolve(this.onGetCitationContexts(node, activeSeeds)).then(snippets => {
            if (this.destroyed || !section.isConnected) return;
            const list = Array.isArray(snippets) ? snippets : [];
            if (!list.length) return;
            section.replaceChildren();
            section.appendChild(this.element('h3', '', this.message('graph.citationContextTitle')));
            for (const snip of list) {
                const quote = this.element('div', 'citation-graph-context-quote');
                if (snip.section) {
                    quote.appendChild(this.element('span', 'citation-graph-context-heading', snip.section));
                }
                quote.appendChild(this.element('span', '', `“${snip.sentence}”`));
                section.appendChild(quote);
            }
            section.hidden = false;
        }).catch(() => {});
        return section;
    }

    toggleGapsDrawer() {
        this.gapsOpen = !this.gapsOpen;
        this.gapsButton?.setAttribute('aria-pressed', String(this.gapsOpen));
        this.gapsDrawer.hidden = !this.gapsOpen;
        if (this.gapsOpen) this.renderGapsDrawer();
    }

    renderGapsDrawer() {
        if (!this.gapsDrawer) return;
        this.gapsDrawer.replaceChildren();
        const header = this.element('div', 'citation-graph-drawer-header');
        header.appendChild(this.element('h3', '', this.message('graph.gapsTitle')));
        const closeBtn = this.textButton('×', 'citation-graph-drawer-close');
        closeBtn.addEventListener('click', () => this.toggleGapsDrawer());
        header.appendChild(closeBtn);

        const list = this.element('div', 'citation-graph-gaps-list');
        const gaps = rankReadingGaps(this.nodes, { limit: 25 });
        if (!gaps.length) {
            list.appendChild(this.element('div', 'citation-graph-search-empty', this.message('graph.gapsEmpty')));
        }
        for (const item of gaps) {
            const { node, score, overlapCount, inTextCount, citationCount } = item;
            const card = this.element('div', 'citation-graph-gap-card');
            const titleBtn = this.textButton(
                formatAPAListLabel(node) || node.title || this.message('graph.untitled'),
                'citation-graph-gap-title'
            );
            titleBtn.addEventListener('click', () => this.focus(node.id));
            const metaParts = [this.message('graph.gapScore', { score })];
            if (overlapCount >= 2) metaParts.push(this.message('graph.gapOverlap', { count: overlapCount }));
            if (inTextCount > 0) metaParts.push(this.message('graph.citedInText', { count: inTextCount }));
            if (citationCount > 0) metaParts.push(`${citationCount} cit.`);
            const meta = this.element('div', 'citation-graph-gap-meta', metaParts.join(' · '));
            const row = this.element('div', 'citation-graph-gap-actions');
            const impBtn = this.textButton(
                this.importedNodeIDs.has(node.id) ? this.message('graph.importedPaper') : this.message('graph.importPaper'),
                'citation-graph-tool-button'
            );
            impBtn.disabled = this.importedNodeIDs.has(node.id) || typeof this.onImportPaper !== 'function';
            impBtn.addEventListener('click', () => { void this.importPaper(node, impBtn); });
            row.appendChild(impBtn);
            if (this.bookFetchers?.zlibrary && typeof this.onFetchBook === 'function') {
                const zb = this.textButton('Z-Library', 'citation-graph-fetcher-button');
                zb.addEventListener('click', () => { void this.handleFetchBook('zlibrary', node, zb); });
                row.appendChild(zb);
            }
            if (this.bookFetchers?.lgfetcher && typeof this.onFetchBook === 'function') {
                const lg = this.textButton('LGFetcher', 'citation-graph-fetcher-button');
                lg.addEventListener('click', () => { void this.handleFetchBook('lgfetcher', node, lg); });
                row.appendChild(lg);
            }
            card.append(titleBtn, meta, row);
            list.appendChild(card);
        }
        this.gapsDrawer.append(header, list);
    }

    findPathToSelected(targetNode) {
        const seedID = this.activeSeedIDs()[0] || this.seedNode()?.id;
        if (!seedID || !targetNode?.id) return;
        const result = findShortestCitationPath(this.nodes, this.edges, seedID, targetNode.id);
        if (!result) {
            this.statusMessage = this.message('graph.pathNotFound');
            this.renderStatus();
            return;
        }
        this.activePath = {
            nodeIDs: result.nodeIDs,
            nodeSet: new Set(result.nodeIDs),
            edgeKeys: result.edgeKeys,
        };
        const labels = result.nodeIDs
            .map(id => this.nodeByID.get(id))
            .filter(Boolean)
            .map(n => formatAPACitationLabel(n, { focus: false }) || n.title || n.id);
        if (this.pathBanner) {
            this.pathBanner.textContent = `${this.message('graph.pathBanner', { path: labels.join(' → ') })} · ×`;
            this.pathBanner.hidden = false;
        }
        this.scheduleDraw();
    }

    clearActivePath() {
        this.activePath = null;
        if (this.pathBanner) this.pathBanner.hidden = true;
        this.scheduleDraw();
    }

    startSideDrawerResize(event) {
        if (!this.sideDrawerOpen || !this.content || event?.button > 0) return;
        event.preventDefault?.();
        const startX = Number(event.clientX) || 0;
        const startWidth = this.sideDrawerWidth || 440;
        const dock = this.sideDrawerDock === 'left' ? 'left' : 'right';
        this.sideResizer?.classList?.add('is-dragging');
        const contentRect = this.content.getBoundingClientRect?.();
        const maxWidth = Math.max(320, Math.round((contentRect?.width || 1000) * 0.68));
        const onMove = moveEvent => {
            const dx = (Number(moveEvent.clientX) || 0) - startX;
            const nextWidth = dock === 'left' ? startWidth + dx : startWidth - dx;
            this.sideDrawerWidth = Math.max(280, Math.min(maxWidth, Math.round(nextWidth)));
            this.content?.style?.setProperty?.('--cg-side-drawer-width', `${this.sideDrawerWidth}px`);
            this.resize();
        };
        const onUp = () => {
            this.sideResizer?.classList?.remove('is-dragging');
            this.ownerWindow.removeEventListener?.('pointermove', onMove);
            this.ownerWindow.removeEventListener?.('pointerup', onUp);
            this.ownerWindow.removeEventListener?.('pointercancel', onUp);
            this.resize();
        };
        this.ownerWindow.addEventListener?.('pointermove', onMove);
        this.ownerWindow.addEventListener?.('pointerup', onUp);
        this.ownerWindow.addEventListener?.('pointercancel', onUp);
    }

    applySideDrawerLayout() {
        const dock = this.sideDrawerDock === 'left' ? 'left' : 'right';
        const width = Math.max(280, Math.round(Number(this.sideDrawerWidth) || 440));
        this.sideDrawerWidth = width;
        this.content?.style?.setProperty?.('--cg-side-drawer-width', `${width}px`);
        if (this.sideDrawerOpen) {
            if (this.sideDrawer) this.sideDrawer.hidden = false;
            if (this.sideResizer) this.sideResizer.hidden = false;
            this.content?.classList?.add('has-side-drawer');
            this.content?.classList?.toggle('is-side-left', dock === 'left');
            this.content?.classList?.toggle('is-side-right', dock === 'right');
            // Right-docked side reader takes over the right pane like Zotero's right sidebar
            // so the graph stays wide instead of being squeezed into 3 cramped columns.
            if (this.details) {
                this.details.hidden = dock === 'right' || this.detailsCollapsed;
            }
        }
        else {
            if (this.sideDrawer) this.sideDrawer.hidden = true;
            if (this.sideResizer) this.sideResizer.hidden = true;
            this.content?.classList?.remove('has-side-drawer', 'is-side-left', 'is-side-right');
            if (this.details) {
                this.details.hidden = Boolean(this.detailsCollapsed);
            }
        }
        for (const btn of this.sideDrawerDockButtons || []) {
            btn.setAttribute('aria-pressed', String(btn.dataset.dock === dock));
        }
        if (this.toggleSideReaderButton) {
            this.toggleSideReaderButton.setAttribute('aria-pressed', String(Boolean(this.sideDrawerOpen)));
        }
        if (this.toggleDetailsButton) {
            const detailsVisible = Boolean(this.details && !this.details.hidden);
            this.toggleDetailsButton.setAttribute('aria-pressed', String(detailsVisible));
        }
        this.resize();
        this.requestFrame(() => {
            if (!this.destroyed) this.resize();
        });
    }

    toggleSideReaderSidebar() {
        if (this.sideDrawerOpen) {
            this.closeEmbeddedSideReader();
            return;
        }
        const existing = this.sideReaderStack.find(e => e.id === this.activeSideStackID)
            || this.sideReaderStack[0];
        if (existing) {
            this.activeSideStackID = existing.id;
            this.sideDrawerOpen = true;
            this.sideDrawerNode = existing.node;
            this.renderActiveSideStackEntry();
            return;
        }
        const target = this.selectedNode() || this.nodes[0];
        if (target && typeof this.onLoadSideReader === 'function') {
            void this.openEmbeddedSideReader(target);
        }
    }

    toggleDetailsSidebar() {
        if (this.sideDrawerOpen && this.sideDrawerDock === 'right') {
            this.detailsCollapsed = false;
            this.closeEmbeddedSideReader();
            return;
        }
        this.detailsCollapsed = !this.detailsCollapsed;
        this.applySideDrawerLayout();
    }

    setSideDrawerDock(dock) {
        const normalized = dock === 'left' ? 'left' : 'right';
        if (this.sideDrawerDock === normalized) return;
        this.sideDrawerDock = normalized;
        this.applySideDrawerLayout();
    }

    saveActiveSideStackScroll() {
        if (!this.sideDrawerBodyEl || !this.activeSideStackID) return;
        const entry = this.sideReaderStack.find(e => e.id === this.activeSideStackID);
        if (entry) {
            entry.scrollTop = Number(this.sideDrawerBodyEl.scrollTop) || 0;
        }
    }

    disposeSideStackEntry(entry) {
        if (!entry) return;
        try { entry.controller?.abort?.(); } catch {}
        entry.controller = null;
        try { entry.payload?.cleanup?.(); } catch {}
        entry.payload = null;
    }

    clearSideReaderStack() {
        for (const entry of this.sideReaderStack.splice(0)) {
            this.disposeSideStackEntry(entry);
        }
        this.activeSideStackID = '';
    }

    removeSideStackEntry(entryID) {
        const idx = this.sideReaderStack.findIndex(e => e.id === entryID);
        if (idx === -1) return;
        const [removed] = this.sideReaderStack.splice(idx, 1);
        this.disposeSideStackEntry(removed);
        if (this.activeSideStackID === entryID) {
            const next = this.sideReaderStack[idx] || this.sideReaderStack[idx - 1] || null;
            if (next) {
                this.activeSideStackID = next.id;
                this.sideDrawerNode = next.node;
                this.renderActiveSideStackEntry();
            }
            else {
                this.activeSideStackID = '';
                this.closeEmbeddedSideReader();
            }
        }
        else if (this.sideDrawerOpen) {
            this.renderActiveSideStackEntry();
        }
    }

    selectSideStackEntry(entryID) {
        const entry = this.sideReaderStack.find(e => e.id === entryID);
        if (!entry) return;
        this.saveActiveSideStackScroll();
        this.activeSideStackID = entry.id;
        this.sideDrawerNode = entry.node;
        if (entry.node?.id && this.nodeByID.has(entry.node.id)) {
            this.selectedNodeID = entry.node.id;
            this.selectedItemID = entry.node.itemID ?? null;
            this.renderDetails();
            this.scheduleDraw();
        }
        this.renderActiveSideStackEntry();
    }

    async openEmbeddedSideReader(node, { preferredMode = '' } = {}) {
        if (!node || typeof this.onLoadSideReader !== 'function' || !this.sideDrawer) return;
        this.saveActiveSideStackScroll();
        const normalizedMode = preferredMode === 'pdf' || preferredMode === 'dinhtree'
            ? preferredMode
            : '';
        const entryID = String(node.id || node.itemID || node.title || '').trim();
        if (!entryID) return;
        let entry = this.sideReaderStack.find(e => e.id === entryID);
        const label = formatAPACitationLabel(node, { focus: false }) || node.title || this.message('sideReader.title');
        if (entry) {
            entry.node = node;
            entry.label = label;
            if (normalizedMode) entry.mode = normalizedMode;
        }
        else {
            entry = {
                id: entryID,
                node,
                label,
                payload: null,
                loading: true,
                error: '',
                mode: normalizedMode,
                currentPage: 1,
                zoomScale: 1.25,
                scrollTop: 0,
                controller: null,
            };
            this.sideReaderStack.unshift(entry);
            while (this.sideReaderStack.length > 12) {
                const evicted = this.sideReaderStack.pop();
                this.disposeSideStackEntry(evicted);
            }
        }
        this.activeSideStackID = entry.id;
        this.sideDrawerOpen = true;
        this.sideDrawerNode = entry.node;
        this.renderActiveSideStackEntry();

        if (entry.payload || entry.controller) return;
        const controller = new AbortController();
        entry.controller = controller;
        entry.loading = true;
        entry.error = '';
        this.sideDrawerController = controller;

        try {
            const payload = await this.onLoadSideReader(
                {
                    itemID: (!node.external && node.itemID) ? node.itemID : null,
                    title: node.title,
                    externalEntry: node,
                },
                { signal: controller.signal }
            );
            if (controller.signal.aborted || this.destroyed || !this.sideReaderStack.includes(entry)) {
                payload?.cleanup?.();
                return;
            }
            entry.controller = null;
            entry.loading = false;
            entry.payload = payload || {};
            const hasMarkdown = Boolean(entry.payload?.markdown);
            const hasPDF = typeof entry.payload?.renderPDFPage === 'function' && Number(entry.payload?.pageCount) > 0;
            if (entry.payload?.resolvedItemID && (node.external || !node.itemID)) {
                node.external = false;
                node.local = true;
                node.itemID = entry.payload.resolvedItemID;
                if (entry.payload.resolvedLibraryID !== undefined && entry.payload.resolvedLibraryID !== null) {
                    node.libraryID = entry.payload.resolvedLibraryID;
                }
                if (entry.payload.meta?.hasPDF || hasPDF) {
                    node.hasPDF = true;
                }
                if (hasMarkdown) {
                    node.hasMarkdown = true;
                }
                if (this.selectedNodeID === node.id) {
                    this.selectedItemID = node.itemID;
                    this.renderDetails();
                }
                this.scheduleDraw();
            }
            if (entry.mode === 'pdf' && !hasPDF) {
                entry.mode = 'dinhtree';
            }
            else if (!entry.mode) {
                entry.mode = hasMarkdown ? 'dinhtree' : (hasPDF ? 'pdf' : 'dinhtree');
            }
            if (this.sideDrawerOpen && this.activeSideStackID === entry.id) {
                this.renderActiveSideStackEntry();
            }
        }
        catch (error) {
            if (!controller.signal.aborted && !this.destroyed && this.sideReaderStack.includes(entry)) {
                entry.controller = null;
                entry.loading = false;
                entry.error = error?.message || this.message('graph.openFailed');
                if (this.sideDrawerOpen && this.activeSideStackID === entry.id) {
                    this.renderActiveSideStackEntry();
                }
            }
        }
    }

    renderActiveSideStackEntry() {
        if (!this.sideDrawer || !this.sideDrawerOpen) return;
        const entry = this.sideReaderStack.find(e => e.id === this.activeSideStackID)
            || this.sideReaderStack[0];
        if (!entry) {
            this.closeEmbeddedSideReader();
            return;
        }
        const node = entry.node;
        const payload = entry.payload;
        const hasMarkdown = Boolean(payload?.markdown);
        const hasPDF = typeof payload?.renderPDFPage === 'function' && Number(payload?.pageCount) > 0;

        const header = this.element('div', 'citation-graph-drawer-header');
        header.appendChild(this.element('h3', '', entry.label));
        const controls = this.element('div', 'citation-graph-side-drawer-controls');

        const dockGroup = this.element('div', 'citation-graph-side-dock-group');
        const dockLeftBtn = this.textButton('◧', 'citation-graph-side-dock-btn');
        dockLeftBtn.dataset.dock = 'left';
        dockLeftBtn.title = this.message('sideReader.dockLeft');
        dockLeftBtn.setAttribute('aria-label', this.message('sideReader.dockLeft'));
        dockLeftBtn.addEventListener('click', () => this.setSideDrawerDock('left'));
        const dockRightBtn = this.textButton('◨', 'citation-graph-side-dock-btn');
        dockRightBtn.dataset.dock = 'right';
        dockRightBtn.title = this.message('sideReader.dockRight');
        dockRightBtn.setAttribute('aria-label', this.message('sideReader.dockRight'));
        dockRightBtn.addEventListener('click', () => this.setSideDrawerDock('right'));
        this.sideDrawerDockButtons = [dockLeftBtn, dockRightBtn];
        dockGroup.append(dockLeftBtn, dockRightBtn);

        const modeGroup = this.element('div', 'citation-graph-side-mode-group');
        modeGroup.hidden = !hasPDF;
        const mdModeBtn = this.textButton(this.message('sideReader.modeDinhtree'), 'citation-graph-side-mode-btn');
        const pdfModeBtn = this.textButton(this.message('sideReader.modePDF'), 'citation-graph-side-mode-btn');
        modeGroup.append(mdModeBtn, pdfModeBtn);

        const closeBtn = this.textButton('×', 'citation-graph-drawer-close');
        closeBtn.title = this.message('sideReader.close');
        closeBtn.setAttribute('aria-label', this.message('sideReader.close'));
        closeBtn.addEventListener('click', () => this.closeEmbeddedSideReader());
        controls.append(modeGroup, dockGroup, closeBtn);
        header.appendChild(controls);

        // Collapsible Vertical Reading Stack
        const stackWrap = this.element('div', 'citation-graph-side-stack');
        stackWrap.hidden = this.sideReaderStack.length === 0;
        const stackHeader = this.textButton(
            `${this.sideStackCollapsed ? '▸' : '▾'} ${this.message('sideReader.openStack', { count: this.sideReaderStack.length })}`,
            'citation-graph-side-stack-header'
        );
        stackHeader.dataset.action = 'toggle-side-stack';
        stackHeader.setAttribute('aria-expanded', String(!this.sideStackCollapsed));
        stackHeader.addEventListener('click', () => {
            this.sideStackCollapsed = !this.sideStackCollapsed;
            stackHeader.textContent = `${this.sideStackCollapsed ? '▸' : '▾'} ${this.message('sideReader.openStack', { count: this.sideReaderStack.length })}`;
            stackHeader.setAttribute('aria-expanded', String(!this.sideStackCollapsed));
            stackList.hidden = this.sideStackCollapsed;
        });
        const stackList = this.element('div', 'citation-graph-side-stack-list');
        stackList.hidden = this.sideStackCollapsed;
        for (const item of this.sideReaderStack) {
            const isActive = item.id === entry.id;
            const row = this.element('div', `citation-graph-side-stack-row${isActive ? ' is-active' : ''}`);
            row.dataset.stackId = item.id;
            const selectBtn = this.element('button', 'citation-graph-side-stack-select');
            selectBtn.type = 'button';
            selectBtn.dataset.stackSelectId = item.id;
            selectBtn.title = item.node?.title || item.label;
            selectBtn.appendChild(this.element('span', 'citation-graph-side-stack-dot'));
            selectBtn.appendChild(this.element('span', 'citation-graph-side-stack-label', item.label));
            const itemHasPDF = typeof item.payload?.renderPDFPage === 'function' && Number(item.payload?.pageCount) > 0;
            const itemHasMD = Boolean(item.payload?.markdown);
            const itemInLibrary = Boolean((!item.node?.external && item.node?.itemID) || item.payload?.resolvedItemID);
            if (itemHasMD || itemHasPDF || itemInLibrary) {
                const badgeText = (itemHasMD && itemHasPDF)
                    ? 'MD+PDF'
                    : (itemHasMD ? 'MD' : (itemHasPDF ? 'PDF' : 'LIB'));
                selectBtn.appendChild(this.element(
                    'span',
                    'citation-graph-side-stack-badge',
                    badgeText
                ));
            }
            selectBtn.addEventListener('click', () => this.selectSideStackEntry(item.id));
            const removeBtn = this.textButton('×', 'citation-graph-side-stack-remove');
            removeBtn.dataset.stackRemoveId = item.id;
            removeBtn.title = this.message('sideReader.removeFromStack');
            removeBtn.setAttribute('aria-label', this.message('sideReader.removeFromStack'));
            removeBtn.addEventListener('click', event => {
                event.stopPropagation?.();
                this.removeSideStackEntry(item.id);
            });
            row.append(selectBtn, removeBtn);
            stackList.appendChild(row);
        }
        stackWrap.append(stackHeader, stackList);

        const pdfToolbar = this.element('div', 'citation-graph-side-pdf-toolbar');
        pdfToolbar.hidden = true;
        const pdfNavGroup = this.element('div', 'citation-graph-side-drawer-controls');
        const prevPageBtn = this.textButton('‹', 'citation-graph-tool-button');
        prevPageBtn.title = this.message('sideReader.prevPage');
        prevPageBtn.setAttribute('aria-label', this.message('sideReader.prevPage'));
        const pageLabel = this.element('span', 'citation-graph-side-pdf-page', '');
        const nextPageBtn = this.textButton('›', 'citation-graph-tool-button');
        nextPageBtn.title = this.message('sideReader.nextPage');
        nextPageBtn.setAttribute('aria-label', this.message('sideReader.nextPage'));
        pdfNavGroup.append(prevPageBtn, pageLabel, nextPageBtn);

        const pdfZoomGroup = this.element('div', 'citation-graph-side-drawer-controls');
        const zoomOutBtn = this.textButton('−', 'citation-graph-tool-button');
        zoomOutBtn.title = this.message('sideReader.zoomOut');
        zoomOutBtn.setAttribute('aria-label', this.message('sideReader.zoomOut'));
        const zoomInBtn = this.textButton('+', 'citation-graph-tool-button');
        zoomInBtn.title = this.message('sideReader.zoomIn');
        zoomInBtn.setAttribute('aria-label', this.message('sideReader.zoomIn'));
        pdfZoomGroup.append(zoomOutBtn, zoomInBtn);
        pdfToolbar.append(pdfNavGroup, pdfZoomGroup);

        const body = this.element('div', 'citation-graph-side-drawer-body');
        this.sideDrawerBodyEl = body;

        if (entry.loading && !payload) {
            body.appendChild(this.element('p', 'citation-graph-abstract is-empty', this.message('sideReader.loading')));
            this.sideDrawer.replaceChildren(header, stackWrap, pdfToolbar, body);
            this.applySideDrawerLayout();
            return;
        }
        if (entry.error && !payload) {
            body.appendChild(this.element('p', 'citation-graph-abstract is-empty', entry.error));
            this.sideDrawer.replaceChildren(header, stackWrap, pdfToolbar, body);
            this.applySideDrawerLayout();
            return;
        }

        const actions = this.element('div', 'citation-graph-action-row');
        const resolvedItemID = (!node.external && node.itemID) ? node.itemID : payload?.resolvedItemID;
        if (resolvedItemID) {
            const fullBtn = this.textButton(this.message('graph.openWithMktero'), 'citation-graph-open-paper');
            fullBtn.dataset.action = 'side-open-dinhtree';
            fullBtn.addEventListener('click', () => this.openPaper(node));
            actions.appendChild(fullBtn);
        }
        const backBtn = this.textButton(this.message('sideReader.backToDetails'), 'citation-graph-tool-button');
        backBtn.addEventListener('click', () => {
            this.detailsCollapsed = false;
            this.closeEmbeddedSideReader();
        });
        actions.appendChild(backBtn);
        if (actions.childNodes.length) body.appendChild(actions);

        const mdView = this.element('div', 'citation-graph-side-md-view');
        const pdfView = this.element('div', 'citation-graph-side-pdf-view');
        pdfView.hidden = true;

        if (hasMarkdown) {
            appendRenderedMarkdown(mdView, payload.markdown, {
                resolveImageURL: payload.resolveImageURL,
            });
        }
        else if (payload?.meta?.abstractNote || node.abstract) {
            mdView.appendChild(this.element('p', 'citation-graph-abstract', payload?.meta?.abstractNote || node.abstract));
        }
        else if (!hasPDF) {
            mdView.appendChild(this.element('p', 'citation-graph-abstract is-empty', this.message('graph.abstractEmpty')));
        }

        body.append(mdView, pdfView);
        this.sideDrawer.replaceChildren(header, stackWrap, pdfToolbar, body);

        if (hasPDF) {
            const totalPages = Number(payload.pageCount);
            let renderToken = 0;

            const renderCurrentPage = async () => {
                const token = ++renderToken;
                pageLabel.textContent = this.message('sideReader.pageOf', {
                    page: entry.currentPage,
                    total: totalPages,
                });
                prevPageBtn.disabled = entry.currentPage <= 1;
                nextPageBtn.disabled = entry.currentPage >= totalPages;
                pdfView.replaceChildren(this.element('p', 'citation-graph-abstract is-empty', this.message('sideReader.loading')));
                try {
                    const rendered = await payload.renderPDFPage(Math.max(0, entry.currentPage - 1), {
                        scale: entry.zoomScale,
                    });
                    if (this.destroyed || token !== renderToken || this.activeSideStackID !== entry.id) return;
                    const src = typeof rendered === 'string' ? rendered : (rendered?.dataURL || rendered?.src || '');
                    if (!src) {
                        pdfView.replaceChildren(this.element('p', 'citation-graph-abstract is-empty', this.message('sideReader.loadError')));
                        return;
                    }
                    const img = this.element('img', 'citation-graph-side-pdf-img');
                    img.src = src;
                    img.alt = this.message('sideReader.pageOf', { page: entry.currentPage, total: totalPages });
                    pdfView.replaceChildren(img);
                }
                catch {
                    if (!this.destroyed && token === renderToken && this.activeSideStackID === entry.id) {
                        pdfView.replaceChildren(this.element('p', 'citation-graph-abstract is-empty', this.message('sideReader.loadError')));
                    }
                }
            };

            const setMode = mode => {
                const isPDF = mode === 'pdf';
                entry.mode = isPDF ? 'pdf' : 'dinhtree';
                mdModeBtn.setAttribute('aria-pressed', String(!isPDF));
                pdfModeBtn.setAttribute('aria-pressed', String(isPDF));
                mdView.hidden = isPDF;
                pdfView.hidden = !isPDF;
                pdfToolbar.hidden = !isPDF;
                if (isPDF && !pdfView.querySelector('img')) {
                    void renderCurrentPage();
                }
            };

            mdModeBtn.addEventListener('click', () => setMode('dinhtree'));
            pdfModeBtn.addEventListener('click', () => setMode('pdf'));
            prevPageBtn.addEventListener('click', () => {
                if (entry.currentPage > 1) {
                    entry.currentPage -= 1;
                    void renderCurrentPage();
                }
            });
            nextPageBtn.addEventListener('click', () => {
                if (entry.currentPage < totalPages) {
                    entry.currentPage += 1;
                    void renderCurrentPage();
                }
            });
            zoomOutBtn.addEventListener('click', () => {
                entry.zoomScale = Math.max(0.75, Number((entry.zoomScale - 0.25).toFixed(2)));
                void renderCurrentPage();
            });
            zoomInBtn.addEventListener('click', () => {
                entry.zoomScale = Math.min(2.5, Number((entry.zoomScale + 0.25).toFixed(2)));
                void renderCurrentPage();
            });

            setMode(entry.mode || (hasMarkdown ? 'dinhtree' : 'pdf'));
        }

        this.applySideDrawerLayout();
        if (entry.scrollTop > 0) {
            body.scrollTop = entry.scrollTop;
        }
    }

    closeEmbeddedSideReader({ skipResize = false } = {}) {
        this.saveActiveSideStackScroll();
        this.sideDrawerController = null;
        this.sideDrawerCleanup = null;
        this.sideDrawerOpen = false;
        this.sideDrawerNode = null;
        this.sideDrawerDockButtons = [];
        this.sideDrawerBodyEl = null;
        if (this.sideDrawer) {
            this.sideDrawer.hidden = true;
            this.sideDrawer.replaceChildren();
        }
        if (this.sideResizer) {
            this.sideResizer.hidden = true;
            this.sideResizer.classList?.remove('is-dragging');
        }
        this.content?.classList?.remove('has-side-drawer', 'is-side-left', 'is-side-right');
        if (this.details) {
            this.details.hidden = Boolean(this.detailsCollapsed);
        }
        if (this.toggleSideReaderButton) {
            this.toggleSideReaderButton.setAttribute('aria-pressed', 'false');
        }
        if (this.toggleDetailsButton) {
            this.toggleDetailsButton.setAttribute('aria-pressed', String(!this.detailsCollapsed));
        }
        if (!skipResize) {
            this.resize();
            this.requestFrame(() => {
                if (!this.destroyed) this.resize();
            });
        }
    }

    captureUIState() {
        return {
            layoutMode: this.layoutMode,
            filter: this.filter,
            graphFilters: { ...this.graphFilters },
            activeProviderFilter: this.activeProviderFilter,
            unresolvedOnly: this.unresolvedOnly,
            sharedOnly: this.sharedOnly,
            campsMode: this.campsMode,
            legendCollapsed: this.legendCollapsed,
            selectedNodeID: this.selectedNodeID,
            selectedItemID: this.selectedItemID,
            pinnedNodeIDs: [...this.pinnedNodeIDs],
            sideDrawerDock: this.sideDrawerDock,
            sideDrawerWidth: this.sideDrawerWidth,
        };
    }

    restoreUIState(state) {
        if (!state || typeof state !== 'object') return;
        if (state.layoutMode) this.layoutMode = state.layoutMode;
        if (state.filter) this.filter = state.filter;
        if (state.graphFilters) {
            this.graphFilters = {
                ...this.graphFilters,
                ...state.graphFilters,
                showReferences: state.graphFilters.showReferences !== false,
                showCitedBy: state.graphFilters.showCitedBy !== false,
                showCrossEdges: state.graphFilters.showCrossEdges !== false,
            };
        }
        if (state.activeProviderFilter) this.activeProviderFilter = state.activeProviderFilter;
        this.unresolvedOnly = Boolean(state.unresolvedOnly);
        this.sharedOnly = Boolean(state.sharedOnly);
        this.campsMode = Boolean(state.campsMode);
        this.campsButton?.setAttribute('aria-pressed', String(this.campsMode));
        if (state.selectedNodeID) this.selectedNodeID = state.selectedNodeID;
        if (state.selectedItemID !== undefined) this.selectedItemID = state.selectedItemID;
        if (Array.isArray(state.pinnedNodeIDs)) this.pinnedNodeIDs = new Set(state.pinnedNodeIDs);
        if (state.sideDrawerDock === 'left' || state.sideDrawerDock === 'right') {
            this.sideDrawerDock = state.sideDrawerDock;
        }
        if (Number.isFinite(Number(state.sideDrawerWidth)) && Number(state.sideDrawerWidth) >= 280) {
            this.sideDrawerWidth = Math.round(Number(state.sideDrawerWidth));
        }
    }

    openPaper(node) {
        if (!node || typeof this.onOpenPaper !== 'function') return;
        this.navigationError = '';
        this.renderStatus();
        Promise.resolve(this.onOpenPaper(node)).then(() => {
            this.navigationError = '';
            this.renderStatus();
        }).catch(error => {
            this.navigationError = this.message('graph.openFailed');
            try {
                this.onError?.(error);
            }
            catch {
                // Error reporting cannot make the graph view unusable.
            }
            this.renderStatus();
        });
    }

    openPaperPDF(node) {
        if (!node) return;
        const handler = typeof this.onOpenPDF === 'function' ? this.onOpenPDF : this.onOpenPaper;
        if (typeof handler !== 'function') return;
        this.navigationError = '';
        this.renderStatus();
        Promise.resolve(handler(node)).then(() => {
            this.navigationError = '';
            this.renderStatus();
        }).catch(error => {
            this.navigationError = this.message('graph.openFailed');
            try {
                this.onError?.(error);
            }
            catch {}
            this.renderStatus();
        });
    }

    resetView() {
        this.transform = { x: 0, y: 0, scale: 1 };
        const node = this.selectedNode();
        if (this.layoutMode !== 'force' && this.nodes.length > 8) {
            this.keepFocusedNodeCentered = false;
            this.fitViewportIfOverflowing({ centerBox: true });
        }
        else if (node) {
            this.keepFocusedNodeCentered = true;
            this.centerNode(node);
        }
        this.scheduleDraw();
    }

    zoomBy(factor, point = null) {
        this.keepFocusedNodeCentered = false;
        const nextScale = clamp(
            this.transform.scale * factor,
            MIN_SCALE,
            MAX_SCALE
        );
        const anchor = point || {
            x: (this.cssWidth || DEFAULT_WIDTH) / 2,
            y: (this.cssHeight || DEFAULT_HEIGHT) / 2,
        };
        const worldX = (anchor.x - this.transform.x) / this.transform.scale;
        const worldY = (anchor.y - this.transform.y) / this.transform.scale;
        this.transform.x = anchor.x - worldX * nextScale;
        this.transform.y = anchor.y - worldY * nextScale;
        this.transform.scale = nextScale;
        this.scheduleDraw();
    }

    centerNode(node) {
        if (!node
            || !Number.isFinite(node.x)
            || !Number.isFinite(node.y)) return;
        this.transform.x = (this.cssWidth || DEFAULT_WIDTH) / 2
            - node.x * this.transform.scale;
        this.transform.y = (this.cssHeight || DEFAULT_HEIGHT) / 2
            - node.y * this.transform.scale;
    }

    handleWheel(event) {
        event.preventDefault?.();
        const point = this.eventPoint(event);
        this.zoomBy(event.deltaY > 0 ? 0.9 : 1.1, point);
    }

    handlePointerDown(event) {
        this.keepFocusedNodeCentered = false;
        this.hideHoverDetails();
        const point = this.eventPoint(event);
        const node = this.hitTest(event);
        this.pointer = {
            id: event.pointerId,
            node,
            x: point.x,
            y: point.y,
            movedDistance: 0,
            shiftKey: Boolean(event.shiftKey),
            transformX: this.transform.x,
            transformY: this.transform.y,
        };
        this.canvas.setPointerCapture?.(event.pointerId);
        if (node) {
            this.focus(node.id, { center: false });
            node.fx = node.x;
            node.fy = node.y;
            this.simulation?.alphaTarget?.(0.28)?.restart?.();
        }
    }

    handlePointerMove(event) {
        if (!this.pointer) {
            const node = this.hitTest(event);
            const nextHoveredID = node?.id || null;
            if (nextHoveredID !== this.hoveredNodeID) {
                this.hoveredNodeID = nextHoveredID;
                this.scheduleDraw();
            }
            this.canvas.dataset.hover = node ? 'node' : '';
            this.showHoverDetails(node, this.eventPoint(event));
            return;
        }
        const point = this.eventPoint(event);
        const deltaX = point.x - this.pointer.x;
        const deltaY = point.y - this.pointer.y;
        this.pointer.movedDistance = Math.hypot(deltaX, deltaY);
        if (this.pointer.node) {
            this.pointer.node.fx = (
                point.x - this.transform.x
            ) / this.transform.scale;
            this.pointer.node.fy = (
                point.y - this.transform.y
            ) / this.transform.scale;
        }
        else {
            this.transform.x = this.pointer.transformX + deltaX;
            this.transform.y = this.pointer.transformY + deltaY;
        }
        this.scheduleDraw();
    }

    handlePointerUp(event) {
        if (!this.pointer) return;
        const node = this.pointer.node;
        const dist = this.pointer.movedDistance || 0;
        if (node) {
            if (this.pointer.shiftKey) {
                node.fx = null;
                node.fy = null;
                node.pinned = false;
                this.pinnedNodeIDs.delete(node.id);
            }
            else if (dist > 5) {
                node.pinned = true;
                node.fx = node.x;
                node.fy = node.y;
                this.pinnedNodeIDs.add(node.id);
            }
            else if (!node.pinned) {
                node.fx = null;
                node.fy = null;
            }
            this.simulation?.alphaTarget?.(0);
            if (this.resetLayoutButton) {
                this.resetLayoutButton.hidden = this.pinnedNodeIDs.size === 0;
            }
            this.scheduleDraw();
        }
        this.canvas.releasePointerCapture?.(event.pointerId);
        this.pointer = null;
    }

    resetLayout() {
        this.pinnedNodeIDs.clear();
        for (const node of this.nodes) {
            node.fx = null;
            node.fy = null;
            node.pinned = false;
        }
        if (this.resetLayoutButton) this.resetLayoutButton.hidden = true;
        this.startSimulation();
        this.scheduleDraw();
    }

    async handleExpandNode(node, button) {
        if (!node || typeof this.onExpandNode !== 'function') return;
        this.expandingNodeIDs.add(node.id);
        if (button) {
            button.disabled = true;
            button.textContent = this.message('graph.expandingNode');
        }
        try {
            await this.onExpandNode(node);
        }
        catch (error) {
            this.onError?.(error);
        }
        finally {
            this.expandingNodeIDs.delete(node.id);
            this.renderDetails();
        }
    }

    showHoverDetails(node, point) {
        if (!node) {
            this.hideHoverDetails();
            return;
        }
        this.hoverTitle.textContent = node.title || this.message('graph.untitled');
        this.hoverMeta.textContent = this.message('graph.hoverConnections', {
            references: node.outDegree || 0,
            citedBy: node.inDegree || 0,
        });
        this.hoverDetails.style.left = `${clamp(
            point.x + 12,
            8,
            Math.max(8, (this.cssWidth || DEFAULT_WIDTH) - 250)
        )}px`;
        this.hoverDetails.style.top = `${clamp(
            point.y + 12,
            8,
            Math.max(8, (this.cssHeight || DEFAULT_HEIGHT) - 90)
        )}px`;
        this.hoverDetails.hidden = false;
    }

    hideHoverDetails() {
        if (this.hoveredNodeID !== null) {
            this.hoveredNodeID = null;
            this.scheduleDraw();
        }
        if (this.hoverDetails) this.hoverDetails.hidden = true;
        if (this.canvas?.dataset) this.canvas.dataset.hover = '';
    }

    hitTest(event) {
        const point = this.eventPoint(event);
        const worldX = (point.x - this.transform.x) / this.transform.scale;
        const worldY = (point.y - this.transform.y) / this.transform.scale;
        return [...this.visibleNodes()].reverse().find(node => {
            const dx = node.x - worldX;
            const dy = node.y - worldY;
            const radius = nodeRadius(node) + 4 / this.transform.scale;
            return dx * dx + dy * dy <= radius * radius;
        }) || null;
    }

    eventPoint(event) {
        const bounds = this.canvas.getBoundingClientRect?.() || { left: 0, top: 0 };
        return {
            x: finite(event.clientX, 0) - finite(bounds.left, 0),
            y: finite(event.clientY, 0) - finite(bounds.top, 0),
        };
    }

    listen(target, type, listener, options) {
        if (!target?.addEventListener) return;
        target.addEventListener(type, listener, options);
        this.listeners.push(() => target.removeEventListener(
            type,
            listener,
            options
        ));
    }

    iconButton(action, icon, label) {
        const button = this.element('button', 'citation-graph-icon-button');
        button.type = 'button';
        button.dataset.action = action;
        button.title = label;
        button.setAttribute('aria-label', label);
        button.appendChild(createLucideIcon(this.document, icon, { size: 16 }));
        return button;
    }

    textButton(text, className) {
        const button = this.element('button', className, text);
        button.type = 'button';
        return button;
    }

    numberFilter(label, className) {
        const input = this.element(
            'input',
            `citation-graph-filter-input ${className}`
        );
        input.type = 'number';
        input.min = '0';
        input.max = '9999';
        input.inputMode = 'numeric';
        input.placeholder = label;
        input.setAttribute('aria-label', label);
        return input;
    }

    element(tagName, className = '', text = null) {
        const element = this.document.createElementNS(XHTML_NAMESPACE, tagName);
        if (className) element.className = className;
        if (text !== null && text !== undefined) element.textContent = text;
        return element;
    }

    message(key, variables) {
        return this.t(key, variables);
    }

    countMessage(kind, count) {
        const one = count === 1;
        const key = `graph.${kind}Count${one ? 'One' : 'Many'}`;
        return this.message(key, { count });
    }

    nodeForControl(control) {
        const nodeID = control?.dataset?.nodeId;
        if (nodeID) {
            const byID = this.nodeByID.get(nodeID);
            if (byID) return byID;
        }
        const itemID = control?.dataset?.itemId;
        return this.nodes.find(node => sameItemID(node.itemID, itemID)) || null;
    }

    prefersReducedMotion() {
        return this.motionQuery?.matches === true;
    }

    canvasTextColor() {
        if (this.ownerWindow.matchMedia?.('(prefers-color-scheme: dark)')?.matches) {
            return '#edf1f5';
        }
        const computed = this.ownerWindow.getComputedStyle?.(this.root)?.color;
        if (computed && computed !== 'CanvasText') return computed;
        return '#1e293b';
    }

    canvasHaloColor() {
        return this.ownerWindow.matchMedia?.('(prefers-color-scheme: dark)')?.matches
            ? 'rgba(24, 27, 32, 0.92)'
            : 'rgba(255, 255, 255, 0.92)';
    }

    canvasSurfaceColor() {
        return this.ownerWindow.matchMedia?.('(prefers-color-scheme: dark)')?.matches
            ? '#20242b'
            : '#ffffff';
    }
}

function createDefaultSimulation(nodes, edges, { width, height, layoutMode = 'gravity' }) {
    if (layoutMode === 'gravity' || layoutMode === 'columns') {
        const strengthFactor = layoutMode === 'gravity' ? 0.28 : 0.24;
        const linkStrength = layoutMode === 'gravity' ? 0.22 : 0.16;
        return forceSimulation(nodes)
            .randomSource(createCitationGraphRandom(nodes))
            .velocityDecay(0.32)
            .alphaDecay(0.025)
            .force('link', forceLink(edges).id(node => node.id).distance(125).strength(linkStrength))
            .force('x', forceX(node => finite(node.tx, width / 2)).strength(node => (
                node.pinned ? 0 : (node.role === 'seed' ? 0.45 : strengthFactor)
            )))
            .force('y', forceY(node => finite(node.ty, height / 2)).strength(node => (
                node.pinned ? 0 : (node.role === 'seed' ? 0.45 : strengthFactor)
            )))
            .force('charge', forceManyBody().strength(-48))
            .force('collision', forceCollide(node => nodeRadius(node) + 26).strength(0.92))
            .alpha(0.65)
            .restart();
    }
    if (layoutMode === 'timeline') {
        return forceSimulation(nodes)
            .randomSource(createCitationGraphRandom(nodes))
            .velocityDecay(0.32)
            .alphaDecay(0.025)
            .force('link', forceLink(edges).id(node => node.id).distance(130).strength(0.14))
            .force('x', forceX(node => finite(node.tx, width / 2)).strength(node => (node.pinned ? 0 : 0.48)))
            .force('y', forceY(node => finite(node.ty, height / 2)).strength(node => (node.pinned ? 0 : 0.28)))
            .force('charge', forceManyBody().strength(-24))
            .force('collision', forceCollide(node => nodeRadius(node) + 20).strength(0.9))
            .alpha(0.55)
            .restart();
    }
    return forceSimulation(nodes)
        .randomSource(createCitationGraphRandom(nodes))
        .velocityDecay(0.32)
        .alphaDecay(0.025)
        .force('link', forceLink(edges).id(node => node.id).distance(135).strength(0.32))
        .force('charge', forceManyBody().strength(-180))
        .force('center', forceCenter(width / 2, height / 2))
        .force('collision', forceCollide(node => nodeRadius(node) + 24))
        .alpha(0.8)
        .restart();
}

function normalizeEdges(edges, nodeByID) {
    const normalized = [];
    for (const edge of Array.isArray(edges) ? edges : []) {
        const sourceID = typeof edge?.source === 'object'
            ? edge.source.id
            : edge?.source;
        const targetID = typeof edge?.target === 'object'
            ? edge.target.id
            : edge?.target;
        const source = nodeByID.get(sourceID);
        const target = nodeByID.get(targetID);
        if (source && target && source !== target) {
            normalized.push({
                source,
                target,
                ...(edge?.crossEdge ? { crossEdge: true } : {}),
                ...(Array.isArray(edge?.sources) && edge.sources.length ? { sources: edge.sources } : {}),
            });
        }
    }
    return normalized;
}

function nodeRadius(node) {
    if (node?.role === 'seed') return 15;
    return Math.min(
        17,
        7 + Math.sqrt(Math.max(0, node?.citationCount || 0)) * 0.35
            + Math.sqrt(Math.max(0, node?.degree || 0)) * 1.3
    );
}

function truncateLabel(value) {
    const text = String(value || '').trim();
    return text.length > 48 ? `${text.slice(0, 47)}…` : text;
}

function warningCount(warnings, code) {
    return warnings.filter(warning => warning?.code === code).reduce(
        (total, warning) => total + (
            Number.isSafeInteger(warning.count) && warning.count > 0
                ? warning.count
                : 1
        ),
        0
    );
}

function finite(value, fallback) {
    return Number.isFinite(Number(value)) ? Number(value) : fallback;
}

function clamp(value, minimum, maximum) {
    return Math.max(minimum, Math.min(maximum, value));
}

function sameItemID(left, right) {
    return left !== null
        && left !== undefined
        && right !== null
        && right !== undefined
        && String(left) === String(right);
}
