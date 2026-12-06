import { createLocalization } from '../i18n/localization.js';

const XHTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';

export function createBulkReferencesModal({
    document,
    localization = createLocalization(),
    onImportOne = null,
    onCompleted = null,
} = {}) {
    if (!document) throw new TypeError('A DOM document is required');
    const t = localization.t.bind(localization);

    const overlay = el(document, 'div', { className: 'mktero-bulk-refs-overlay', hidden: true });
    const dialog = el(document, 'div', {
        className: 'mktero-bulk-refs-dialog',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': t('bulkRefs.title'),
    });

    const header = el(document, 'div', { className: 'mktero-bulk-refs-header' });
    const titleWrap = el(document, 'div', { className: 'mktero-bulk-refs-title-wrap' });
    const titleEl = el(document, 'h2', {
        className: 'mktero-bulk-refs-title',
        textContent: t('bulkRefs.title'),
    });
    const subtitleEl = el(document, 'div', { className: 'mktero-bulk-refs-subtitle' });
    titleWrap.append(titleEl, subtitleEl);
    const closeBtn = el(document, 'button', {
        className: 'mktero-side-reader-close',
        type: 'button',
        'aria-label': t('bulkRefs.close'),
        textContent: '×',
    });
    header.append(titleWrap, closeBtn);

    const controls = el(document, 'div', { className: 'mktero-bulk-refs-controls' });
    const tabsRow = el(document, 'div', { className: 'mktero-bulk-refs-tabs', role: 'tablist' });
    const searchInput = el(document, 'input', {
        className: 'mktero-zotero-notes-search-input',
        type: 'search',
        placeholder: t('references.searchPlaceholder'),
    });
    const topBar = el(document, 'div', { className: 'mktero-bulk-refs-topbar' });
    topBar.append(tabsRow, searchInput);

    const filterRow = el(document, 'div', { className: 'mktero-bulk-refs-filters' });
    const filterChipsWrap = el(document, 'div', { className: 'mktero-bulk-refs-chip-group' });
    const selButtons = el(document, 'div', { className: 'mktero-bulk-refs-sel-actions' });
    const selectAllBtn = el(document, 'button', {
        className: 'mktero-ref-action',
        type: 'button',
        textContent: t('bulkRefs.selectAll'),
    });
    const deselectAllBtn = el(document, 'button', {
        className: 'mktero-ref-action',
        type: 'button',
        textContent: t('bulkRefs.deselectAll'),
    });
    selButtons.append(selectAllBtn, deselectAllBtn);
    filterRow.append(filterChipsWrap, selButtons);
    controls.append(topBar, filterRow);

    const listEl = el(document, 'ul', { className: 'mktero-bulk-refs-list' });

    const footer = el(document, 'div', { className: 'mktero-bulk-refs-footer' });
    const optionsRow = el(document, 'div', { className: 'mktero-bulk-refs-options' });
    const relatedLabel = el(document, 'label', { className: 'mktero-bulk-refs-opt-label' });
    const relatedCheck = el(document, 'input', { type: 'checkbox' });
    relatedCheck.checked = true;
    const relatedSpan = el(document, 'span', { textContent: t('bulkRefs.linkRelated') });
    relatedLabel.append(relatedCheck, relatedSpan);

    const subcolLabel = el(document, 'label', { className: 'mktero-bulk-refs-opt-label' });
    const subcolCheck = el(document, 'input', { type: 'checkbox' });
    subcolCheck.checked = false;
    const subcolSpan = el(document, 'span', { textContent: t('bulkRefs.addSubcollection') });
    subcolLabel.append(subcolCheck, subcolSpan);
    optionsRow.append(relatedLabel, subcolLabel);

    const actionsRow = el(document, 'div', { className: 'mktero-bulk-refs-footer-actions' });
    const summaryEl = el(document, 'span', { className: 'mktero-bulk-refs-summary' });
    const btnGroup = el(document, 'div', { className: 'mktero-bulk-refs-btn-group' });
    const cancelBtn = el(document, 'button', {
        className: 'mktero-side-reader-btn',
        type: 'button',
        textContent: t('bulkRefs.close'),
    });
    const runBtn = el(document, 'button', {
        className: 'mktero-side-reader-btn is-primary',
        type: 'button',
    });
    btnGroup.append(cancelBtn, runBtn);
    actionsRow.append(summaryEl, btnGroup);
    footer.append(optionsRow, actionsRow);

    dialog.append(header, controls, listEl, footer);
    overlay.appendChild(dialog);

    let references = [];
    let citedBy = [];
    let mode = 'references';
    let filterKey = 'all';
    let query = '';
    let selectedIDs = new Set();
    let statusMap = new Map();
    let rowResultMap = new Map();
    let targetLibraryID = null;
    let sourceItemID = null;
    let running = false;
    let controller = null;

    const currentItems = () => {
        if (mode === 'references') return references.map(r => ({ ...r, _relationKind: 'reference' }));
        if (mode === 'citedBy') return citedBy.map(c => ({ ...c, _relationKind: 'citedBy' }));
        return [
            ...references.map(r => ({ ...r, _relationKind: 'reference' })),
            ...citedBy.map(c => ({ ...c, _relationKind: 'citedBy' })),
        ];
    };

    const matchesFilter = entry => {
        const st = statusMap.get(entry.id);
        const inLib = st?.state === 'present' || st?.state === 'present-no-pdf' || st?.state === 'imported';
        if (filterKey === 'inLibrary' && !inLib) return false;
        if (filterKey === 'notInLibrary' && inLib) return false;
        if (filterKey === 'unlinked' && st?.relationLinked) return false;
        if (filterKey === 'hasDOI' && !entry.identifiers?.doi) return false;
        if (filterKey === 'citedMultiple' && !(Number(entry.inTextCount) >= 2)) return false;
        const q = query.trim().toLowerCase();
        if (!q) return true;
        const haystack = [
            entry.title,
            ...(entry.authors || []),
            entry.venue,
            entry.year,
            entry.identifiers?.doi,
            entry.identifiers?.isbn,
        ].filter(Boolean).join(' ').toLowerCase();
        return haystack.includes(q);
    };

    const visibleItems = () => currentItems().filter(matchesFilter);

    const renderTabs = () => {
        const tabDefs = [
            ['references', `${t('references.tabReferences')} (${references.length})`],
            ['citedBy', `${t('references.tabCitedBy')} (${citedBy.length})`],
            ['all', `${t('references.filterAll')} (${references.length + citedBy.length})`],
        ];
        tabsRow.replaceChildren();
        for (const [key, label] of tabDefs) {
            const btn = el(document, 'button', {
                className: 'mktero-bulk-refs-tab',
                type: 'button',
                role: 'tab',
                'aria-selected': mode === key ? 'true' : 'false',
                textContent: label,
            });
            btn.addEventListener('click', () => {
                if (running) return;
                mode = key;
                render();
            });
            tabsRow.appendChild(btn);
        }
    };

    const renderFilters = () => {
        const defs = [
            ['all', t('references.filterAll')],
            ['inLibrary', t('bulkRefs.filterInLibrary')],
            ['notInLibrary', t('bulkRefs.filterNotInLibrary')],
            ['unlinked', t('bulkRefs.filterUnlinked')],
            ['hasDOI', t('bulkRefs.filterHasDOI')],
            ['citedMultiple', t('bulkRefs.filterCitedMultiple')],
        ];
        filterChipsWrap.replaceChildren();
        for (const [key, label] of defs) {
            const chip = el(document, 'button', {
                className: `mktero-refs-source-chip${filterKey === key ? ' is-active' : ''}`,
                type: 'button',
                textContent: label,
            });
            chip.addEventListener('click', () => {
                filterKey = key;
                render();
            });
            filterChipsWrap.appendChild(chip);
        }
    };

    const updateFooterState = () => {
        const count = selectedIDs.size;
        runBtn.disabled = running ? false : count === 0;
        runBtn.textContent = running
            ? t('bulkRefs.stop')
            : t('bulkRefs.importSelected', { count });
        cancelBtn.textContent = running ? t('bulkRefs.stop') : t('bulkRefs.close');
        relatedCheck.disabled = running;
        subcolCheck.disabled = running;
        selectAllBtn.disabled = running;
        deselectAllBtn.disabled = running;
        if (!running && !rowResultMap.size) {
            summaryEl.textContent = t('bulkRefs.selectedCount', { count });
        }
    };

    const renderList = () => {
        const items = visibleItems();
        listEl.replaceChildren();
        if (!items.length) {
            listEl.appendChild(el(document, 'li', {
                className: 'mktero-bulk-refs-empty',
                textContent: t('notes.noSearchMatches'),
            }));
            return;
        }
        for (const entry of items) {
            const li = el(document, 'li', { className: 'mktero-bulk-refs-row' });
            const checkbox = el(document, 'input', { type: 'checkbox' });
            checkbox.checked = selectedIDs.has(entry.id);
            checkbox.disabled = running;
            checkbox.addEventListener('change', () => {
                if (checkbox.checked) selectedIDs.add(entry.id);
                else selectedIDs.delete(entry.id);
                updateFooterState();
            });

            const main = el(document, 'div', { className: 'mktero-bulk-refs-row-main' });
            const title = el(document, 'div', {
                className: 'mktero-bulk-refs-row-title',
                textContent: entry.title || t('document.untitled'),
            });
            const metaText = [
                (entry.authors || []).slice(0, 2).join(', '),
                entry.year || '',
                entry.venue || '',
                entry.identifiers?.doi || (entry.identifiers?.isbn ? `ISBN ${entry.identifiers.isbn}` : ''),
            ].filter(Boolean).join(' · ');
            const meta = el(document, 'div', {
                className: 'mktero-bulk-refs-row-meta',
                textContent: metaText,
            });
            main.append(title, meta);

            const badges = el(document, 'div', { className: 'mktero-bulk-refs-row-badges' });
            if (Number(entry.inTextCount) > 0) {
                badges.appendChild(el(document, 'span', {
                    className: 'mktero-ref-pill is-cited-count',
                    textContent: t('references.citedInText', { count: entry.inTextCount }),
                }));
            }
            const st = statusMap.get(entry.id);
            const inLib = st?.state === 'present' || st?.state === 'present-no-pdf' || st?.state === 'imported';
            if (inLib) {
                badges.appendChild(el(document, 'span', {
                    className: 'mktero-ref-pill is-library',
                    textContent: t('references.inLibrary'),
                }));
            }
            if (st?.relationLinked) {
                badges.appendChild(el(document, 'span', {
                    className: 'mktero-ref-pill is-related',
                    textContent: t('bulkRefs.relatedBadge'),
                }));
            }
            const outcome = rowResultMap.get(entry.id);
            if (outcome) {
                badges.appendChild(el(document, 'span', {
                    className: `mktero-ref-pill is-outcome-${outcome.kind}`,
                    textContent: outcome.label,
                }));
            }
            li.append(checkbox, main, badges);
            li.addEventListener('click', event => {
                if (running || event.target === checkbox) return;
                checkbox.checked = !checkbox.checked;
                if (checkbox.checked) selectedIDs.add(entry.id);
                else selectedIDs.delete(entry.id);
                updateFooterState();
            });
            listEl.appendChild(li);
        }
    };

    const render = () => {
        renderTabs();
        renderFilters();
        renderList();
        updateFooterState();
    };

    const startImport = async () => {
        if (running) {
            controller?.abort?.();
            return;
        }
        if (!selectedIDs.size || typeof onImportOne !== 'function') return;
        const all = currentItems();
        const queue = all.filter(item => selectedIDs.has(item.id));
        if (!queue.length) return;

        running = true;
        controller = typeof AbortController === 'function'
            ? new AbortController()
            : { signal: undefined, abort() {} };
        rowResultMap.clear();
        let done = 0;
        let imported = 0;
        let linkedExisting = 0;
        let failed = 0;

        const refreshProgress = () => {
            summaryEl.textContent = t('bulkRefs.progress', {
                done,
                total: queue.length,
                imported,
                linked: linkedExisting,
            });
        };
        refreshProgress();
        render();

        for (const entry of queue) {
            if (controller.signal?.aborted) break;
            const prevStatus = statusMap.get(entry.id);
            const wasInLibrary = prevStatus?.state === 'present'
                || prevStatus?.state === 'present-no-pdf'
                || prevStatus?.state === 'imported';
            try {
                const res = await onImportOne(entry, {
                    sourceItemID,
                    targetLibraryID,
                    relationKind: entry._relationKind || 'reference',
                    linkRelated: relatedCheck.checked,
                    addToSubcollection: subcolCheck.checked,
                    allowMetadataFallback: true,
                    signal: controller.signal,
                });
                if (res && (res.state === 'imported' || res.state === 'present' || res.state === 'present-no-pdf')) {
                    const updated = {
                        ...res,
                        relationLinked: Boolean(res?.relationLink?.relatedLinked || res?.relationLink?.collectionName || prevStatus?.relationLinked),
                        collectionName: res?.relationLink?.collectionName || prevStatus?.collectionName || '',
                    };
                    statusMap.set(entry.id, updated);
                    if (wasInLibrary) {
                        linkedExisting += 1;
                        rowResultMap.set(entry.id, { kind: 'ok', label: t('bulkRefs.linkedExisting') });
                    }
                    else {
                        imported += 1;
                        rowResultMap.set(entry.id, { kind: 'ok', label: t('references.imported') });
                    }
                }
                else {
                    failed += 1;
                    rowResultMap.set(entry.id, { kind: 'err', label: t('references.failed') });
                }
            }
            catch (err) {
                if (err?.name === 'AbortError' || controller.signal?.aborted) break;
                failed += 1;
                rowResultMap.set(entry.id, { kind: 'err', label: t('references.failed') });
            }
            done += 1;
            refreshProgress();
            renderList();
        }

        running = false;
        controller = null;
        summaryEl.textContent = t('bulkRefs.summary', {
            imported,
            linked: linkedExisting,
            failed,
        });
        render();
        onCompleted?.({ imported, linkedExisting, failed, statusByEntryID: statusMap });
    };

    selectAllBtn.addEventListener('click', () => {
        if (running) return;
        for (const item of visibleItems()) selectedIDs.add(item.id);
        render();
    });

    deselectAllBtn.addEventListener('click', () => {
        if (running) return;
        for (const item of visibleItems()) selectedIDs.delete(item.id);
        render();
    });

    searchInput.addEventListener('input', () => {
        query = searchInput.value;
        renderList();
    });

    closeBtn.addEventListener('click', () => close());
    cancelBtn.addEventListener('click', () => {
        if (running) controller?.abort?.();
        else close();
    });
    runBtn.addEventListener('click', () => { void startImport(); });
    overlay.addEventListener('click', event => {
        if (event.target === overlay && !running) close();
    });

    const open = ({
        references: nextRefs = [],
        citedBy: nextCited = [],
        paperTitle = '',
        sourceItemID: nextSourceID = null,
        targetLibraryID: nextLibraryID = null,
        statusByEntryID = new Map(),
        initialMode = 'references',
    } = {}) => {
        references = Array.isArray(nextRefs) ? nextRefs : [];
        citedBy = Array.isArray(nextCited) ? nextCited : [];
        sourceItemID = nextSourceID;
        targetLibraryID = nextLibraryID;
        statusMap = new Map(statusByEntryID || []);
        selectedIDs = new Set();
        rowResultMap.clear();
        mode = ['references', 'citedBy', 'all'].includes(initialMode) ? initialMode : 'references';
        filterKey = 'all';
        query = '';
        searchInput.value = '';
        subtitleEl.textContent = paperTitle || '';
        subtitleEl.hidden = !paperTitle;
        overlay.hidden = false;
        render();
    };

    const close = () => {
        if (running) controller?.abort?.();
        running = false;
        overlay.hidden = true;
    };

    return {
        element: overlay,
        open,
        close,
        destroy: close,
        isOpen: () => !overlay.hidden,
    };
}

function el(document, tag, props = {}) {
    const node = document.createElementNS
        ? document.createElementNS(XHTML_NAMESPACE, tag)
        : document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
        if (v === undefined || v === null) continue;
        if (k === 'className') node.className = v;
        else if (k === 'textContent') node.textContent = v;
        else if (k === 'hidden') node.hidden = Boolean(v);
        else if (k in node && !k.includes('-')) {
            try { node[k] = v; } catch { node.setAttribute(k, String(v)); }
        }
        else node.setAttribute(k, String(v));
    }
    return node;
}
