export const DEFAULT_LOCAL_OCR_URL = 'http://127.0.0.1:8765';
export const LOCAL_OCR_ENABLED_PREF = 'extensions.mktero.localOcr.enabled';
export const LOCAL_OCR_URL_PREF = 'extensions.mktero.localOcr.url';

const HEALTH_CACHE_TTL_MS = 30_000;
const MAX_LATEX_LENGTH = 4_096;
const MAX_HTML_LENGTH = 262_144;

export function readLocalOcrSettings(zotero) {
    let enabled = false;
    let endpoint = DEFAULT_LOCAL_OCR_URL;
    try {
        enabled = Boolean(zotero?.Prefs?.get?.(LOCAL_OCR_ENABLED_PREF, true));
    }
    catch {
        enabled = false;
    }
    try {
        const raw = zotero?.Prefs?.get?.(LOCAL_OCR_URL_PREF, true);
        if (typeof raw === 'string' && raw.trim()) {
            endpoint = normalizeLoopbackOrLocalURL(raw.trim()) || DEFAULT_LOCAL_OCR_URL;
        }
    }
    catch {
        endpoint = DEFAULT_LOCAL_OCR_URL;
    }
    return { enabled, endpoint };
}

export function createLocalOnnxOcrClient({
    endpoint = DEFAULT_LOCAL_OCR_URL,
    enabled = false,
    getSettings = null,
    fetchImpl = globalThis.fetch,
    createAbortController = () => new AbortController(),
    healthTimeoutMs = 250,
    ocrTimeoutMs = 15_000,
    now = () => Date.now(),
} = {}) {
    let cachedHealth = null;

    const currentConfig = () => {
        const dynamic = typeof getSettings === 'function' ? getSettings() : null;
        const isEnabled = Boolean(dynamic ? dynamic.enabled : enabled);
        const rawEndpoint = dynamic?.endpoint ?? endpoint;
        const base = normalizeLoopbackOrLocalURL(rawEndpoint) || '';
        return { enabled: isEnabled && Boolean(base), endpoint: base };
    };

    const timedFetch = async (url, init, timeoutMs, externalSignal) => {
        if (typeof fetchImpl !== 'function') return null;
        if (externalSignal?.aborted) return null;
        const controller = createAbortController();
        const onAbort = () => controller.abort();
        externalSignal?.addEventListener?.('abort', onAbort, { once: true });
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            return await fetchImpl(url, { ...init, signal: controller.signal });
        }
        catch {
            return null;
        }
        finally {
            clearTimeout(timer);
            externalSignal?.removeEventListener?.('abort', onAbort);
        }
    };

    async function checkHealth({ signal, force = false } = {}) {
        const config = currentConfig();
        if (!config.enabled) return false;
        const ts = now();
        if (!force
            && cachedHealth
            && cachedHealth.endpoint === config.endpoint
            && ts - cachedHealth.at < HEALTH_CACHE_TTL_MS) {
            return cachedHealth.ok;
        }
        const res = await timedFetch(`${config.endpoint}/health`, {
            method: 'GET',
        }, healthTimeoutMs, signal);
        let ok = false;
        if (res?.ok) {
            try {
                const payload = await res.json();
                ok = payload?.ok === true || payload?.status === 'ok';
            }
            catch {
                ok = true;
            }
        }
        cachedHealth = { ok, at: now(), endpoint: config.endpoint };
        return ok;
    }

    async function recognizeEquationPNG(pngBytes, { signal } = {}) {
        const config = currentConfig();
        if (!config.enabled || !pngBytes?.byteLength) return null;
        const healthy = await checkHealth({ signal });
        if (!healthy) return null;
        const res = await timedFetch(`${config.endpoint}/ocr/equation`, {
            method: 'POST',
            headers: { 'Content-Type': 'image/png' },
            body: pngBytes,
        }, ocrTimeoutMs, signal);
        if (!res?.ok) return null;
        try {
            const payload = await res.json();
            return sanitizeRecognizedLatex(payload?.latex);
        }
        catch {
            return null;
        }
    }

    async function recognizeTablePNG(pngBytes, { signal } = {}) {
        const config = currentConfig();
        if (!config.enabled || !pngBytes?.byteLength) return null;
        const healthy = await checkHealth({ signal });
        if (!healthy) return null;
        const res = await timedFetch(`${config.endpoint}/ocr/table`, {
            method: 'POST',
            headers: { 'Content-Type': 'image/png' },
            body: pngBytes,
        }, ocrTimeoutMs, signal);
        if (!res?.ok) return null;
        try {
            const payload = await res.json();
            return sanitizeRecognizedTableHTML(payload?.html);
        }
        catch {
            return null;
        }
    }

    return {
        checkHealth,
        recognizeEquationPNG,
        recognizeTablePNG,
    };
}

export function sanitizeRecognizedLatex(value) {
    if (typeof value !== 'string') return null;
    let trimmed = value.trim();
    if (!trimmed) return null;
    trimmed = trimmed
        .replace(/^\$\$\s*/u, '')
        .replace(/\s*\$\$$/u, '')
        .replace(/^\\\[\s*/u, '')
        .replace(/\s*\\\]$/u, '')
        .trim();
    if (!trimmed || trimmed.length > MAX_LATEX_LENGTH) return null;
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(trimmed)) {
        return null;
    }
    return trimmed;
}

export function sanitizeRecognizedTableHTML(value) {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > MAX_HTML_LENGTH) return null;
    if (!/<table\b[^>]*>[\s\S]*<\/table>/iu.test(trimmed)) return null;
    if (/<(?:script|style|iframe|object|embed|svg|math|form|input|link|meta)\b/iu.test(trimmed)
        || /\bon[a-z]+\s*=/iu.test(trimmed)
        || /(?:javascript|vbscript|data)\s*:/iu.test(trimmed)) {
        return null;
    }
    return trimmed;
}

function normalizeLoopbackOrLocalURL(raw) {
    if (typeof raw !== 'string' || !raw.trim()) return '';
    try {
        const url = new URL(raw.trim());
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
        const host = url.hostname.toLowerCase();
        if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
            return '';
        }
        return url.toString().replace(/\/+$/u, '');
    }
    catch {
        return '';
    }
}
