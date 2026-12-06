import { createLucideIcon, LUCIDE_ICONS } from '../icons/lucide-icon.js';
import { createRuntimeAbortController } from '../platform/abort-controller.js';
import { createAnchoredPopup } from '../editor/anchored-popup.js';

const XHTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
const HOVER_PREVIEW_DELAY_MS = 260;

export function createReferencesPanel(options) {
    return new ReferencesPanel(options);
}

class ReferencesPanel {
    constructor({
        document,
        container,
        translate,
        onCountsChange = () => {},
        onOpenReferenceBeside = null,
        onOpenBulkReferences = null,
        onFetchBook = null,
        bookFetchers = null,
    }) {
        this.document = document;
        this.container = container;
        this.t = translate;
        this.onCountsChange = onCountsChange;
        this.onOpenReferenceBeside = typeof onOpenReferenceBeside === 'function'
            ? onOpenReferenceBeside
            : null;
        this.onOpenBulkReferences = typeof onOpenBulkReferences === 'function'
            ? onOpenBulkReferences
            : null;
        this.onFetchBook = typeof onFetchBook === 'function' ? onFetchBook : null;
        this.bookFetchers = bookFetchers || null;
        this.hoverPopup = null;
        this.hoverTimer = null;
        try {
            const popupParent = container?.ownerDocument?.body || container;
            if (popupParent) {
                this.hoverPopup = createAnchoredPopup(popupParent, {
                    className: 'mktero-ref-hover-popover',
                    idPrefix: 'mktero-ref-hover-popover',
                    hoverDelay: 120,
                });
            }
        }
        catch {
            this.hoverPopup = null;
        }
        this.bridge = null;
        this.sourceKey = '';
        this.mode = 'references';
        this.query = '';
        this.sortByMode = { references: 'order', citedBy: 'citations' };
        this.sourceFilter = 'all';
        this.expandedAbstractIDs = new Set();
        this.status = 'idle'; // 'idle' | 'loading' | 'ready' | 'error' | 'unavailable'
        this.errorMessage = '';
        this.references = [];
        this.citedBy = [];
        this.providers = { active: [], scopusConfigured: false };
        this.pdfCoverage = null;
        this.statusByEntryID = new Map();
        this.busyEntryIDs = new Set();
        this.rowMessageByEntryID = new Map();
        this.controller = null;
        this.loadedSourceKey = '';
        this.defaultLibraryID = null;

        this.elements = this.#createContent();
        this.render();
    }

    setBridge(bridge, sourceKey = '') {
        const keyChanged = String(sourceKey || '') !== this.sourceKey;
        const bridgeChanged = bridge !== this.bridge;
        if (!keyChanged && !bridgeChanged) return;
        this.bridge = bridge || null;
        this.sourceKey = String(sourceKey || '');
        if (keyChanged || bridgeChanged) {
            this.reset();
        }
    }

    setMode(mode) {
        const next = mode === 'citedBy' ? 'citedBy' : 'references';
        if (next === this.mode) return;
        this.mode = next;
        this.query = '';
        this.sourceFilter = 'all';
        if (this.elements?.searchInput) this.elements.searchInput.value = '';
        this.render();
    }

    reset() {
        this.controller?.abort?.();
        this.controller = null;
        this.status = this.bridge ? 'idle' : 'unavailable';
        this.errorMessage = '';
        this.references = [];
        this.citedBy = [];
        this.providers = { active: [], scopusConfigured: false };
        this.pdfCoverage = null;
        this.statusByEntryID.clear();
        this.busyEntryIDs.clear();
        this.rowMessageByEntryID.clear();
        this.expandedAbstractIDs.clear();
        this.sourceFilter = 'all';
        this.loadedSourceKey = '';
        this.defaultLibraryID = null;
        this.onCountsChange({ references: null, citedBy: null });
        this.render();
    }

    async ensureLoaded({ markdown = '', forceRefresh = false } = {}) {
        if (!this.bridge) {
            this.status = 'unavailable';
            this.render();
            return;
        }
        if (!forceRefresh && this.status === 'loading') return;
        if (!forceRefresh && this.status === 'ready' && this.loadedSourceKey === this.sourceKey) {
            return;
        }
        this.controller?.abort?.();
        const controller = createRuntimeAbortController({ globalObject: this.document?.defaultView });
        this.controller = controller;
        const expectedSource = this.sourceKey;
        const expectedBridge = this.bridge;
        this.status = 'loading';
        this.errorMessage = '';
        this.render();

        try {
            if (this.defaultLibraryID === null && typeof expectedBridge.getDefaultLibraryID === 'function') {
                this.defaultLibraryID = await expectedBridge.getDefaultLibraryID();
            }
            const data = await expectedBridge.load({
                markdown,
                forceRefresh,
                signal: controller.signal,
            });
            if (controller.signal.aborted
                || expectedSource !== this.sourceKey
                || expectedBridge !== this.bridge) {
                return;
            }
            this.references = Array.isArray(data?.references) ? data.references : [];
            this.citedBy = Array.isArray(data?.citedBy) ? data.citedBy : [];
            this.providers = data?.providers || { active: [], scopusConfigured: false };
            this.pdfCoverage = data?.pdfCoverage || null;
            this.loadedSourceKey = expectedSource;
            this.status = 'ready';
            this.onCountsChange({
                references: this.references.length,
                citedBy: this.citedBy.length,
            });
            this.render();
            void this.#refreshLocalStatuses(controller.signal, expectedBridge, expectedSource);
        }
        catch (error) {
            if (error?.name === 'AbortError' || controller.signal.aborted) return;
            if (expectedSource !== this.sourceKey || expectedBridge !== this.bridge) return;
            this.status = 'error';
            this.errorMessage = error?.message || this.t('references.unavailable');
            this.render();
        }
    }

    async #refreshLocalStatuses(signal, expectedBridge, expectedSource) {
        if (typeof expectedBridge?.getStatus !== 'function') return;
        const items = [...this.references.slice(0, 120), ...this.citedBy.slice(0, 120)];
        for (const entry of items) {
            if (signal.aborted || expectedSource !== this.sourceKey) return;
            const hasID = Boolean(
                entry?.identifiers?.doi
                || entry?.identifiers?.isbn
                || entry?.identifiers?.arxivID
                || entry?.identifiers?.openAlexID
            );
            if (!hasID && !entry?.title) continue;
            try {
                const status = await expectedBridge.getStatus(entry, {
                    targetLibraryID: this.defaultLibraryID,
                    signal,
                });
                if (signal.aborted || expectedSource !== this.sourceKey) return;
                if (status) {
                    this.statusByEntryID.set(entry.id, status);
                    this.#syncCardStatus(entry.id);
                }
            }
            catch {
                // Ignore status check failures on individual items.
            }
        }
    }

    async #handleImport(entry) {
        if (!this.bridge || !entry || this.busyEntryIDs.has(entry.id)) return;
        const existingStatus = this.statusByEntryID.get(entry.id);
        const match = existingStatus?.match || existingStatus?.selectedMatches?.[0];
        if ((existingStatus?.state === 'present' || existingStatus?.state === 'imported')
            && match?.itemID
            && existingStatus?.relationLinked) {
            await this.bridge.openMatch?.(match);
            return;
        }

        this.busyEntryIDs.add(entry.id);
        this.rowMessageByEntryID.set(entry.id, this.t('references.importing'));
        this.#syncCardStatus(entry.id);

        const relationKind = this.mode === 'citedBy' ? 'citedBy' : 'reference';
        const signal = this.controller?.signal;
        try {
            let target = entry;
            const hasIdentifier = Boolean(
                target?.identifiers?.doi
                || target?.identifiers?.isbn
                || target?.identifiers?.arxivID
                || target?.identifiers?.pmid
                || target?.identifiers?.openAlexID
            );
            if (!hasIdentifier && typeof this.bridge.searchMetadata === 'function') {
                const searched = await this.bridge.searchMetadata(target, {
                    targetLibraryID: this.defaultLibraryID,
                    signal,
                });
                const candidate = searched?.automaticCandidate || searched?.candidates?.[0] || null;
                if (candidate) {
                    target = {
                        ...target,
                        identifiers: {
                            ...(target.identifiers || {}),
                            ...(candidate.identifiers || {}),
                        },
                        metadata: candidate.metadata || target.metadata,
                    };
                }
            }

            if (!target?.identifiers?.doi
                && !target?.identifiers?.isbn
                && !target?.identifiers?.arxivID
                && !target?.identifiers?.pmid
                && !target?.identifiers?.openAlexID
                && !target?.metadata?.title
                && !target?.title) {
                this.rowMessageByEntryID.set(entry.id, this.t('references.noMatch'));
                return;
            }

            const result = await this.bridge.importReference(target, {
                targetLibraryID: this.defaultLibraryID,
                relationKind,
                linkRelated: true,
                addToSubcollection: false,
                allowMetadataFallback: true,
                signal,
            });
            if (result?.state === 'imported'
                || result?.state === 'present'
                || result?.state === 'present-no-pdf') {
                const folderName = result?.relationLink?.collectionName || '';
                const statusNext = {
                    ...result,
                    relationLinked: Boolean(result?.relationLink?.relatedLinked || folderName),
                    collectionName: folderName,
                };
                this.statusByEntryID.set(entry.id, statusNext);
                const msg = result?.alreadyExisted
                    ? this.t('graph.alreadyInLibraryLinked')
                    : (folderName ? `${this.t('references.imported')} · ${folderName}` : this.t('references.imported'));
                this.rowMessageByEntryID.set(entry.id, msg);
            }
            else {
                this.rowMessageByEntryID.set(entry.id, this.t('references.failed'));
            }
        }
        catch {
            this.rowMessageByEntryID.set(entry.id, this.t('references.failed'));
        }
        finally {
            this.busyEntryIDs.delete(entry.id);
            this.#syncCardStatus(entry.id);
        }
    }

    async #handleOpen(entry) {
        const status = this.statusByEntryID.get(entry?.id);
        const match = status?.match || status?.selectedMatches?.[0];
        if (match?.itemID) {
            await this.bridge?.openMatch?.(match);
        }
    }

    #syncCardStatus(entryID) {
        const card = this.elements?.list?.querySelector?.(`[data-ref-id="${cssEscape(entryID)}"]`);
        if (!card) return;
        const entry = (this.mode === 'citedBy' ? this.citedBy : this.references)
            .find(item => item.id === entryID);
        if (!entry) return;
        const replacement = this.#renderEntry(entry);
        card.replaceWith(replacement);
    }

    render() {
        if (!this.elements) return;
        const items = this.mode === 'citedBy' ? this.citedBy : this.references;
        const activeSort = this.sortByMode[this.mode] || (this.mode === 'citedBy' ? 'citations' : 'order');
        this.#syncSortSelectOptions(activeSort);
        this.#renderSourceFilterChips(items);
        const filtered = this.#sortEntries(this.#filterEntries(items), activeSort);

        this.elements.titleLabel.textContent = this.mode === 'citedBy'
            ? this.t('references.tabCitedBy')
            : this.t('references.tabReferences');
        this.elements.count.textContent = items.length ? String(items.length) : '';
        this.elements.count.hidden = !items.length;
        if (this.elements.bulkButton) {
            this.elements.bulkButton.textContent = this.t('references.bulkSelect');
            this.elements.bulkButton.hidden = !this.onOpenBulkReferences;
            this.elements.bulkButton.disabled = !this.bridge || !(this.references.length || this.citedBy.length);
        }
        this.elements.refreshButton.disabled = this.status === 'loading' || !this.bridge;
        this.elements.searchInput.setAttribute(
            'placeholder',
            this.t(this.mode === 'citedBy'
                ? 'references.citedSearchPlaceholder'
                : 'references.searchPlaceholder')
        );

        const activeProviders = this.providers?.active || [];
        const cov = this.mode === 'references' ? this.pdfCoverage : null;
        const coverageText = cov && cov.totalPdfRefs > 0
            ? this.t('references.pdfCoverage', {
                resolved: cov.resolvedCount,
                total: cov.totalPdfRefs,
                dois: cov.withDOI,
                isbns: cov.withISBN,
            })
            : '';
        const providerLineParts = [
            ...(coverageText ? [coverageText] : []),
            ...(activeProviders.length ? [activeProviders.join(' · ')] : []),
        ];
        this.elements.providerLine.hidden = !providerLineParts.length;
        this.elements.providerLine.textContent = providerLineParts.join(' · ');

        let statusText = '';
        if (this.status === 'loading') statusText = this.t('references.loading');
        else if (this.status === 'unavailable') statusText = this.t('references.unavailable');
        else if (this.status === 'error') statusText = this.errorMessage || this.t('references.unavailable');
        else if (this.status === 'ready' && !items.length) {
            statusText = this.t(this.mode === 'citedBy' ? 'references.emptyCited' : 'references.empty');
        }
        else if (this.status === 'ready' && (this.query.trim() || this.sourceFilter !== 'all') && !filtered.length) {
            statusText = this.t('notes.noSearchMatches');
        }
        this.elements.status.hidden = !statusText;
        this.elements.status.textContent = statusText;

        this.elements.list.replaceChildren();
        if (this.status === 'ready') {
            for (const entry of filtered) {
                this.elements.list.appendChild(this.#renderEntry(entry));
            }
        }
    }

    #syncSortSelectOptions(activeSort) {
        const select = this.elements?.sortSelect;
        if (!select) return;
        select.setAttribute('aria-label', this.t('references.sortLabel'));
        const options = [
            ['order', 'references.sortOrder'],
            ['citations', 'references.sortCitations'],
            ['yearDesc', 'references.sortYearDesc'],
            ['yearAsc', 'references.sortYearAsc'],
            ['alpha', 'references.sortAlpha'],
        ];
        if (select.children.length !== options.length) {
            select.replaceChildren();
            for (const [value] of options) {
                const option = this.#el('option');
                option.setAttribute('value', value);
                select.appendChild(option);
            }
        }
        options.forEach(([value, key], index) => {
            const option = select.children[index];
            option.textContent = this.t(key);
            if (value === activeSort) {
                option.setAttribute('selected', '');
            } else {
                option.removeAttribute('selected');
            }
            try {
                option.selected = (value === activeSort);
            } catch {
                // linkedom XHTML option.selected can be getter-only
            }
        });
        try {
            if (select.value !== activeSort) {
                select.value = activeSort;
            }
        } catch {
            // linkedom XHTML select.value can be getter-only
        }
    }

    #renderSourceFilterChips(items) {
        const bar = this.elements?.sourceBar;
        if (!bar) return;
        const counts = new Map();
        for (const item of items) {
            for (const src of item?.sources || []) {
                counts.set(src, (counts.get(src) || 0) + 1);
            }
        }
        if (!counts.size) {
            bar.hidden = true;
            bar.replaceChildren();
            return;
        }
        const preferredOrder = ['PDF', 'Crossref', 'OpenAlex', 'Semantic Scholar', 'Scopus'];
        const knownSources = preferredOrder.filter(s => counts.has(s));
        for (const extra of counts.keys()) {
            if (!knownSources.includes(extra)) knownSources.push(extra);
        }
        bar.hidden = false;
        bar.replaceChildren();
        const unresolvedCount = items.filter(item => (
            item?.sources?.includes('PDF')
            && !item?.identifiers?.doi
            && !item?.identifiers?.isbn
            && !item?.identifiers?.arxivID
            && !item?.identifiers?.openAlexID
        )).length;
        const chips = [
            { id: 'all', label: `${this.t('references.filterAll')} (${items.length})` },
            ...(unresolvedCount > 0
                ? [{ id: 'unresolved', label: `${this.t('graph.unresolvedOnly')} (${unresolvedCount})` }]
                : []),
            ...knownSources.map(src => ({
                id: src,
                label: `${src === 'Semantic Scholar' ? 'S2' : src} (${counts.get(src)})`,
            })),
        ];
        if (this.sourceFilter !== 'all'
            && this.sourceFilter !== 'unresolved'
            && !counts.has(this.sourceFilter)) {
            this.sourceFilter = 'all';
        }
        for (const chip of chips) {
            const btn = this.#el('button', 'mktero-refs-source-chip');
            btn.type = 'button';
            btn.setAttribute('data-source-filter', chip.id);
            btn.setAttribute('aria-pressed', this.sourceFilter === chip.id ? 'true' : 'false');
            btn.textContent = chip.label;
            btn.addEventListener('click', () => {
                this.sourceFilter = this.sourceFilter === chip.id && chip.id !== 'all'
                    ? 'all'
                    : chip.id;
                this.render();
            });
            bar.appendChild(btn);
        }
    }

    #filterEntries(items) {
        let filtered = items;
        if (this.sourceFilter === 'unresolved') {
            filtered = filtered.filter(entry => (
                entry?.sources?.includes('PDF')
                && !entry?.identifiers?.doi
                && !entry?.identifiers?.isbn
                && !entry?.identifiers?.arxivID
                && !entry?.identifiers?.openAlexID
            ));
        }
        else if (this.sourceFilter && this.sourceFilter !== 'all') {
            filtered = filtered.filter(entry => (entry.sources || []).includes(this.sourceFilter));
        }
        const q = String(this.query || '').toLowerCase().replace(/\s+/g, ' ').trim();
        if (!q) return filtered;
        return filtered.filter(entry => (
            `${entry.title || ''} ${(entry.authors || []).join(' ')} ${entry.year || ''} ${entry.venue || ''} ${entry.identifiers?.doi || ''}`
                .toLowerCase()
                .includes(q)
        ));
    }

    #sortEntries(items, sortMode) {
        const copy = [...items];
        if (sortMode === 'citations') {
            copy.sort((a, b) => (b.citationCount ?? -1) - (a.citationCount ?? -1) || (b.year || 0) - (a.year || 0));
        }
        else if (sortMode === 'yearDesc') {
            copy.sort((a, b) => (b.year || 0) - (a.year || 0) || (b.citationCount ?? -1) - (a.citationCount ?? -1));
        }
        else if (sortMode === 'yearAsc') {
            copy.sort((a, b) => ((a.year || 9999) - (b.year || 9999)) || (b.citationCount ?? -1) - (a.citationCount ?? -1));
        }
        else if (sortMode === 'alpha') {
            copy.sort((a, b) => {
                const la = (a.authors?.[0] || a.title || '').toLowerCase();
                const lb = (b.authors?.[0] || b.title || '').toLowerCase();
                return la.localeCompare(lb);
            });
        }
        else {
            copy.sort((a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER)
                || (b.citationCount ?? -1) - (a.citationCount ?? -1));
        }
        return copy;
    }

    #renderEntry(entry) {
        const li = this.#el('li', 'mktero-ref-card');
        li.setAttribute('data-ref-id', String(entry.id));

        const title = this.#el('div', 'mktero-ref-title');
        title.textContent = entry.title || this.t('notes.untitled');
        if (this.onOpenReferenceBeside) {
            li.classList.add('is-clickable');
            const openPayload = () => {
                const st = this.statusByEntryID.get(entry.id);
                const m = st?.match || st?.selectedMatches?.[0] || null;
                const payload = m?.itemID
                    ? {
                        ...m,
                        title: m.title || entry.title,
                        authors: entry.authors,
                        year: m.year || entry.year,
                        venue: entry.venue,
                        abstract: entry.abstract,
                        citationCount: entry.citationCount,
                        identifiers: entry.identifiers,
                    }
                    : { ...entry, externalEntry: entry };
                this.hoverPopup?.close?.();
                void this.onOpenReferenceBeside(payload);
            };
            li.addEventListener('click', event => {
                if (event.target?.closest?.('button, a, .mktero-ref-actions')) return;
                openPayload();
            });
            li.addEventListener('mouseenter', () => {
                if (!this.hoverPopup) return;
                this.#clearHoverTimer();
                const win = this.document?.defaultView;
                const schedule = win?.setTimeout?.bind(win) || setTimeout;
                this.hoverTimer = schedule(() => {
                    this.hoverTimer = null;
                    this.hoverPopup.open({
                        anchor: li,
                        label: entry.title || this.t('sideReader.title'),
                        renderContent: ({ document: doc }) => {
                            const box = doc.createElementNS(XHTML_NAMESPACE, 'div');
                            box.className = 'mktero-ref-hover-content';
                            const h = doc.createElementNS(XHTML_NAMESPACE, 'div');
                            h.className = 'mktero-ref-hover-title';
                            h.textContent = entry.title || this.t('notes.untitled');
                            const m = doc.createElementNS(XHTML_NAMESPACE, 'div');
                            m.className = 'mktero-ref-hover-meta';
                            m.textContent = [
                                (entry.authors || []).slice(0, 3).join(', '),
                                entry.year || '',
                                entry.venue || '',
                            ].filter(Boolean).join(' · ');
                            const abs = doc.createElementNS(XHTML_NAMESPACE, 'div');
                            abs.className = 'mktero-ref-hover-abstract';
                            abs.textContent = entry.abstract
                                ? (entry.abstract.length > 360 ? `${entry.abstract.slice(0, 357)}…` : entry.abstract)
                                : this.t('sideReader.noAbstract');
                            const actRow = doc.createElementNS(XHTML_NAMESPACE, 'div');
                            actRow.className = 'mktero-ref-hover-actions';
                            const openBtn = doc.createElementNS(XHTML_NAMESPACE, 'button');
                            openBtn.type = 'button';
                            openBtn.className = 'mktero-ref-action is-open-beside';
                            openBtn.textContent = this.t('reference.openBeside');
                            openBtn.addEventListener('click', ev => {
                                ev.stopPropagation();
                                openPayload();
                            });
                            actRow.appendChild(openBtn);
                            box.append(h, m, abs, actRow);
                            return box;
                        },
                    });
                }, HOVER_PREVIEW_DELAY_MS);
            });
            li.addEventListener('mouseleave', () => {
                this.#clearHoverTimer();
                this.hoverPopup?.scheduleClose?.();
            });
        }

        const metaParts = [];
        if (entry.authors?.length) {
            const first = entry.authors[0];
            metaParts.push(entry.authors.length > 1 ? `${first} et al.` : first);
        }
        if (entry.year) metaParts.push(String(entry.year));
        if (entry.venue) metaParts.push(entry.venue);
        const meta = this.#el('div', 'mktero-ref-meta');
        meta.textContent = metaParts.join(' · ');
        meta.hidden = !metaParts.length;

        const footer = this.#el('div', 'mktero-ref-footer');
        const pills = this.#el('div', 'mktero-ref-pills');
        if (Number.isSafeInteger(entry.citationCount)) {
            const cites = this.#el('span', 'mktero-ref-pill is-cites');
            cites.textContent = this.t('references.cites', { count: entry.citationCount });
            pills.appendChild(cites);
        }
        if (Number(entry.inTextCount) > 0) {
            const inTextPill = this.#el('span', 'mktero-ref-pill is-cited-count');
            inTextPill.textContent = this.t('references.citedInText', { count: entry.inTextCount });
            pills.appendChild(inTextPill);
        }
        for (const src of (entry.sources || []).slice(0, 5)) {
            const badgeClass = sourceBadgeClass(src);
            const pill = this.#el('span', `mktero-ref-pill ${badgeClass}`);
            pill.textContent = src === 'Semantic Scholar' ? 'S2' : src;
            pills.appendChild(pill);
        }
        if (entry.identifiers?.doi) {
            const doiLink = this.#el('a', 'mktero-ref-pill is-doi');
            doiLink.href = `https://doi.org/${encodeURI(entry.identifiers.doi)}`;
            doiLink.target = '_blank';
            doiLink.rel = 'noopener noreferrer';
            doiLink.textContent = entry.identifiers.doi;
            doiLink.title = entry.identifiers.doi;
            pills.appendChild(doiLink);
        }
        if (entry.identifiers?.isbn) {
            const isbnPill = this.#el('span', 'mktero-ref-pill is-isbn');
            isbnPill.textContent = `ISBN ${entry.identifiers.isbn}`;
            pills.appendChild(isbnPill);
        }

        const status = this.statusByEntryID.get(entry.id);
        const isBusy = this.busyEntryIDs.has(entry.id);
        const match = status?.match || status?.selectedMatches?.[0] || null;
        const alreadyPresent = (status?.state === 'present' || status?.state === 'imported') && Boolean(match?.itemID);
        const canOpenBeside = Boolean(
            this.onOpenReferenceBeside
            && match?.itemID
            && (alreadyPresent || status?.state === 'present-no-pdf')
        );

        const actions = this.#el('div', 'mktero-ref-actions');
        if (canOpenBeside) {
            const besideBtn = this.#el('button', 'mktero-ref-action is-open-beside');
            besideBtn.type = 'button';
            besideBtn.appendChild(createLucideIcon(this.document, LUCIDE_ICONS.bookOpen, { size: 12 }));
            const besideLbl = this.#el('span');
            besideLbl.textContent = this.t('reference.openBeside');
            besideBtn.appendChild(besideLbl);
            besideBtn.addEventListener('click', () => {
                void this.onOpenReferenceBeside(match);
            });
            actions.appendChild(besideBtn);
        }
        if (alreadyPresent) {
            const openBtn = this.#el('button', 'mktero-ref-action is-open');
            openBtn.type = 'button';
            openBtn.appendChild(createLucideIcon(this.document, LUCIDE_ICONS.externalLink, { size: 12 }));
            const openLbl = this.#el('span');
            openLbl.textContent = this.t('references.open');
            openBtn.appendChild(openLbl);
            openBtn.addEventListener('click', () => {
                void this.#handleOpen(entry);
            });
            actions.appendChild(openBtn);
        }
        if (!alreadyPresent || !status?.relationLinked) {
            const importBtn = this.#el('button', 'mktero-ref-action is-import');
            importBtn.type = 'button';
            importBtn.disabled = isBusy;
            importBtn.appendChild(createLucideIcon(
                this.document,
                alreadyPresent ? LUCIDE_ICONS.check : LUCIDE_ICONS.plus,
                { size: 12 }
            ));
            const importLbl = this.#el('span');
            importLbl.textContent = isBusy
                ? this.t('references.importing')
                : this.t('references.import');
            importBtn.appendChild(importLbl);
            importBtn.addEventListener('click', () => {
                void this.#handleImport(entry);
            });
            actions.appendChild(importBtn);
        }
        const activeFetchers = typeof this.bookFetchers === 'function' ? this.bookFetchers() : this.bookFetchers;
        const isBookEntry = Boolean(entry.isBook || entry.itemType === 'book' || entry.identifiers?.isbn);
        const needsPDF = !alreadyPresent || status?.state === 'present-no-pdf';
        if (needsPDF && isBookEntry && typeof this.onFetchBook === 'function' && activeFetchers?.any) {
            const runFetch = async (provider, btn) => {
                btn.disabled = true;
                try {
                    let targetMatch = match;
                    if (!targetMatch?.itemID && typeof this.bridge?.importReference === 'function') {
                        await this.#handleImport(entry);
                        const stAfter = this.statusByEntryID.get(entry.id);
                        targetMatch = stAfter?.match || stAfter?.selectedMatches?.[0] || null;
                    }
                    if (targetMatch?.itemID) {
                        await this.onFetchBook(provider, { ...entry, itemID: targetMatch.itemID });
                    }
                }
                finally {
                    btn.disabled = false;
                }
            };
            if (activeFetchers.zlibrary) {
                const zBtn = this.#el('button', 'mktero-ref-action');
                zBtn.type = 'button';
                zBtn.textContent = 'Z-Library';
                zBtn.addEventListener('click', () => { void runFetch('zlibrary', zBtn); });
                actions.appendChild(zBtn);
            }
            if (activeFetchers.lgfetcher) {
                const lBtn = this.#el('button', 'mktero-ref-action');
                lBtn.type = 'button';
                lBtn.textContent = 'LGFetcher';
                lBtn.addEventListener('click', () => { void runFetch('lgfetcher', lBtn); });
                actions.appendChild(lBtn);
            }
        }
        footer.append(pills, actions);

        const rowNote = this.rowMessageByEntryID.get(entry.id)
            || (status?.collectionName ? `${this.t('references.inLibrary')} · ${status.collectionName}` : '');
        const noteEl = this.#el('div', 'mktero-ref-status-note');
        noteEl.textContent = rowNote;
        noteEl.hidden = !rowNote;

        li.append(title, meta, footer);
        if (entry.abstract) {
            const expanded = this.expandedAbstractIDs.has(entry.id);
            const absToggle = this.#el('button', 'mktero-ref-abstract-toggle');
            absToggle.type = 'button';
            absToggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
            absToggle.textContent = this.t(expanded ? 'references.hideAbstract' : 'references.abstract');
            absToggle.addEventListener('click', () => {
                if (this.expandedAbstractIDs.has(entry.id)) {
                    this.expandedAbstractIDs.delete(entry.id);
                }
                else {
                    this.expandedAbstractIDs.add(entry.id);
                }
                this.#syncCardStatus(entry.id);
            });
            li.appendChild(absToggle);
            if (expanded) {
                const absBox = this.#el('p', 'mktero-ref-abstract');
                absBox.textContent = entry.abstract;
                li.appendChild(absBox);
            }
        }
        li.appendChild(noteEl);
        return li;
    }

    #createContent() {
        const root = this.#el('div', 'mktero-refs-panel');
        const header = this.#el('div', 'mktero-zotero-notes-header');
        const titleRow = this.#el('div', 'mktero-zotero-notes-title-row');
        const title = this.#el('h2', 'mktero-zotero-notes-title');
        title.appendChild(createLucideIcon(this.document, LUCIDE_ICONS.bookOpen, {
            className: 'markdown-panel-title-icon',
            size: 16,
        }));
        const titleLabel = this.#el('span', 'markdown-panel-title-label');
        title.appendChild(titleLabel);

        const actions = this.#el('span', 'mktero-zotero-notes-actions');
        const count = this.#el('span', 'mktero-zotero-notes-count');
        const bulkButton = this.#el('button', 'mktero-ref-action is-bulk');
        bulkButton.type = 'button';
        bulkButton.textContent = this.t('references.bulkSelect');
        bulkButton.hidden = !this.onOpenBulkReferences;
        bulkButton.addEventListener('click', () => {
            this.hoverPopup?.close?.();
            this.onOpenBulkReferences?.({
                references: this.references,
                citedBy: this.citedBy,
                statusByEntryID: this.statusByEntryID,
                defaultLibraryID: this.defaultLibraryID,
                mode: this.mode,
            });
        });
        const refreshButton = this.#el('button', 'mktero-zotero-notes-button');
        refreshButton.type = 'button';
        refreshButton.setAttribute('aria-label', this.t('references.refresh'));
        refreshButton.setAttribute('title', this.t('references.refresh'));
        refreshButton.appendChild(createLucideIcon(this.document, LUCIDE_ICONS.refreshCw, { size: 14 }));
        refreshButton.addEventListener('click', () => {
            void this.ensureLoaded({ forceRefresh: true });
        });
        actions.append(count, bulkButton, refreshButton);
        titleRow.append(title, actions);

        const providerLine = this.#el('div', 'mktero-refs-providers');
        providerLine.hidden = true;
        header.append(titleRow, providerLine);

        const controls = this.#el('div', 'mktero-refs-controls');
        const toolbarRow = this.#el('div', 'mktero-refs-toolbar-row');
        const searchInput = this.#el('input', 'mktero-zotero-notes-search-input');
        searchInput.type = 'search';
        searchInput.addEventListener('input', () => {
            this.query = searchInput.value;
            this.render();
        });
        const sortSelect = this.#el('select', 'mktero-refs-sort');
        sortSelect.addEventListener('change', () => {
            this.sortByMode[this.mode] = sortSelect.value;
            this.render();
        });
        toolbarRow.append(searchInput, sortSelect);

        const sourceBar = this.#el('div', 'mktero-refs-source-bar');
        sourceBar.hidden = true;
        controls.append(toolbarRow, sourceBar);

        const status = this.#el('p', 'mktero-zotero-notes-status');
        status.setAttribute('role', 'status');
        const list = this.#el('ul', 'mktero-refs-list');

        root.append(header, controls, status, list);
        this.container.replaceChildren(root);
        return {
            root,
            titleLabel,
            count,
            bulkButton,
            refreshButton,
            providerLine,
            searchInput,
            sortSelect,
            sourceBar,
            status,
            list,
        };
    }

    applyBulkStatusUpdates(updatedMap) {
        if (!updatedMap) return;
        for (const [id, status] of updatedMap.entries()) {
            this.statusByEntryID.set(id, status);
            if (status?.relationLinked) {
                const msg = status.collectionName
                    ? `${this.t('references.imported')} · ${status.collectionName}`
                    : this.t('references.imported');
                this.rowMessageByEntryID.set(id, msg);
            }
            this.#syncCardStatus(id);
        }
    }

    destroy() {
        this.#clearHoverTimer();
        this.hoverPopup?.destroy?.();
        this.controller?.abort?.();
    }

    #clearHoverTimer() {
        if (this.hoverTimer == null) return;
        const timer = this.hoverTimer;
        this.hoverTimer = null;
        try {
            const win = this.document?.defaultView;
            const cancel = win?.clearTimeout?.bind(win) || clearTimeout;
            cancel(timer);
        }
        catch {
            // Closing Zotero windows may throw NS_ERROR_NOT_INITIALIZED on timer cleanup.
        }
    }

    #el(tagName, className = '') {
        const el = this.document.createElementNS(XHTML_NAMESPACE, tagName);
        if (className) el.className = className;
        return el;
    }
}

function sourceBadgeClass(src) {
    return {
        PDF: 'is-src-pdf',
        Crossref: 'is-src-crossref',
        OpenAlex: 'is-src-openalex',
        Scopus: 'is-src-scopus',
        'Semantic Scholar': 'is-src-s2',
        S2: 'is-src-s2',
    }[src] || '';
}

function cssEscape(value) {
    return String(value ?? '').replace(/["\\]/gu, '\\$&');
}
