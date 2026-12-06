import { translateEnglish } from '../i18n/localization.js';
import {
    createLucideIcon,
    LUCIDE_ICONS,
} from '../icons/lucide-icon.js';
import { LENIN_ICON_DATA_URI } from '../icons/lenin-icon.js';
import { pdfSelectionPagesFromAnnotation } from '../core/pdf-selection-source-resolver.js';
import {
    installSelectionPopupGuard,
    pdfSelectionViewRect,
    readPdfSelectionRects,
} from './selection-popup-guard.js';

const MARKDOWN_BUTTON_SELECTOR = '.dinhtree-reader-button';
const GRAPH_BUTTON_SELECTOR = '.dinhtree-citation-graph-button';
const SELECTION_BUTTON_SELECTOR = '.dinhtree-selection-markdown-button';
const SDT_EXPORT_SELECTOR = '.dinhtree-sdt-export-control';
const BUTTON_SELECTOR = `${MARKDOWN_BUTTON_SELECTOR}, ${GRAPH_BUTTON_SELECTOR}, ${SDT_EXPORT_SELECTOR}`;
const CUSTOM_SECTIONS_SELECTOR = '.toolbar .end .custom-sections';
const TAB_ENSURE_DELAYS_MS = Object.freeze([180, 600, 1500]);

export function registerReaderToolbar({
    zotero,
    pluginID,
    iconURL = '',
    onOpen,
    onOpenSelection = null,
    isMarkdownReady = null,
    onSelectionUnresolved = null,
    onPDFReaderAvailable = null,
    onExportSDTObsidian = null,
    onExportSDTMarkdown = null,
    onError = defaultErrorHandler,
    translate = translateEnglish,
}) {
    if (!zotero?.Reader?.registerEventListener) {
        throw new Error(translate('error.readerHandlersUnavailable'));
    }

    let active = true;
    const popupGuards = new Map();
    const sdtControls = new Map();
    const notifiedReaders = new WeakSet();
    const pendingTimers = new Set();
    const wantsSDTExport = typeof onExportSDTObsidian === 'function'
        || typeof onExportSDTMarkdown === 'function';

    function clearPendingTimers() {
        const win = zotero?.getMainWindow?.() || null;
        const cancelTimer = typeof win?.clearTimeout === 'function'
            ? id => win.clearTimeout(id)
            : id => clearTimeout(id);
        for (const id of [...pendingTimers]) {
            try { cancelTimer(id); } catch {}
        }
        pendingTimers.clear();
    }

    function ensureSelectionPopupGuard(reader, doc = getReaderDocument(reader)) {
        if (!active || reader?.type !== 'pdf') return;
        for (const [existing, dispose] of [...popupGuards]) {
            if (isDeadOrClosedDocument(existing)) {
                popupGuards.delete(existing);
                try { dispose(); } catch {}
            }
        }
        if (isDeadOrClosedDocument(doc)) return;
        let hasQuery = false;
        try {
            hasQuery = typeof doc?.querySelector === 'function';
        }
        catch {
            return;
        }
        if (!hasQuery || popupGuards.has(doc)) return;
        try {
            popupGuards.set(doc, installSelectionPopupGuard({
                document: doc,
                selectionRects: () => readPdfSelectionRects(pdfViewWindow(reader)),
                viewRect: popup => pdfSelectionViewRect(
                    popup,
                    pdfViewWindow(reader)
                ),
                scrollTarget: () => pdfViewWindow(reader),
                onDispose: () => popupGuards.delete(doc),
            }));
        }
        catch (error) {
            popupGuards.delete(doc);
            // This runs while a PDF reader opens. The open handler turns any
            // exception into a "PDF conversion failed" alert, so a placement
            // failure is only logged.
            defaultErrorHandler(error);
        }
    }

    function pruneDeadSDTControls() {
        for (const [existing, dispose] of [...sdtControls]) {
            if (isDeadOrClosedDocument(existing)) {
                sdtControls.delete(existing);
                try { dispose(); } catch {}
            }
        }
    }

    function disposeSelectionPopupGuards() {
        for (const dispose of [...popupGuards.values()]) {
            try { dispose(); } catch {}
        }
        popupGuards.clear();
    }

    function disposeSDTControls() {
        for (const dispose of [...sdtControls.values()]) {
            try { dispose(); } catch {}
        }
        sdtControls.clear();
    }

    const notifyPDFReaderAvailable = reader => {
        if (!active
            || reader?.type !== 'pdf'
            || typeof onPDFReaderAvailable !== 'function') {
            return;
        }
        Promise.resolve()
            .then(() => {
                if (!active) return;
                return onPDFReaderAvailable(reader);
            })
            .catch(error => onError(error, reader));
    };
    const handler = ({
        reader,
        doc,
        append,
        suppressAvailableNotification = false,
    }) => {
        if (!active || reader?.type !== 'pdf') return;
        try {
            ensureSelectionPopupGuard(reader, doc);
            pruneDeadSDTControls();
            if (!suppressAvailableNotification) notifyPDFReaderAvailable(reader);
            if (isDeadOrClosedDocument(doc)) return;
            if (!doc.querySelector?.(MARKDOWN_BUTTON_SELECTOR)) {
                append(createToolbarButton({
                    doc,
                    reader,
                    className: 'dinhtree-reader-button',
                    icon: LUCIDE_ICONS.mktero,
                    iconURL: iconURL || LENIN_ICON_DATA_URI,
                    title: translate('toolbar.openMarkdown'),
                    ariaLabel: translate('toolbar.openMarkdownAria'),
                    onClick: () => onOpen(reader),
                    onError,
                }));
            }
            if ((typeof onExportSDTObsidian === 'function'
                    || typeof onExportSDTMarkdown === 'function')
                && supportsSDTMenu(doc)
                && !doc.querySelector?.(SDT_EXPORT_SELECTOR)) {
                try { sdtControls.get(doc)?.(); } catch {}
                const control = createSDTExportControl({
                    doc,
                    reader,
                    onExportSDTObsidian,
                    onExportSDTMarkdown,
                    translate,
                    onError,
                });
                sdtControls.set(doc, control.dispose);
                append(control.element);
            }
        }
        catch (error) {
            defaultErrorHandler(error);
        }
    };

    const selectionHandler = ({ reader, doc, params, append }) => {
        if (!active || reader?.type !== 'pdf') return;
        try {
            ensureSelectionPopupGuard(reader, doc);
            if (typeof onOpenSelection !== 'function') return;
            if (typeof isMarkdownReady === 'function' && !isMarkdownReady(reader)) return;
            const annotation = params?.annotation;
            if (!pdfSelectionPagesFromAnnotation(annotation)) return;
            if (isDeadOrClosedDocument(doc) || doc.querySelector?.(SELECTION_BUTTON_SELECTOR)) return;
            append(createSelectionButton({
                doc,
                reader,
                annotation,
                title: translate('readerSelection.openMarkdown'),
                ariaLabel: translate('readerSelection.openMarkdownAria'),
                onOpenSelection,
                onSelectionUnresolved,
                onError,
            }));
        }
        catch (error) {
            defaultErrorHandler(error);
        }
    };

    if (typeof onOpenSelection === 'function') {
        zotero.Reader.registerEventListener(
            'renderTextSelectionPopup',
            selectionHandler,
            pluginID
        );
    }
    zotero.Reader.registerEventListener('renderToolbar', handler, pluginID);

    const ensureOpenToolbars = ({ replaceExisting = false } = {}) => {
        if (!active) return;
        injectOpenReaderToolbars(
            zotero,
            handler,
            notifyPDFReaderAvailable,
            ensureSelectionPopupGuard,
            {
                replaceExisting,
                wantsSDTExport,
                notifiedReaders,
            }
        );
    };

    const scheduleEnsureToolbars = () => {
        if (!active) return;
        ensureOpenToolbars({ replaceExisting: false });
        clearPendingTimers();
        const win = zotero?.getMainWindow?.() || null;
        const scheduleTimer = typeof win?.setTimeout === 'function'
            ? (fn, ms) => win.setTimeout(fn, ms)
            : (fn, ms) => setTimeout(fn, ms);
        for (const delay of TAB_ENSURE_DELAYS_MS) {
            const timerID = scheduleTimer(() => {
                pendingTimers.delete(timerID);
                if (!active) return;
                ensureOpenToolbars({ replaceExisting: false });
            }, delay);
            pendingTimers.add(timerID);
        }
    };

    ensureOpenToolbars({ replaceExisting: true });

    let tabNotifierID = null;
    if (typeof zotero?.Notifier?.registerObserver === 'function') {
        try {
            tabNotifierID = zotero.Notifier.registerObserver({
                notify(event) {
                    if (!active) return;
                    if (event === 'select' || event === 'add' || event === 'modify' || event === 'load') {
                        scheduleEnsureToolbars();
                    }
                },
            }, ['tab']);
        }
        catch (error) {
            zotero.logError?.(error);
        }
    }

    return () => {
        if (!active) return;
        active = false;
        clearPendingTimers();
        if (tabNotifierID !== null && typeof zotero?.Notifier?.unregisterObserver === 'function') {
            try {
                zotero.Notifier.unregisterObserver(tabNotifierID);
            }
            catch {}
            tabNotifierID = null;
        }
        disposeSelectionPopupGuards();
        disposeSDTControls();
        removeOpenReaderToolbarButtons(zotero);
        // Zotero 9.0's public unregister method incorrectly keeps only the target
        // listener. Its plugin-ID cleanup path has the intended implementation.
        if (isZotero90(zotero.version)) {
            zotero.Reader._unregisterEventListenerByPluginID?.(pluginID);
            return;
        }
        zotero.Reader.unregisterEventListener?.('renderToolbar', handler);
        zotero.Reader.unregisterEventListener?.(
            'renderTextSelectionPopup',
            selectionHandler
        );
    };
}

function supportsSDTMenu(doc) {
    const probe = doc?.createElement?.('div');
    return Boolean(probe?.style && typeof probe.appendChild === 'function');
}

function createSDTExportControl({
    doc,
    reader,
    onExportSDTObsidian,
    onExportSDTMarkdown,
    translate,
    onError,
}) {
    const wrapper = doc.createElement('div');
    wrapper.className = 'dinhtree-sdt-export-control';
    assignInlineStyle(wrapper, { position: 'relative' });
    const trigger = doc.createElement('button');
    trigger.type = 'button';
    trigger.className = 'toolbar-button dinhtree-sdt-export-button';
    trigger.title = translate('toolbar.sdtExport');
    trigger.setAttribute('aria-label', translate('toolbar.sdtExportAria'));
    trigger.setAttribute('aria-haspopup', 'menu');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.appendChild(createLucideIcon(doc, LUCIDE_ICONS.download, {
        className: 'mktero-reader-toolbar-icon',
        size: 16,
    }));
    const menu = doc.createElement('div');
    menu.className = 'dinhtree-sdt-export-menu';
    menu.setAttribute('role', 'menu');
    menu.hidden = true;
    assignInlineStyle(menu, {
        position: 'absolute',
        insetInlineEnd: '0',
        top: '100%',
        zIndex: '1000',
        minWidth: '190px',
        padding: '4px',
        background: 'Canvas',
        color: 'CanvasText',
        border: '1px solid color-mix(in srgb, CanvasText 20%, transparent)',
        borderRadius: '6px',
        boxShadow: '0 4px 14px rgba(0,0,0,.2)',
    });
    const actions = [];
    if (typeof onExportSDTObsidian === 'function') {
        actions.push({
            label: translate('toolbar.sdtExportObsidian'),
            run: onExportSDTObsidian,
        });
    }
    if (typeof onExportSDTMarkdown === 'function') {
        actions.push({
            label: translate('toolbar.sdtExportMarkdown'),
            run: onExportSDTMarkdown,
        });
    }
    const close = ({ focus = false } = {}) => {
        menu.hidden = true;
        trigger.setAttribute('aria-expanded', 'false');
        if (focus) trigger.focus?.();
    };
    for (const action of actions) {
        const button = doc.createElement('button');
        button.type = 'button';
        button.className = 'dinhtree-sdt-export-menu-item';
        button.setAttribute('role', 'menuitem');
        button.textContent = action.label;
        assignInlineStyle(button, {
            display: 'block',
            width: '100%',
            padding: '6px 9px',
            textAlign: 'start',
            border: '0',
            borderRadius: '4px',
            background: 'transparent',
            color: 'inherit',
        });
        button.addEventListener('click', () => {
            close();
            Promise.resolve(action.run(reader)).catch(error => onError(error, reader));
        });
        menu.appendChild(button);
    }
    const toggle = () => {
        menu.hidden = !menu.hidden;
        trigger.setAttribute('aria-expanded', String(!menu.hidden));
        if (!menu.hidden) menu.querySelector?.('[role="menuitem"]')?.focus?.();
    };
    const onDocumentClick = event => {
        if (!wrapper.contains?.(event.target)) close();
    };
    const onKeyDown = event => {
        if (event.key === 'Escape') {
            event.preventDefault?.();
            close({ focus: true });
        }
    };
    trigger.addEventListener('click', toggle);
    wrapper.addEventListener('keydown', onKeyDown);
    doc.addEventListener?.('click', onDocumentClick);
    wrapper.appendChild(trigger);
    wrapper.appendChild(menu);
    return {
        element: wrapper,
        dispose() {
            doc.removeEventListener?.('click', onDocumentClick);
            wrapper.remove?.();
        },
    };
}

function assignInlineStyle(element, declarations) {
    if (!element?.style) return;
    Object.assign(element.style, declarations);
}

function createToolbarButton({
    doc,
    reader,
    className,
    icon,
    iconURL = '',
    title,
    ariaLabel,
    onClick,
    onError,
}) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = `toolbar-button ${className}`;
    if (iconURL) {
        const img = doc.createElement('img');
        img.src = iconURL;
        img.alt = '';
        img.width = 18;
        img.height = 18;
        img.className = 'mktero-reader-toolbar-icon';
        assignInlineStyle(img, {
            width: '18px',
            height: '18px',
            borderRadius: '50%',
            objectFit: 'cover',
            display: 'block',
        });
        button.appendChild(img);
    }
    else {
        button.appendChild(createLucideIcon(doc, icon, {
            className: 'mktero-reader-toolbar-icon',
            size: 16,
        }));
    }
    button.title = title;
    button.dataset.mkteroItemID = String(reader.itemID);
    button.setAttribute?.('aria-label', ariaLabel);
    button.addEventListener('click', () => {
        Promise.resolve(onClick()).catch(error => onError(error, reader));
    });
    return button;
}

function createSelectionButton({
    doc,
    reader,
    annotation,
    title,
    ariaLabel,
    onOpenSelection,
    onSelectionUnresolved,
    onError,
}) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'toolbar-button wide-button dinhtree-selection-markdown-button';
    button.textContent = title;
    button.title = title;
    button.setAttribute?.('aria-label', ariaLabel);
    button.addEventListener('click', () => {
        if (button.disabled) return;
        button.disabled = true;
        Promise.resolve(onOpenSelection(
            reader,
            annotation,
            message => reportSelection(button, message, reader, onSelectionUnresolved)
        )).then(result => {
            if (result?.status === 'opened') button.disabled = false;
        }).catch(error => onError(error, reader));
    });
    return button;
}

function reportSelection(button, message, reader, onSelectionUnresolved) {
    if (button.isConnected !== false) {
        button.textContent = message;
        button.disabled = true;
        return;
    }
    onSelectionUnresolved?.(message, reader);
}

function injectOpenReaderToolbars(
    zotero,
    handler,
    notifyPDFReaderAvailable,
    ensureSelectionPopupGuard,
    {
        replaceExisting = true,
        wantsSDTExport = false,
        notifiedReaders = null,
    } = {}
) {
    for (const reader of getOpenReaders(zotero)) {
        if (reader?.type !== 'pdf') continue;
        const alreadyNotified = Boolean(notifiedReaders?.has?.(reader));
        if (!alreadyNotified) {
            notifiedReaders?.add?.(reader);
            notifyPDFReaderAvailable(reader);
        }
        try {
            const doc = getReaderDocument(reader);
            if (!doc) continue;
            ensureSelectionPopupGuard?.(reader, doc);
            if (replaceExisting) {
                removeToolbarButtonsFromDocument(doc);
            }
            const container = doc?.querySelector?.(CUSTOM_SECTIONS_SELECTOR);
            if (!container) continue;
            if (!replaceExisting) {
                const hasMarkdown = Boolean(doc.querySelector?.(MARKDOWN_BUTTON_SELECTOR));
                const hasSDT = !wantsSDTExport
                    || !supportsSDTMenu(doc)
                    || Boolean(doc.querySelector?.(SDT_EXPORT_SELECTOR));
                if (hasMarkdown && hasSDT) continue;
            }
            handler({
                reader,
                doc,
                suppressAvailableNotification: true,
                append(element) {
                    const section = doc.createElement('div');
                    section.className = 'section';
                    section.append(element);
                    container.append(section);
                },
            });
        }
        catch (error) {
            zotero.logError?.(error);
        }
    }
}

function removeOpenReaderToolbarButtons(zotero) {
    for (const reader of getOpenReaders(zotero)) {
        try {
            const doc = getReaderDocument(reader);
            removeToolbarButtonsFromDocument(doc);
        }
        catch (error) {
            zotero.logError?.(error);
        }
    }
}

function removeToolbarButtonsFromDocument(doc) {
    for (const button of doc?.querySelectorAll?.(BUTTON_SELECTOR) || []) {
        const section = button.parentElement;
        button.remove();
        if (section?.classList?.contains('section') && !section.children.length) {
            section.remove();
        }
    }
}

function getOpenReaders(zotero) {
    return Array.isArray(zotero.Reader?._readers)
        ? zotero.Reader._readers
        : [];
}

function isDeadOrClosedDocument(doc) {
    if (!doc) return true;
    try {
        if (globalThis.Cu?.isDeadWrapper?.(doc)
            || globalThis.Components?.utils?.isDeadWrapper?.(doc)) {
            return true;
        }
        const view = doc.defaultView;
        if (view && Boolean(view.closed)) return true;
        // Touch a harmless property to catch dead wrappers without Cu
        void doc.nodeType;
        return false;
    }
    catch {
        return true;
    }
}

function getReaderDocument(reader) {
    try {
        const doc = reader?._iframeWindow?.document
            || reader?._iframe?.contentDocument
            || null;
        return isDeadOrClosedDocument(doc) ? null : doc;
    }
    catch {
        return null;
    }
}

function pdfViewWindow(reader) {
    try {
        return reader?._internalReader?._primaryView?._iframeWindow
            || reader?._primaryView?._iframeWindow
            || null;
    }
    catch {
        return null;
    }
}

function isZotero90(version) {
    return /^9\.0(?:[.-]|$)/.test(String(version || ''));
}

function defaultErrorHandler(error) {
    globalThis.Zotero?.logError?.(error);
}
