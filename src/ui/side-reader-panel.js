import { createLocalization } from '../i18n/localization.js';
import {
    appendRenderedMarkdown,
    openRenderedLink,
} from '../editor/rendered-markdown-dom.js';

const XHTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';

export function createSideReaderPanel({
    document,
    localization = createLocalization(),
    onClose = null,
    onOpenFullTab = null,
    onOpenPDF = null,
    onShowInLibrary = null,
    onRetryPDF = null,
    onImport = null,
    onFetchBook = null,
    bookFetchers = null,
    onOpenLink = null,
} = {}) {
    if (!document) throw new TypeError('A DOM document is required for side reader');
    const t = localization.t.bind(localization);
    const root = createElement(document, 'div', {
        className: 'mktero-side-reader',
    });

    const header = createElement(document, 'div', {
        className: 'mktero-side-reader-header',
    });
    const topBar = createElement(document, 'div', {
        className: 'mktero-side-reader-topbar',
    });
    const eyebrow = createElement(document, 'span', {
        className: 'mktero-side-reader-eyebrow',
        textContent: t('sideReader.title'),
    });
    const headerControls = createElement(document, 'div', {
        className: 'mktero-side-reader-top-controls',
    });
    const modeSwitch = createElement(document, 'div', {
        className: 'mktero-side-reader-mode-switch',
        role: 'tablist',
        hidden: true,
    });
    const modeDinhtreeBtn = createElement(document, 'button', {
        className: 'mktero-side-reader-mode-btn',
        type: 'button',
        role: 'tab',
        'aria-selected': 'true',
        textContent: t('sideReader.modeDinhtree'),
    });
    const modePDFBtn = createElement(document, 'button', {
        className: 'mktero-side-reader-mode-btn',
        type: 'button',
        role: 'tab',
        'aria-selected': 'false',
        textContent: t('sideReader.modePDF'),
    });
    modeSwitch.append(modeDinhtreeBtn, modePDFBtn);
    const closeButton = createElement(document, 'button', {
        className: 'mktero-side-reader-close',
        type: 'button',
        title: t('sideReader.close'),
        'aria-label': t('sideReader.close'),
        textContent: '×',
    });
    headerControls.append(modeSwitch, closeButton);
    topBar.append(eyebrow, headerControls);

    const titleEl = createElement(document, 'h3', {
        className: 'mktero-side-reader-title',
    });
    const metaEl = createElement(document, 'div', {
        className: 'mktero-side-reader-meta',
    });

    const actionsEl = createElement(document, 'div', {
        className: 'mktero-side-reader-actions',
    });
    const openFullTabBtn = createElement(document, 'button', {
        className: 'mktero-side-reader-btn is-primary',
        type: 'button',
        textContent: t('sideReader.openFullTab'),
    });
    const openPDFBtn = createElement(document, 'button', {
        className: 'mktero-side-reader-btn',
        type: 'button',
        textContent: t('sideReader.openPDF'),
    });
    const showInLibBtn = createElement(document, 'button', {
        className: 'mktero-side-reader-btn',
        type: 'button',
        textContent: t('sideReader.showInLibrary'),
    });
    const importBtn = createElement(document, 'button', {
        className: 'mktero-side-reader-btn is-primary',
        type: 'button',
        textContent: t('sideReader.importAndLink'),
        hidden: true,
    });
    const zlibBtn = createElement(document, 'button', {
        className: 'mktero-side-reader-btn',
        type: 'button',
        textContent: t('graph.findViaZLibrary'),
        hidden: true,
    });
    const lgfetcherBtn = createElement(document, 'button', {
        className: 'mktero-side-reader-btn',
        type: 'button',
        textContent: t('graph.findViaLGFetcher'),
        hidden: true,
    });
    actionsEl.append(openFullTabBtn, openPDFBtn, showInLibBtn, importBtn, zlibBtn, lgfetcherBtn);

    const navWrap = createElement(document, 'div', {
        className: 'mktero-side-reader-nav',
        hidden: true,
    });
    const sectionSelect = createElement(document, 'select', {
        className: 'mktero-side-reader-section-select',
        'aria-label': t('sideReader.sections'),
    });
    navWrap.appendChild(sectionSelect);

    const pdfToolbar = createElement(document, 'div', {
        className: 'mktero-side-reader-pdf-toolbar',
        hidden: true,
    });
    const prevPageBtn = createElement(document, 'button', {
        className: 'mktero-side-reader-btn',
        type: 'button',
        textContent: '‹',
        'aria-label': t('sideReader.prevPage'),
    });
    const pageLabel = createElement(document, 'span', {
        className: 'mktero-side-reader-pdf-page-label',
        textContent: '1 / 1',
    });
    const nextPageBtn = createElement(document, 'button', {
        className: 'mktero-side-reader-btn',
        type: 'button',
        textContent: '›',
        'aria-label': t('sideReader.nextPage'),
    });
    const zoomOutBtn = createElement(document, 'button', {
        className: 'mktero-side-reader-btn',
        type: 'button',
        textContent: '−',
        'aria-label': t('sideReader.zoomOut'),
    });
    const zoomInBtn = createElement(document, 'button', {
        className: 'mktero-side-reader-btn',
        type: 'button',
        textContent: '+',
        'aria-label': t('sideReader.zoomIn'),
    });
    pdfToolbar.append(prevPageBtn, pageLabel, nextPageBtn, zoomOutBtn, zoomInBtn);

    header.append(topBar, titleEl, metaEl, actionsEl, navWrap, pdfToolbar);

    const scrollArea = createElement(document, 'div', {
        className: 'mktero-side-reader-scroll',
    });
    const abstractBox = createElement(document, 'div', {
        className: 'mktero-side-reader-abstract',
        hidden: true,
    });
    const statusBox = createElement(document, 'div', {
        className: 'mktero-side-reader-status',
        hidden: true,
    });
    const bodyBox = createElement(document, 'div', {
        className: 'mktero-side-reader-body',
    });
    const pdfBox = createElement(document, 'div', {
        className: 'mktero-side-reader-pdf-view',
        hidden: true,
    });
    scrollArea.append(abstractBox, statusBox, bodyBox, pdfBox);
    root.append(header, scrollArea);

    let currentMatch = null;
    let currentLoader = null;
    let currentResult = null;
    let currentController = null;
    let activeLoadSeq = 0;
    let activeCleanup = null;
    let activeMode = 'dinhtree'; // 'dinhtree' | 'pdf'
    let pdfPageIndex = 0;
    let pdfNumPages = 0;
    let pdfScale = 1.35;

    const cleanupAssets = () => {
        if (typeof activeCleanup === 'function') {
            try { activeCleanup(); } catch {}
        }
        activeCleanup = null;
    };

    const abortInFlight = () => {
        activeLoadSeq += 1;
        currentController?.abort?.();
        currentController = null;
        currentResult = null;
        cleanupAssets();
    };

    const syncModeUI = () => {
        const canPDF = Boolean(currentResult?.renderPDFPage && (pdfNumPages > 0 || currentMatch?.hasPDF));
        const hasMarkdown = Boolean(currentResult?.markdown);
        const effectiveMode = !canPDF
            ? 'dinhtree'
            : (!hasMarkdown ? 'pdf' : activeMode);
        modeSwitch.hidden = !(canPDF && hasMarkdown);
        modeDinhtreeBtn.setAttribute('aria-selected', effectiveMode === 'dinhtree' ? 'true' : 'false');
        modePDFBtn.setAttribute('aria-selected', effectiveMode === 'pdf' ? 'true' : 'false');
        const showingPDF = effectiveMode === 'pdf' && canPDF;
        bodyBox.hidden = showingPDF;
        navWrap.hidden = showingPDF || sectionSelect.children.length < 2;
        pdfBox.hidden = !showingPDF;
        pdfToolbar.hidden = !showingPDF;
        if (showingPDF && pdfNumPages > 0) {
            pageLabel.textContent = t('sideReader.pageOf', {
                page: pdfPageIndex + 1,
                total: pdfNumPages,
            });
            prevPageBtn.disabled = pdfPageIndex <= 0;
            nextPageBtn.disabled = pdfPageIndex >= pdfNumPages - 1;
        }
    };

    const renderCurrentPDFPage = async () => {
        if (!currentResult?.renderPDFPage || !currentController) return;
        const seq = activeLoadSeq;
        pdfBox.replaceChildren();
        const loading = createElement(document, 'div', {
            className: 'mktero-side-reader-status',
            textContent: t('sideReader.loading'),
        });
        pdfBox.appendChild(loading);
        try {
            const page = await currentResult.renderPDFPage(pdfPageIndex, {
                scale: pdfScale,
                signal: currentController.signal,
            });
            if (seq !== activeLoadSeq) return;
            pdfNumPages = page?.numPages || pdfNumPages || 1;
            pdfPageIndex = Math.max(0, Math.min(pdfNumPages - 1, page?.pageIndex ?? pdfPageIndex));
            syncModeUI();
            if (!page?.dataURL) {
                loading.textContent = t('sideReader.loadError');
                return;
            }
            const img = createElement(document, 'img', {
                className: 'mktero-side-reader-pdf-page-img',
                src: page.dataURL,
                alt: t('sideReader.pageOf', {
                    page: pdfPageIndex + 1,
                    total: pdfNumPages,
                }),
            });
            pdfBox.replaceChildren(img);
            scrollArea.scrollTop = 0;
        }
        catch (err) {
            if (seq !== activeLoadSeq || err?.name === 'AbortError') return;
            loading.textContent = t('sideReader.loadError');
        }
    };

    modeDinhtreeBtn.addEventListener('click', () => {
        activeMode = 'dinhtree';
        syncModeUI();
    });

    modePDFBtn.addEventListener('click', () => {
        activeMode = 'pdf';
        syncModeUI();
        if (!pdfBox.querySelector('img')) {
            void renderCurrentPDFPage();
        }
    });

    prevPageBtn.addEventListener('click', () => {
        if (pdfPageIndex <= 0) return;
        pdfPageIndex -= 1;
        syncModeUI();
        void renderCurrentPDFPage();
    });

    nextPageBtn.addEventListener('click', () => {
        if (pdfPageIndex >= pdfNumPages - 1) return;
        pdfPageIndex += 1;
        syncModeUI();
        void renderCurrentPDFPage();
    });

    zoomInBtn.addEventListener('click', () => {
        pdfScale = Math.min(2.4, Number((pdfScale + 0.25).toFixed(2)));
        void renderCurrentPDFPage();
    });

    zoomOutBtn.addEventListener('click', () => {
        pdfScale = Math.max(0.75, Number((pdfScale - 0.25).toFixed(2)));
        void renderCurrentPDFPage();
    });

    closeButton.addEventListener('click', () => {
        abortInFlight();
        currentMatch = null;
        onClose?.();
    });

    openFullTabBtn.addEventListener('click', () => {
        if (!currentMatch) return;
        onOpenFullTab?.(currentMatch);
    });

    openPDFBtn.addEventListener('click', () => {
        if (!currentMatch) return;
        onOpenPDF?.(currentMatch);
    });

    showInLibBtn.addEventListener('click', () => {
        if (!currentMatch) return;
        onShowInLibrary?.(currentMatch);
    });

    importBtn.addEventListener('click', async () => {
        if (!currentMatch || typeof onImport !== 'function') return;
        importBtn.disabled = true;
        importBtn.textContent = t('references.importing');
        try {
            const imported = await onImport(currentMatch);
            const match = imported?.match || imported?.selectedMatches?.[0] || (
                imported?.importedItemID ? { ...currentMatch, itemID: imported.importedItemID, hasPDF: imported.state === 'imported' } : null
            );
            if (match?.itemID && typeof currentLoader === 'function') {
                await openMatch(match, currentLoader);
                return;
            }
            importBtn.textContent = t('references.imported');
            importBtn.hidden = true;
        }
        catch {
            importBtn.disabled = false;
            importBtn.textContent = t('sideReader.importAndLink');
        }
    });

    const handleBookFetch = async (provider, btn) => {
        if (!currentMatch || typeof onFetchBook !== 'function') return;
        btn.disabled = true;
        try {
            let target = currentMatch;
            if (!target.itemID && typeof onImport === 'function') {
                const imported = await onImport(target);
                const resolvedItemID = imported?.importedItemID || imported?.match?.itemID || imported?.selectedMatches?.[0]?.itemID;
                if (!resolvedItemID) return;
                target = { ...target, itemID: resolvedItemID };
                currentMatch = target;
                renderMetadata(target);
            }
            await onFetchBook(provider, target);
        }
        finally {
            btn.disabled = false;
        }
    };
    zlibBtn.addEventListener('click', () => { void handleBookFetch('zlibrary', zlibBtn); });
    lgfetcherBtn.addEventListener('click', () => { void handleBookFetch('lgfetcher', lgfetcherBtn); });

    sectionSelect.addEventListener('change', () => {
        const idx = Number(sectionSelect.value);
        if (!Number.isSafeInteger(idx)) return;
        const headings = bodyBox.querySelectorAll('h1, h2, h3, h4');
        headings[idx]?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    });

    bodyBox.addEventListener('click', event => {
        openRenderedLink(event, href => {
            if (!href) return;
            if (href.startsWith('#')) {
                const id = href.slice(1);
                const anchorEl = id ? bodyBox.querySelector(`[id="${CSS.escape ? CSS.escape(id) : id}"]`) : null;
                anchorEl?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
                return;
            }
            onOpenLink?.(href);
        });
    });

    const renderMetadata = meta => {
        const title = meta?.title || currentMatch?.title || t('document.untitled');
        titleEl.textContent = title;
        const creators = Array.isArray(meta?.creators)
            ? meta.creators.filter(Boolean).slice(0, 4).join(', ')
            : (Array.isArray(meta?.authors)
                ? meta.authors.filter(Boolean).slice(0, 4).join(', ')
                : (meta?.authors || ''));
        const doi = meta?.doi || meta?.identifiers?.doi || currentMatch?.identifiers?.doi || '';
        const isbn = meta?.isbn || meta?.identifiers?.isbn || currentMatch?.identifiers?.isbn || '';
        const inText = Number(meta?.inTextCount ?? currentMatch?.inTextCount ?? 0);
        const cites = Number.isSafeInteger(meta?.citationCount)
            ? t('references.cites', { count: meta.citationCount })
            : (Number.isSafeInteger(currentMatch?.citationCount) ? t('references.cites', { count: currentMatch.citationCount }) : '');
        const inTextStr = inText > 0 ? t('references.citedInText', { count: inText }) : '';
        const parts = [creators, meta?.year || '', meta?.venue || '', doi, isbn ? `ISBN ${isbn}` : '', cites, inTextStr].filter(Boolean);
        metaEl.textContent = parts.join(' · ');
        metaEl.hidden = !parts.length;

        const hasItem = Boolean(currentMatch?.itemID || meta?.itemID);
        const hasPDF = Boolean(meta?.attachmentID || meta?.hasPDF || currentMatch?.hasPDF);
        openFullTabBtn.hidden = !hasPDF;
        openPDFBtn.hidden = !hasPDF;
        showInLibBtn.hidden = !hasItem;
        importBtn.hidden = hasItem || typeof onImport !== 'function';
        importBtn.disabled = false;
        importBtn.textContent = t('sideReader.importAndLink');
        const activeFetchers = typeof bookFetchers === 'function' ? bookFetchers() : bookFetchers;
        const showFetchers = !hasPDF && typeof onFetchBook === 'function' && (hasItem || typeof onImport === 'function');
        zlibBtn.hidden = !(showFetchers && activeFetchers?.zlibrary);
        lgfetcherBtn.hidden = !(showFetchers && activeFetchers?.lgfetcher);
        zlibBtn.textContent = t(hasItem ? 'graph.findViaZLibrary' : 'graph.importAndZLibrary');
        lgfetcherBtn.textContent = t(hasItem ? 'graph.findViaLGFetcher' : 'graph.importAndLGFetcher');

        const abstract = String(meta?.abstractNote || meta?.abstract || '').trim();
        abstractBox.replaceChildren();
        if (abstract) {
            const strong = createElement(document, 'strong', {
                textContent: `${t('sideReader.abstract')}: `,
            });
            abstractBox.append(strong, document.createTextNode(abstract));
            abstractBox.hidden = false;
        }
        else if (!hasPDF) {
            abstractBox.textContent = t('sideReader.noAbstract');
            abstractBox.hidden = false;
        }
        else {
            abstractBox.hidden = true;
        }
    };

    const populateSectionSelector = () => {
        const headings = [...bodyBox.querySelectorAll('h1, h2, h3, h4')]
            .map((el, index) => ({
                index,
                text: String(el.textContent || '').trim(),
            }))
            .filter(entry => entry.text.length > 0 && entry.text.length < 140);
        sectionSelect.replaceChildren();
        if (headings.length < 2) {
            navWrap.hidden = true;
            return;
        }
        for (const item of headings) {
            const option = createElement(document, 'option', {
                value: String(item.index),
                textContent: item.text,
            });
            sectionSelect.appendChild(option);
        }
        navWrap.hidden = false;
    };

    const openMatch = async (match, loader) => {
        if (!match) return;
        abortInFlight();
        const seq = ++activeLoadSeq;
        const controller = typeof AbortController === 'function'
            ? new AbortController()
            : { signal: undefined, abort() {} };
        currentController = controller;
        currentLoader = loader;
        currentMatch = { ...match };
        activeMode = 'dinhtree';
        pdfPageIndex = 0;
        pdfNumPages = 0;

        bodyBox.replaceChildren();
        pdfBox.replaceChildren();
        navWrap.hidden = true;
        pdfToolbar.hidden = true;
        modeSwitch.hidden = true;
        sectionSelect.replaceChildren();
        scrollArea.scrollTop = 0;

        renderMetadata(match);
        statusBox.replaceChildren();
        if (match.itemID && match.hasPDF !== false) {
            statusBox.textContent = t('sideReader.loading');
            statusBox.hidden = false;
        }
        else {
            statusBox.hidden = true;
        }

        if (typeof loader !== 'function') {
            statusBox.hidden = true;
            return;
        }

        try {
            const result = await loader(match, {
                signal: controller.signal,
                onMetadata: meta => {
                    if (seq !== activeLoadSeq) return;
                    currentMatch = { ...currentMatch, ...meta };
                    renderMetadata(meta);
                },
            });
            if (seq !== activeLoadSeq || controller.signal?.aborted) {
                result?.cleanup?.();
                return;
            }
            if (!result) {
                statusBox.textContent = t('sideReader.loadError');
                statusBox.hidden = false;
                return;
            }
            activeCleanup = result.cleanup || null;
            currentResult = result;
            if (Number.isSafeInteger(result.pageCount) && result.pageCount > 0) {
                pdfNumPages = result.pageCount;
            }
            if (result.meta) {
                currentMatch = { ...currentMatch, ...result.meta };
                renderMetadata(result.meta);
            }
            if (result.markdown) {
                statusBox.hidden = true;
                appendRenderedMarkdown(
                    bodyBox,
                    result.markdown,
                    result.resolveImageURL,
                    false,
                    t
                );
                populateSectionSelector();
            }
            else if (result.renderPDFPage && pdfNumPages > 0) {
                statusBox.hidden = true;
                activeMode = 'pdf';
                void renderCurrentPDFPage();
            }
            else if (currentMatch?.itemID) {
                statusBox.replaceChildren();
                statusBox.textContent = t('sideReader.noPDF');
                if (typeof onRetryPDF === 'function') {
                    const retryBtn = createElement(document, 'button', {
                        className: 'mktero-side-reader-btn',
                        type: 'button',
                        textContent: t('reference.retryPDF'),
                    });
                    retryBtn.style.marginLeft = '8px';
                    retryBtn.addEventListener('click', () => onRetryPDF(currentMatch));
                    statusBox.appendChild(retryBtn);
                }
                statusBox.hidden = false;
            }
            else {
                statusBox.hidden = true;
            }
            syncModeUI();
        }
        catch (error) {
            if (seq !== activeLoadSeq || error?.name === 'AbortError' || controller.signal?.aborted) {
                return;
            }
            statusBox.textContent = t('sideReader.loadError');
            statusBox.hidden = false;
        }
    };

    const syncLocalization = () => {
        eyebrow.textContent = t('sideReader.title');
        closeButton.title = t('sideReader.close');
        closeButton.setAttribute('aria-label', t('sideReader.close'));
        modeDinhtreeBtn.textContent = t('sideReader.modeDinhtree');
        modePDFBtn.textContent = t('sideReader.modePDF');
        openFullTabBtn.textContent = t('sideReader.openFullTab');
        openPDFBtn.textContent = t('sideReader.openPDF');
        showInLibBtn.textContent = t('sideReader.showInLibrary');
        importBtn.textContent = t('sideReader.importAndLink');
        sectionSelect.setAttribute('aria-label', t('sideReader.sections'));
        prevPageBtn.setAttribute('aria-label', t('sideReader.prevPage'));
        nextPageBtn.setAttribute('aria-label', t('sideReader.nextPage'));
        zoomOutBtn.setAttribute('aria-label', t('sideReader.zoomOut'));
        zoomInBtn.setAttribute('aria-label', t('sideReader.zoomIn'));
        syncModeUI();
    };

    return {
        element: root,
        openMatch,
        close: abortInFlight,
        destroy: abortInFlight,
        syncLocalization,
        getCurrentMatch: () => currentMatch,
        setMode: mode => {
            if (mode !== 'dinhtree' && mode !== 'pdf') return;
            activeMode = mode;
            syncModeUI();
            if (mode === 'pdf' && !pdfBox.querySelector('img')) {
                void renderCurrentPDFPage();
            }
        },
    };
}

function createElement(document, tag, props = {}) {
    const el = document.createElementNS
        ? document.createElementNS(XHTML_NAMESPACE, tag)
        : document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
        if (value === undefined || value === null) continue;
        if (key === 'className') el.className = value;
        else if (key === 'textContent') el.textContent = value;
        else if (key === 'hidden') el.hidden = Boolean(value);
        else if (key in el && !key.includes('-')) {
            try { el[key] = value; } catch { el.setAttribute(key, String(value)); }
        }
        else el.setAttribute(key, String(value));
    }
    return el;
}
