import { createRuntimeAbortController } from '../platform/abort-controller.js';
import { createLocalization } from '../i18n/localization.js';
import { scopeCitationGraphSnapshot } from '../citations/citation-graph-scope.js';
import {
    createSeedsKey,
    parseWorkspaceJSON,
} from '../cache/citation-graph-workspace-store.js';
import { createCitationGraphView } from './citation-graph-window.js';
import { LENIN_ICON_DATA_URI } from '../icons/lenin-icon.js';

const XHTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
const TAB_TYPE = 'dinhtree';
const GRAPH_TAB_ICON = 'dinhtree-graph';
const GRAPH_TAB_ICON_STYLE_ID = 'dinhtree-graph-tab-icon-style';
const GRAPH_CONTEXT_PANE_STYLE_ID = 'dinhtree-graph-context-pane-style';
export const GRAPH_TAB_SELECTED_ATTRIBUTE = 'dinhtree-graph-tab-selected';

const CONTEXT_PANE_CSS = `
:root[${GRAPH_TAB_SELECTED_ATTRIBUTE}] #zotero-context-splitter,
:root[${GRAPH_TAB_SELECTED_ATTRIBUTE}] #zotero-context-splitter-stacked,
:root[${GRAPH_TAB_SELECTED_ATTRIBUTE}] #zotero-context-pane {
    display: none !important;
}
`;

export class CitationGraphTabPresenter {
    constructor({
        zotero,
        rootURI = '',
        graph,
        library,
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
        bookFetchers = null,
        workspaceStore = null,
        onSaveToCollection = null,
        onListCollections = null,
        onSaveWorkspaceSummaryToObsidian = null,
        onFindFullText = null,
        customActionsRules = null,
        getPreferredCustomRuleID = null,
        onRunCustomAction = null,
        includeCitedBy = false,
        includeExternal = false,
        getLibraryName = libraryID => String(libraryID),
        createView = createCitationGraphView,
        createAbortController = createRuntimeAbortController,
        createPopOutWindow = null,
        localization = createLocalization(),
    }) {
        if (typeof graph?.getLibraryGraph !== 'function') {
            throw new TypeError('A citation graph service is required');
        }
        if (typeof library?.openPaper !== 'function') {
            throw new TypeError('A citation library adapter is required');
        }
        this.zotero = zotero;
        this.rootURI = String(rootURI || '');
        this.graph = graph;
        this.library = library;
        this.onOpenPaper = typeof onOpenPaper === 'function'
            ? onOpenPaper
            : node => this.library.openPaper(node);
        this.onOpenPDF = typeof onOpenPDF === 'function'
            ? onOpenPDF
            : node => this.library.openPaper(node);
        this.onOpenBeside = typeof onOpenBeside === 'function' ? onOpenBeside : null;
        this.onLoadSideReader = typeof onLoadSideReader === 'function' ? onLoadSideReader : null;
        this.onImportPaper = typeof onImportPaper === 'function' ? onImportPaper : null;
        this.onFetchBook = typeof onFetchBook === 'function' ? onFetchBook : null;
        this.onExportLitMap = typeof onExportLitMap === 'function' ? onExportLitMap : null;
        this.onExportCanvas = typeof onExportCanvas === 'function' ? onExportCanvas : null;
        this.onOpenObsidianFile = typeof onOpenObsidianFile === 'function' ? onOpenObsidianFile : null;
        this.onSendToDinhBatch = typeof onSendToDinhBatch === 'function' ? onSendToDinhBatch : null;
        this.agentService = agentService || null;
        this.researchTools = researchTools || null;
        this.onGetCitationContexts = typeof onGetCitationContexts === 'function' ? onGetCitationContexts : null;
        this.onOpenInObsidian = typeof onOpenInObsidian === 'function' ? onOpenInObsidian : null;
        this.resolveObsidianPathForNode = typeof resolveObsidianPathForNode === 'function'
            ? resolveObsidianPathForNode
            : null;
        this.bookFetchers = bookFetchers || null;
        this.workspaceStore = workspaceStore || null;
        this.onSaveToCollection = typeof onSaveToCollection === 'function' ? onSaveToCollection : null;
        this.onListCollections = typeof onListCollections === 'function' ? onListCollections : null;
        this.onSaveWorkspaceSummaryToObsidian = typeof onSaveWorkspaceSummaryToObsidian === 'function'
            ? onSaveWorkspaceSummaryToObsidian
            : null;
        this.onFindFullText = typeof onFindFullText === 'function' ? onFindFullText : null;
        this.customActionsRules = customActionsRules || null;
        this.getPreferredCustomRuleID = typeof getPreferredCustomRuleID === 'function'
            ? getPreferredCustomRuleID
            : null;
        this.onRunCustomAction = typeof onRunCustomAction === 'function' ? onRunCustomAction : null;
        this.includeCitedBy = Boolean(includeCitedBy);
        this.includeExternal = Boolean(includeExternal);
        this.getLibraryName = getLibraryName;
        this.createView = createView;
        this.createAbortController = createAbortController;
        this.createPopOutWindow = createPopOutWindow;
        this.localization = localization;
        this.sessions = new Map();
        this.activeSessionID = null;
        this.cachedLibraryPapers = null;
        this.contextPaneWindows = new Set();
        this.tabNotifierID = null;
        this.observeTabSelection();
    }

    get presentation() {
        return this.sessions.get(this.activeSessionID) || [...this.sessions.values()][0] || null;
    }

    open({
        libraryID,
        focusItemID,
        sourceItemID = focusItemID,
        forceRefresh = false,
        forceNew = false,
    } = {}) {
        const owner = this.zotero.getMainWindow?.();
        const tabs = owner?.Zotero_Tabs;
        if (!owner?.document?.createElementNS || !tabs?.add || !tabs?.select) {
            throw new Error(this.message('error.tabManagerUnavailable'));
        }
        this.ensureTabIconStyle(owner.document);
        this.ensureContextPaneStyle(owner);

        const baseKey = focusItemID !== null && focusItemID !== undefined
            ? `item:${focusItemID}`
            : `lib:${libraryID}`;
        const existing = !forceNew ? this.sessions.get(baseKey) : null;
        if (existing && !existing.closed) {
            this.activeSessionID = existing.sessionID;
            if (existing.poppedWindow && !existing.poppedWindow.closed) {
                existing.poppedWindow.focus?.();
                if (forceRefresh) {
                    existing.refreshPromise = this.refresh(existing, { forceRefresh: true });
                }
                return existing;
            }
            if (existing.tabID && tabs.select) {
                tabs.select(existing.tabID);
                existing.view?.resize?.();
                if (forceRefresh) {
                    existing.refreshPromise = this.refresh(existing, { forceRefresh: true });
                }
                return existing;
            }
        }

        const sessionID = !forceNew || !this.sessions.has(baseKey)
            ? baseKey
            : `${baseKey}:${Date.now()}`;
        const libraryName = this.safeLibraryName(libraryID);
        this.cachedLibraryPapers = null;

        const session = {
            sessionID,
            owner,
            tabs,
            tabID: null,
            poppedWindow: null,
            view: null,
            libraryID,
            focusItemID,
            sourceItemID,
            seedItemIDs: focusItemID !== null && focusItemID !== undefined ? [focusItemID] : [],
            seedPapers: [],
            libraryName,
            controller: null,
            refreshPromise: null,
            snapshot: null,
            closed: false,
            dockingTransition: false,
        };
        this.sessions.set(sessionID, session);
        this.activeSessionID = sessionID;

        this.mountInTab(session, owner.document);
        this.update(session, loadingSnapshot(session));
        const seedsKey = createSeedsKey(session.seedItemIDs, session.seedPapers);
        session.refreshPromise = this.openOrRefresh(session, seedsKey, { forceRefresh });
        return session;
    }

    async openOrRefresh(session, seedsKey, { forceRefresh = false } = {}) {
        if (!forceRefresh && this.workspaceStore) {
            try {
                const cached = await this.workspaceStore.findBySeedsKey(seedsKey);
                if (cached?.snapshot?.nodes?.length && this.isLive(session)) {
                    if (cached.uiState) session.view?.restoreUIState?.(cached.uiState);
                    this.update(session, {
                        ...cached.snapshot,
                        cachedWorkspaceAt: cached.savedAt,
                    });
                    return session.snapshot;
                }
            }
            catch {}
        }
        return this.refresh(session, { forceRefresh });
    }

    mountInTab(session, targetDocument, initialState = null) {
        const tabs = session.tabs;
        const view = this.createConfiguredView(session, targetDocument, { isPoppedOut: false });
        session.view = view;
        if (initialState?.snapshot) {
            view.restoreUIState?.(initialState);
            view.render(initialState.snapshot);
        }
        const title = this.tabTitleFor(session);
        const result = tabs.add({
            type: TAB_TYPE,
            title,
            data: {
                kind: 'citation-graph',
                graphSessionID: session.sessionID,
                icon: GRAPH_TAB_ICON,
            },
            select: true,
            preventJumpback: true,
            onClose: () => {
                if (session.dockingTransition) return;
                this.closeSession(session.sessionID);
            },
        });
        session.tabID = result.id;
        view.root.style.height = '100%';
        view.root.style.width = '100%';
        result.container.appendChild(view.root);
        result.container.onTabSelectionChanged = selected => {
            if (selected) {
                this.activeSessionID = session.sessionID;
                view.resize?.();
            }
            this.syncContextPane(session.owner);
        };
        this.syncContextPane(session.owner);
        view.resize?.();
    }

    async togglePopOut(session) {
        if (!session || session.closed) return null;
        if (session.poppedWindow && !session.poppedWindow.closed) {
            return this.dockBackToTab(session);
        }
        return this.popOutToWindow(session);
    }

    popOutToWindow(session) {
        const snapshot = session.snapshot;
        const uiState = session.view?.captureUIState?.() || null;
        const customPopOut = typeof this.createPopOutWindow === 'function';
        let popWin = null;
        let mounted = false;

        const finishMount = (readyWindow = null) => {
            const targetWin = readyWindow || popWin;
            if (!targetWin || mounted || session.closed || targetWin.closed) return;
            const doc = targetWin.document;
            if (!doc?.createElementNS || !doc?.body) return;
            mounted = true;
            try {
                const title = this.tabTitleFor(session);
                doc.title = title;
                if (doc.head) {
                    const hasStyle = Boolean(doc.getElementById?.('dinhtree-graph-popout-style'));
                    if (!hasStyle) {
                        const meta = doc.createElementNS(XHTML_NAMESPACE, 'meta');
                        meta.setAttribute('name', 'color-scheme');
                        meta.setAttribute('content', 'light dark');
                        doc.head.appendChild(meta);

                        for (const href of [
                            'chrome://global/skin/global.css',
                            'chrome://zotero-platform/content/zotero.css',
                        ]) {
                            const link = doc.createElementNS(XHTML_NAMESPACE, 'link');
                            link.setAttribute('rel', 'stylesheet');
                            link.setAttribute('href', href);
                            doc.head.appendChild(link);
                        }

                        const style = doc.createElementNS(XHTML_NAMESPACE, 'style');
                        style.setAttribute('id', 'dinhtree-graph-popout-style');
                        style.textContent = [
                            ':root { color-scheme: light dark; }',
                            'html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: Canvas; }',
                            '@media (prefers-color-scheme: dark) { html, body { background: #14171c; } }',
                        ].join('\n');
                        doc.head.appendChild(style);
                    }
                }
                const root = doc.documentElement;
                if (root?.style) {
                    root.style.height = '100%';
                    root.style.margin = '0';
                }
                const body = doc.body;
                if (body?.style) {
                    body.style.height = '100%';
                    body.style.width = '100%';
                    body.style.margin = '0';
                    body.style.overflow = 'hidden';
                }
                const oldView = session.view;
                const oldTabID = session.tabID;
                const view = this.createConfiguredView(session, doc, { isPoppedOut: true });
                view.root.style.height = '100%';
                view.root.style.width = '100%';
                if (body.replaceChildren) {
                    body.replaceChildren(view.root);
                }
                else {
                    body.appendChild(view.root);
                }

                session.dockingTransition = true;
                session.poppedWindow = targetWin;
                session.view = view;
                session.tabID = null;
                try {
                    if (oldTabID) session.tabs?.close?.(oldTabID);
                }
                finally {
                    session.dockingTransition = false;
                }
                oldView?.destroy?.();
                if (uiState) view.restoreUIState?.(uiState);
                if (snapshot) view.render(snapshot);
                view.resize?.();
                const scheduleResize = targetWin.setTimeout || setTimeout;
                scheduleResize(() => session.view?.resize?.(), 80);
                targetWin.addEventListener?.('resize', () => session.view?.resize?.());
                targetWin.addEventListener?.('unload', () => {
                    if (!session.dockingTransition && session.poppedWindow === targetWin) {
                        session.poppedWindow = null;
                        this.closeSession(session.sessionID);
                    }
                }, { once: true });
                targetWin.focus?.();
            }
            catch (error) {
                this.zotero.logError?.(error);
                session.dockingTransition = false;
            }
        };

        if (customPopOut) {
            popWin = this.createPopOutWindow(session);
        }
        else {
            const features = 'resizable=yes,centerscreen,dialog=no,width=1280,height=840';
            const windowName = `dinhtree-graph-${session.sessionID}`;
            if (typeof session.owner?.openDialog === 'function') {
                popWin = session.owner.openDialog('about:blank', windowName, features);
            }
            else if (typeof session.owner?.open === 'function') {
                popWin = session.owner.open('about:blank', windowName, features);
            }
        }
        if (!popWin) {
            return null;
        }

        try {
            const doc = popWin.document;
            if (customPopOut && Boolean(doc?.body)) {
                finishMount(popWin);
            }
            else {
                popWin.addEventListener?.('DOMContentLoaded', () => finishMount(popWin), { once: true });
                popWin.addEventListener?.('load', () => finishMount(popWin), { once: true });
                if (doc?.readyState === 'complete' && doc?.body) {
                    const schedule = session.owner?.setTimeout || setTimeout;
                    schedule(() => finishMount(popWin), 50);
                }
            }
            return popWin;
        }
        catch (error) {
            this.zotero.logError?.(error);
            session.dockingTransition = false;
            return null;
        }
    }

    dockBackToTab(session) {
        const popWin = session.poppedWindow;
        const snapshot = session.snapshot;
        const uiState = session.view?.captureUIState?.() || null;
        const oldView = session.view;
        session.dockingTransition = true;
        session.poppedWindow = null;
        try {
            this.mountInTab(session, session.owner.document, { ...uiState, snapshot });
            oldView?.destroy?.();
            popWin?.close?.();
        }
        finally {
            session.dockingTransition = false;
        }
        this.syncContextPane(session.owner);
        return session;
    }

    createConfiguredView(session, document, { isPoppedOut = false } = {}) {
        return this.createView({
            document,
            localization: this.localization,
            isPoppedOut,
            bookFetchers: typeof this.bookFetchers === 'function'
                ? this.bookFetchers()
                : this.bookFetchers,
            onTogglePopOut: () => this.togglePopOut(session),
            onRefresh: () => {
                if (!this.isLive(session)) return;
                const seedTotal = (session.seedItemIDs?.length || 0) + (session.seedPapers?.length || 0);
                session.refreshPromise = seedTotal > 1
                    ? this.refreshMultiSeed(session, { forceRefresh: true })
                    : this.refresh(session, { forceRefresh: true });
            },
            onOpenPaper: node => this.onOpenPaper(node),
            onOpenPDF: node => this.onOpenPDF(node),
            onOpenBeside: this.onOpenBeside ? node => this.onOpenBeside(node) : null,
            onLoadSideReader: this.onLoadSideReader,
            onImportPaper: this.onImportPaper
                ? (node, options = {}) => this.onImportPaper(node, {
                    libraryID: session.libraryID,
                    sourceItemID: session.sourceItemID,
                    ...options,
                })
                : null,
            onFetchBook: this.onFetchBook
                ? (provider, node, options = {}) => this.onFetchBook(provider, node, {
                    libraryID: session.libraryID,
                    sourceItemID: session.sourceItemID,
                    ...options,
                })
                : null,
            onExportLitMap: this.onExportLitMap
                ? payload => this.onExportLitMap({ ...payload, ownerWindow: session.poppedWindow || session.owner })
                : null,
            onExportCanvas: this.onExportCanvas
                ? payload => this.onExportCanvas({ ...payload, ownerWindow: session.poppedWindow || session.owner })
                : null,
            onOpenObsidianFile: this.onOpenObsidianFile
                ? payload => this.onOpenObsidianFile(payload)
                : null,
            onSendToDinhBatch: this.onSendToDinhBatch
                ? payload => this.onSendToDinhBatch(payload)
                : null,
            agentService: this.agentService,
            researchTools: this.researchTools,
            onGetCitationContexts: this.onGetCitationContexts
                ? (node, activeSeeds) => this.onGetCitationContexts(node, activeSeeds, session)
                : null,
            onOpenInObsidian: this.onOpenInObsidian
                ? node => this.onOpenInObsidian(node)
                : null,
            resolveObsidianPathForNode: this.resolveObsidianPathForNode
                ? node => this.resolveObsidianPathForNode(node)
                : null,
            onSearchLibraryPapers: async query => {
                if (!this.cachedLibraryPapers && typeof this.library?.listPapers === 'function') {
                    this.cachedLibraryPapers = await this.library.listPapers(session.libraryID);
                }
                const list = Array.isArray(this.cachedLibraryPapers)
                    ? this.cachedLibraryPapers
                    : (session.snapshot?.nodes?.filter(n => !n.external) || []);
                const q = String(query || '').trim().toLocaleLowerCase();
                return list.filter(p => (
                    !q
                    || String(p.title || '').toLocaleLowerCase().includes(q)
                    || (Array.isArray(p.authors) && p.authors.join(' ').toLocaleLowerCase().includes(q))
                    || String(p.year || '').includes(q)
                )).slice(0, 15);
            },
            onAddSeed: node => this.addSeed(session, node),
            onRemoveSeed: node => this.removeSeed(session, node),
            onExpandNode: node => this.expandNode(session, node),
            onSaveToCollection: this.onSaveToCollection
                ? opts => this.onSaveToCollection({
                    ...opts,
                    libraryID: session.libraryID,
                    onImportPaper: this.onImportPaper
                        ? (node, impOpts = {}) => this.onImportPaper(node, {
                            libraryID: session.libraryID,
                            sourceItemID: session.sourceItemID,
                            skipAutoFindFullText: true,
                            ...impOpts,
                        })
                        : null,
                })
                : null,
            onListCollections: this.onListCollections
                ? () => this.onListCollections(session.libraryID)
                : null,
            onSaveWorkspace: this.workspaceStore
                ? opts => this.saveNamedWorkspace(session, opts)
                : null,
            onListWorkspaces: this.workspaceStore
                ? () => this.workspaceStore.listWorkspaces({ includeAuto: true })
                : null,
            onLoadWorkspace: this.workspaceStore
                ? id => this.loadWorkspaceIntoSession(session, id)
                : null,
            onDeleteWorkspace: this.workspaceStore
                ? id => this.workspaceStore.deleteWorkspace(id)
                : null,
            onImportWorkspaceJSON: this.workspaceStore
                ? text => this.importWorkspaceJSONIntoSession(session, text)
                : null,
            onFindFullText: this.onFindFullText,
            customActionsRules: this.customActionsRules,
            preferredCustomRuleID: this.getPreferredCustomRuleID ? this.getPreferredCustomRuleID() : '',
            onRunCustomAction: this.onRunCustomAction,
            onError: error => this.zotero.logError?.(error),
        });
    }

    async refresh(session, { forceRefresh = false } = {}) {
        if (!this.isLive(session)) return null;
        session.controller?.abort?.();
        const controller = this.createAbortController();
        session.controller = controller;
        let initialRendered = false;
        const pending = [];
        try {
            const operation = await this.graph.getLibraryGraph({
                libraryID: session.libraryID,
                focusItemID: session.focusItemID,
                forceRefresh,
                signal: controller.signal,
                onProgress: snapshot => {
                    const scoped = scopeCitationGraphSnapshot(
                        snapshot,
                        session.focusItemID,
                        {
                            includeCitedBy: this.includeCitedBy,
                            includeExternal: this.includeExternal,
                        }
                    );
                    if (!initialRendered) pending.push(scoped);
                    else if (this.isCurrentRequest(session, controller)) {
                        this.update(session, scoped);
                    }
                },
            });
            if (!this.isCurrentRequest(session, controller)) return null;
            this.update(
                session,
                scopeCitationGraphSnapshot(operation.snapshot, session.focusItemID, {
                    includeCitedBy: this.includeCitedBy,
                    includeExternal: this.includeExternal,
                })
            );
            initialRendered = true;
            for (const snapshot of pending) {
                if (!this.isCurrentRequest(session, controller)) return null;
                this.update(session, snapshot);
            }
            const finalSnapshot = await operation.completion;
            if (!this.isCurrentRequest(session, controller)) return null;
            const scoped = scopeCitationGraphSnapshot(finalSnapshot, session.focusItemID, {
                includeCitedBy: this.includeCitedBy,
                includeExternal: this.includeExternal,
            });
            this.update(session, scoped);
            if (this.workspaceStore && scoped?.nodes?.length) {
                void this.workspaceStore.saveWorkspace({
                    libraryID: session.libraryID,
                    seedItemIDs: session.seedItemIDs,
                    seedPapers: session.seedPapers,
                    snapshot: scoped,
                    uiState: session.view?.captureUIState?.() || {},
                    auto: true,
                }).catch(() => {});
            }
            return scoped;
        }
        catch (error) {
            if (controller.signal?.aborted || error?.name === 'AbortError') return null;
            this.zotero.logError?.(error);
            if (this.isCurrentRequest(session, controller)) {
                this.update(session, {
                    ...emptySnapshot(session),
                    status: 'error',
                    error: this.message('graph.loadFailed'),
                });
            }
            return null;
        }
        finally {
            if (session.controller === controller) session.controller = null;
        }
    }

    async addSeed(session, node) {
        if (!this.isLive(session) || !node) return null;
        if (node.itemID !== null && node.itemID !== undefined && !node.external) {
            if (!session.seedItemIDs.some(id => String(id) === String(node.itemID))) {
                session.seedItemIDs.push(node.itemID);
            }
        }
        else if (!session.seedPapers.some(p => p.id === node.id)) {
            session.seedPapers.push(node);
        }
        return this.refreshMultiSeed(session);
    }

    async removeSeed(session, node) {
        if (!this.isLive(session) || !node) return null;
        const total = session.seedItemIDs.length + session.seedPapers.length;
        if (total <= 1) return null;
        if (node.itemID !== null && node.itemID !== undefined && !node.external) {
            session.seedItemIDs = session.seedItemIDs.filter(id => String(id) !== String(node.itemID));
        }
        else {
            session.seedPapers = session.seedPapers.filter(p => p.id !== node.id);
        }
        return this.refreshMultiSeed(session);
    }

    async refreshMultiSeed(session, { forceRefresh = false } = {}) {
        if (!this.isLive(session) || typeof this.graph.getMultiSeedGraph !== 'function') {
            return this.refresh(session, { forceRefresh });
        }
        const seedsKey = createSeedsKey(session.seedItemIDs, session.seedPapers);
        if (!forceRefresh && this.workspaceStore) {
            try {
                const cached = await this.workspaceStore.findBySeedsKey(seedsKey);
                if (cached?.snapshot?.nodes?.length && this.isLive(session)) {
                    if (cached.uiState) session.view?.restoreUIState?.(cached.uiState);
                    this.update(session, {
                        ...cached.snapshot,
                        cachedWorkspaceAt: cached.savedAt,
                    });
                    return session.snapshot;
                }
            }
            catch {}
        }
        session.controller?.abort?.();
        const controller = this.createAbortController();
        session.controller = controller;
        try {
            const operation = await this.graph.getMultiSeedGraph({
                libraryID: session.libraryID,
                seedItemIDs: session.seedItemIDs,
                seedPapers: session.seedPapers,
                forceRefresh,
                signal: controller.signal,
                onProgress: snapshot => {
                    if (this.isCurrentRequest(session, controller)) {
                        this.update(session, scopeCitationGraphSnapshot(snapshot, session.focusItemID, {
                            includeCitedBy: this.includeCitedBy,
                            includeExternal: this.includeExternal,
                            seedNodeIDs: snapshot.seedNodeIDs || [],
                        }));
                    }
                },
            });
            if (!this.isCurrentRequest(session, controller)) return null;
            this.update(session, scopeCitationGraphSnapshot(operation.snapshot, session.focusItemID, {
                includeCitedBy: this.includeCitedBy,
                includeExternal: this.includeExternal,
                seedNodeIDs: operation.snapshot.seedNodeIDs || [],
            }));
            const final = await operation.completion;
            if (!this.isCurrentRequest(session, controller)) return null;
            const scoped = scopeCitationGraphSnapshot(final, session.focusItemID, {
                includeCitedBy: this.includeCitedBy,
                includeExternal: this.includeExternal,
                seedNodeIDs: final.seedNodeIDs || [],
            });
            this.update(session, scoped);
            if (this.workspaceStore && scoped?.nodes?.length) {
                void this.workspaceStore.saveWorkspace({
                    libraryID: session.libraryID,
                    seedItemIDs: session.seedItemIDs,
                    seedPapers: session.seedPapers,
                    snapshot: scoped,
                    uiState: session.view?.captureUIState?.() || {},
                    auto: true,
                }).catch(() => {});
            }
            return scoped;
        }
        catch (error) {
            if (controller.signal?.aborted || error?.name === 'AbortError') return null;
            this.zotero.logError?.(error);
            return null;
        }
        finally {
            if (session.controller === controller) session.controller = null;
        }
    }

    async saveNamedWorkspace(session, { name = '', exportToObsidian = true, uiState = null } = {}) {
        if (!this.isLive(session) || !this.workspaceStore || !session.snapshot) return null;
        const saved = await this.workspaceStore.saveWorkspace({
            name,
            libraryID: session.libraryID,
            seedItemIDs: session.seedItemIDs,
            seedPapers: session.seedPapers,
            snapshot: session.snapshot,
            uiState: uiState || session.view?.captureUIState?.() || {},
            auto: false,
        });
        if (saved && exportToObsidian && typeof this.onSaveWorkspaceSummaryToObsidian === 'function') {
            try {
                const obsidianPath = await this.onSaveWorkspaceSummaryToObsidian(saved);
                if (obsidianPath) {
                    saved.obsidianPath = obsidianPath;
                }
            }
            catch (error) {
                this.zotero.logError?.(error);
            }
        }
        return saved;
    }

    async loadWorkspaceIntoSession(session, id) {
        if (!this.isLive(session) || !this.workspaceStore || !id) return null;
        const ws = await this.workspaceStore.loadWorkspace(id);
        if (!ws?.snapshot) return null;
        return this.applyWorkspaceToSession(session, ws);
    }

    async importWorkspaceJSONIntoSession(session, text) {
        if (!this.isLive(session) || !this.workspaceStore) return null;
        const parsed = parseWorkspaceJSON(text);
        const saved = await this.workspaceStore.saveWorkspace({
            ...parsed,
            id: '',
            auto: false,
        });
        return this.applyWorkspaceToSession(session, saved || parsed);
    }

    applyWorkspaceToSession(session, ws) {
        if (!this.isLive(session) || !ws?.snapshot) return null;
        if (ws.libraryID !== null && ws.libraryID !== undefined) session.libraryID = ws.libraryID;
        if (Array.isArray(ws.seedItemIDs)) session.seedItemIDs = [...ws.seedItemIDs];
        if (Array.isArray(ws.seedPapers)) session.seedPapers = [...ws.seedPapers];
        if (ws.seedItemIDs?.length) session.focusItemID = ws.seedItemIDs[0];
        if (ws.uiState) session.view?.restoreUIState?.(ws.uiState);
        this.update(session, {
            ...ws.snapshot,
            cachedWorkspaceAt: ws.savedAt,
        });
        return session.snapshot;
    }

    async expandNode(session, node) {
        if (!this.isLive(session) || !node || typeof this.graph.expandNode !== 'function') return null;
        const base = session.snapshot;
        if (!base) return null;
        try {
            const expanded = await this.graph.expandNode(node, base);
            if (!this.isLive(session)) return null;
            this.update(session, expanded);
            return expanded;
        }
        catch (error) {
            this.zotero.logError?.(error);
            return null;
        }
    }

    update(session, snapshot) {
        if (!this.isLive(session)) return;
        session.snapshot = {
            ...snapshot,
            libraryID: session.libraryID,
            libraryName: session.libraryName,
            selectedItemID: session.focusItemID,
        };
        session.view?.render(session.snapshot);
        const title = this.tabTitleFor(session);
        if (session.tabID) session.tabs?.rename?.(session.tabID, title);
        if (session.poppedWindow && !session.poppedWindow.closed && session.poppedWindow.document) {
            session.poppedWindow.document.title = title;
        }
    }

    tabTitleFor(session) {
        const nodes = session.snapshot?.nodes || [];
        const focus = nodes.find(n => n.isSeed) || nodes[0];
        const short = focus?.title ? String(focus.title).slice(0, 32) : '';
        return short ? `Graph: ${short}` : this.message('graph.modalTitle');
    }

    closeForWindow(window) {
        for (const session of [...this.sessions.values()]) {
            if (session.owner === window) {
                this.closeSession(session.sessionID);
            }
        }
        this.contextPaneWindows.delete(window);
    }

    // Persistent Graph tabs intentionally stay open when switching or closing individual paper tabs!
    closeForItem() {}

    close(sessionID = null) {
        if (sessionID) {
            this.closeSession(sessionID);
            return;
        }
        for (const id of [...this.sessions.keys()]) {
            this.closeSession(id);
        }
    }

    closeSession(sessionID) {
        const session = this.sessions.get(sessionID);
        if (!session || session.closed) return;
        session.closed = true;
        this.sessions.delete(sessionID);
        session.controller?.abort?.();
        session.controller = null;
        const view = session.view;
        session.view = null;
        view?.destroy?.();
        if (session.poppedWindow && !session.poppedWindow.closed) {
            try { session.poppedWindow.close(); } catch {}
        }
        session.poppedWindow = null;
        if (session.tabID) {
            const tid = session.tabID;
            session.tabID = null;
            session.dockingTransition = true;
            try { session.tabs?.close?.(tid); } catch {}
            finally { session.dockingTransition = false; }
        }
        if (this.activeSessionID === sessionID) {
            this.activeSessionID = [...this.sessions.keys()][0] || null;
        }
        this.syncContextPane(session.owner);
    }

    dispose() {
        if (this.tabNotifierID && this.zotero?.Notifier?.unregisterObserver) {
            try { this.zotero.Notifier.unregisterObserver(this.tabNotifierID); } catch {}
            this.tabNotifierID = null;
        }
        this.close();
        for (const win of this.contextPaneWindows) {
            win?.document?.documentElement?.removeAttribute?.(GRAPH_TAB_SELECTED_ATTRIBUTE);
        }
        this.contextPaneWindows.clear();
    }

    isLive(session) {
        return Boolean(session && !session.closed && this.sessions.get(session.sessionID) === session);
    }

    isCurrentRequest(session, controller) {
        return this.isLive(session) && session.controller === controller && !controller.signal?.aborted;
    }

    safeLibraryName(libraryID) {
        try {
            return String(this.getLibraryName(libraryID) || '').trim() || this.message('graph.title');
        }
        catch {
            return this.message('graph.title');
        }
    }

    message(key, variables) {
        return this.localization.t(key, variables);
    }

    ensureTabIconStyle(document) {
        if (!document?.head || document.getElementById?.(GRAPH_TAB_ICON_STYLE_ID)) return;
        const style = document.createElementNS(XHTML_NAMESPACE, 'style');
        style.id = GRAPH_TAB_ICON_STYLE_ID;
        style.textContent = `.tab-icon[data-tab-icon="${GRAPH_TAB_ICON}"] { background-image: url("${LENIN_ICON_DATA_URI}"); background-size: 16px 16px; background-repeat: no-repeat; background-position: center; }`;
        document.head.appendChild(style);
    }

    ensureContextPaneStyle(owner) {
        const doc = owner?.document;
        if (!doc?.head || doc.getElementById?.(GRAPH_CONTEXT_PANE_STYLE_ID)) return;
        const style = doc.createElementNS(XHTML_NAMESPACE, 'style');
        style.id = GRAPH_CONTEXT_PANE_STYLE_ID;
        style.textContent = CONTEXT_PANE_CSS;
        doc.head.appendChild(style);
        this.contextPaneWindows.add(owner);
    }

    observeTabSelection() {
        if (!this.zotero?.Notifier?.registerObserver) return;
        this.tabNotifierID = this.zotero.Notifier.registerObserver({
            notify: event => {
                if (event !== 'select') return;
                const owner = this.zotero.getMainWindow?.();
                if (owner) this.syncContextPane(owner);
            },
        }, ['tab']);
    }

    syncContextPane(owner) {
        const root = owner?.document?.documentElement;
        const tabs = owner?.Zotero_Tabs;
        if (!root || !tabs) return;
        const selected = tabs.selectedID;
        const isGraphSelected = [...this.sessions.values()].some(s => s.tabID === selected && s.owner === owner);
        if (isGraphSelected) root.setAttribute?.(GRAPH_TAB_SELECTED_ATTRIBUTE, 'true');
        else root.removeAttribute?.(GRAPH_TAB_SELECTED_ATTRIBUTE);
    }
}

function emptySnapshot(session) {
    return {
        libraryID: session.libraryID,
        libraryName: session.libraryName,
        nodes: [],
        edges: [],
        selectedItemID: session.focusItemID,
        status: 'error',
        progress: { completed: 0, total: 0, failed: 0 },
        warnings: [],
        fetchedAt: null,
    };
}

function loadingSnapshot(session) {
    return {
        ...emptySnapshot(session),
        status: 'loading',
        error: null,
    };
}
