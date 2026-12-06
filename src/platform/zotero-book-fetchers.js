const LGFETCHER_CONTEXT_MENU_ID = 'lgfetcher-context-menu-item';
const LGFETCHER_MANUAL_CONTEXT_MENU_ID = 'lgfetcher-manual-search-context-menu-item';
const ZLIBRARY_OPEN_SIDEBAR_MENU_ID = 'zlibrary-open-sidebar';

/**
 * Detects whether Z-Library and/or LGFetcher Zotero plugins are loaded in the
 * active Zotero runtime without adding hard dependencies on either extension.
 */
export function detectBookFetchers(zotero) {
    const win = zotero?.getMainWindow?.() || null;
    const doc = win?.document || null;
    const zlibrary = Boolean(
        zotero?.ZLibraryZotero
        || doc?.getElementById?.(ZLIBRARY_OPEN_SIDEBAR_MENU_ID)
    );
    const lgfetcher = Boolean(
        doc?.getElementById?.(LGFETCHER_CONTEXT_MENU_ID)
        || doc?.getElementById?.(LGFETCHER_MANUAL_CONTEXT_MENU_ID)
        || globalThis?.LGFetcherSidebar
        || zotero?.LGFetcherReferences
    );
    return {
        zlibrary,
        lgfetcher,
        any: zlibrary || lgfetcher,
    };
}

/**
 * Triggers LGFetcher ("Find a Copy" or "Manual ISBN/Title Search") on a Zotero item.
 */
export async function triggerLGFetcher({
    zotero,
    itemID = null,
    manual = false,
} = {}) {
    if (!zotero) throw new Error('Zotero runtime is unavailable');
    const win = zotero.getMainWindow?.() || null;
    const doc = win?.document || null;
    const pane = win?.ZoteroPane || zotero.getActiveZoteroPane?.() || null;
    let item = null;
    if (itemID !== null && itemID !== undefined && zotero.Items?.getAsync) {
        item = await zotero.Items.getAsync(itemID);
    }
    if (item && typeof pane?.selectItem === 'function') {
        await pane.selectItem(item.id);
    }
    if (win && item) {
        win._lgFetcherContextSelection = [item];
    }
    const menuID = manual ? LGFETCHER_MANUAL_CONTEXT_MENU_ID : LGFETCHER_CONTEXT_MENU_ID;
    let menuItem = doc?.getElementById?.(menuID) || null;
    if (!menuItem && doc?.getElementById) {
        // Trigger popupshowing once if LGFetcher injects context menu items lazily
        const itemMenu = doc.getElementById('zotero-itemmenu');
        if (itemMenu?.dispatchEvent && typeof win?.Event === 'function') {
            try {
                itemMenu.dispatchEvent(new win.Event('popupshowing', { bubbles: true }));
            }
            catch {}
            menuItem = doc.getElementById(menuID);
        }
    }
    if (menuItem && typeof menuItem.dispatchEvent === 'function') {
        const EventCtor = win?.Event || globalThis.Event;
        if (typeof EventCtor === 'function') {
            menuItem.dispatchEvent(new EventCtor('command', { bubbles: true }));
            return { triggered: true, provider: 'lgfetcher', itemID: item?.id ?? itemID };
        }
    }
    throw new Error('LGFetcher plugin command is unavailable');
}

/**
 * Selects the Zotero item, focuses the Z-Library item pane, and pre-fills the
 * Z-Library search field with the reference ISBN or title+author query.
 */
export async function triggerZLibrary({
    zotero,
    itemID = null,
    isbn = '',
    title = '',
    authors = [],
} = {}) {
    if (!zotero) throw new Error('Zotero runtime is unavailable');
    const win = zotero.getMainWindow?.() || null;
    const doc = win?.document || null;
    const pane = win?.ZoteroPane || zotero.getActiveZoteroPane?.() || null;
    if (itemID !== null && itemID !== undefined && typeof pane?.selectItem === 'function') {
        await pane.selectItem(itemID);
    }
    const sidebarMenu = doc?.getElementById?.(ZLIBRARY_OPEN_SIDEBAR_MENU_ID);
    if (sidebarMenu && typeof sidebarMenu.dispatchEvent === 'function') {
        const EventCtor = win?.Event || globalThis.Event;
        if (typeof EventCtor === 'function') {
            sidebarMenu.dispatchEvent(new EventCtor('command', { bubbles: true }));
        }
    }
    const query = buildZLibrarySearchQuery({ isbn, title, authors });
    const zlibraryObj = zotero.ZLibraryZotero || null;
    if (!sidebarMenu && !zlibraryObj) {
        throw new Error('Z-Library plugin is unavailable');
    }
    if (query && doc?.querySelector) {
        const schedule = win?.setTimeout?.bind(win) || setTimeout;
        schedule(() => {
            try {
                const input = doc.querySelector('#zlibrary-search input, [data-zlibrary-search] input, input[placeholder*="Z-Library" i]');
                if (input) {
                    input.value = query;
                    const EventCtor = win?.Event || globalThis.Event;
                    if (typeof EventCtor === 'function') {
                        input.dispatchEvent(new EventCtor('input', { bubbles: true }));
                    }
                    input.focus?.();
                }
            }
            catch {}
        }, 60);
    }
    return { triggered: true, provider: 'zlibrary', itemID, query };
}

export function buildZLibrarySearchQuery({ isbn = '', title = '', authors = [] } = {}) {
    const cleanISBN = String(isbn || '').replace(/[^0-9Xx]/gu, '').trim();
    if (cleanISBN) return cleanISBN;
    const cleanTitle = String(title || '').replace(/\s+/g, ' ').trim();
    const firstAuthor = Array.isArray(authors) && authors.length ? String(authors[0] || '').trim() : '';
    const surname = firstAuthor
        ? (firstAuthor.includes(',') ? firstAuthor.split(',')[0].trim() : firstAuthor.split(/\s+/u).at(-1))
        : '';
    return [cleanTitle, surname].filter(Boolean).join(' ').slice(0, 160).trim();
}

/**
 * Triggers Zotero's built-in "Find Available PDF" (findFilesForSelectedItems)
 * for an in-library item, skipping gracefully when a PDF is already attached.
 */
export async function triggerZoteroFindFullText({
    zotero,
    itemID = null,
} = {}) {
    if (!zotero) throw new Error('Zotero runtime is unavailable');
    if (itemID === null || itemID === undefined) {
        throw new Error('A Zotero itemID is required');
    }
    const item = await zotero.Items?.getAsync?.(itemID)
        || zotero.Items?.get?.(itemID)
        || null;
    if (item && typeof item.getAttachments === 'function') {
        const attIDs = item.getAttachments() || [];
        for (const attID of attIDs) {
            const att = zotero.Items?.get?.(attID) || await zotero.Items?.getAsync?.(attID);
            if (att?.isPDFAttachment?.() || /\.pdf$/i.test(String(att?.getField?.('title') || ''))) {
                return { triggered: false, alreadyHadPDF: true, provider: 'zotero-find-full-text', itemID };
            }
        }
    }
    const win = zotero.getMainWindow?.() || null;
    const pane = win?.ZoteroPane || zotero.getActiveZoteroPane?.() || null;
    if (pane && typeof pane.selectItem === 'function') {
        await pane.selectItem(itemID);
    }
    if (pane && typeof pane.findFilesForSelectedItems === 'function') {
        await pane.findFilesForSelectedItems();
        return { triggered: true, alreadyHadPDF: false, provider: 'zotero-find-full-text', itemID };
    }
    const doc = win?.document || null;
    const menuItem = doc?.querySelector?.('.zotero-menuitem-find-file');
    if (menuItem && typeof menuItem.dispatchEvent === 'function') {
        const EventCtor = win?.Event || globalThis.Event;
        if (typeof EventCtor === 'function') {
            menuItem.dispatchEvent(new EventCtor('command', { bubbles: true }));
            return { triggered: true, alreadyHadPDF: false, provider: 'zotero-find-full-text', itemID };
        }
    }
    throw new Error('Zotero Find Available PDF command is unavailable');
}

/**
 * Discovers enabled item-menu Actions & Tags rules configured by the user in Zotero prefs.
 * Does not hardcode or invoke any URL directly — reads user-registered Zotero preferences only.
 */
export function detectActionsTagsRules(zotero, services = globalThis.Services) {
    const rules = [];
    const seen = new Set();
    const parseRule = (ruleID, rawJSON) => {
        if (!rawJSON || typeof rawJSON !== 'string') return;
        try {
            const obj = JSON.parse(rawJSON);
            if (!obj || obj.enabled === false) return;
            const isItemAction = obj.event === 0 || obj.showInMenu?.item === true;
            if (!isItemAction) return;
            const id = String(ruleID || '').trim();
            const name = String(obj.name || obj.menu || id).trim();
            const menu = String(obj.menu || obj.name || '').trim();
            if (!id || seen.has(id)) return;
            seen.add(id);
            rules.push({
                id,
                name,
                menu,
                shortcut: String(obj.shortcut || ''),
            });
        }
        catch {
            // Skip malformed Actions & Tags rule entry
        }
    };

    if (typeof zotero?.ActionsTags?.listRules === 'function') {
        try {
            for (const entry of zotero.ActionsTags.listRules() || []) {
                parseRule(entry?.id, typeof entry === 'string' ? entry : JSON.stringify(entry));
            }
        }
        catch {}
    }

    try {
        const branch = services?.prefs?.getBranch?.('extensions.actionsTags.rules.');
        if (branch && typeof branch.getChildList === 'function') {
            const keys = branch.getChildList('') || [];
            for (const key of keys) {
                const raw = branch.getStringPref
                    ? branch.getStringPref(key, '')
                    : branch.getCharPref?.(key, '');
                parseRule(key, raw);
            }
        }
    }
    catch {}

    return rules.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Executes a user-selected Actions & Tags item rule via Zotero's item context menu
 * after selecting the target item.
 */
export async function triggerActionsTagsRule({
    zotero,
    ruleID = '',
    itemID = null,
    services = globalThis.Services,
} = {}) {
    if (!zotero) throw new Error('Zotero runtime is unavailable');
    if (!ruleID) throw new Error('An Actions & Tags rule ID is required');
    const rules = detectActionsTagsRules(zotero, services);
    const rule = rules.find(r => r.id === ruleID);
    if (!rule) {
        throw new Error(`Actions & Tags rule "${ruleID}" is not enabled or not found`);
    }
    const win = zotero.getMainWindow?.() || null;
    const doc = win?.document || null;
    const pane = win?.ZoteroPane || zotero.getActiveZoteroPane?.() || null;
    if (itemID !== null && itemID !== undefined && typeof pane?.selectItem === 'function') {
        await pane.selectItem(itemID);
    }
    const findMenuItem = () => {
        if (!doc) return null;
        const itemMenu = doc.getElementById?.('zotero-itemmenu');
        const searchRoot = itemMenu || doc;
        const all = [...(searchRoot.querySelectorAll?.('menuitem') || [])];
        const targetLabels = [rule.menu, rule.name, rule.id].filter(Boolean).map(s => s.toLowerCase());
        return all.find(el => {
            const id = String(el.getAttribute?.('id') || '').toLowerCase();
            const label = String(el.getAttribute?.('label') || el.textContent || '').trim().toLowerCase();
            return targetLabels.some(t => (label && label === t) || (id && id.includes(rule.id.toLowerCase())));
        }) || null;
    };

    let menuItem = findMenuItem();
    if (!menuItem && doc?.getElementById) {
        const itemMenu = doc.getElementById('zotero-itemmenu');
        if (itemMenu?.dispatchEvent && typeof win?.Event === 'function') {
            try {
                itemMenu.dispatchEvent(new win.Event('popupshowing', { bubbles: true }));
            }
            catch {}
            menuItem = findMenuItem();
        }
    }
    if (menuItem && typeof menuItem.dispatchEvent === 'function') {
        const EventCtor = win?.Event || globalThis.Event;
        if (typeof EventCtor === 'function') {
            menuItem.dispatchEvent(new EventCtor('command', { bubbles: true }));
            return { triggered: true, provider: 'actions-tags', ruleID: rule.id, ruleName: rule.name, itemID };
        }
    }
    throw new Error(`Actions & Tags menu item for "${rule.name}" is unavailable`);
}
