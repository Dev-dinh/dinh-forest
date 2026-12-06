const ZOTERO_10_0 = /^10\.0(?:\.|$)/u;

export function createZoteroSDTSource({ zoteroVersion = '' } = {}) {
    return {
        async load(reader, { signal } = {}) {
            if (reader?.type !== 'pdf' || !reader?._internalReader) {
                throw sdtError(
                    'SDT_READER_UNAVAILABLE',
                    'A Zotero PDF reader is required'
                );
            }
            throwIfAborted(signal);
            const internal = reader._internalReader;
            let modelError = null;
            if (typeof internal.getSDTReader === 'function') {
                try {
                    const packReader = await internal.getSDTReader();
                    throwIfAborted(signal);
                    if (typeof packReader?.materialize === 'function') {
                        const structure = await packReader.materialize();
                        throwIfAborted(signal);
                        if (isPDFSDTStructure(structure)) {
                            let assets = [];
                            try {
                                assets = await extractSDTFigures(internal);
                            } catch (e) {}
                            return {
                                mode: 'model',
                                structure,
                                dom: cloneSDTDocument(internal),
                                getBlockCrops: createCropReader(internal, structure),
                                assets,
                            };
                        }
                        modelError = sdtError(
                            'SDT_MODEL_UNSUPPORTED',
                            'The Zotero SDT document is unsupported'
                        );
                    }
                }
                catch (error) {
                    if (error?.name === 'AbortError') throw error;
                    modelError = error;
                }
            }
            let assets = [];
            try {
                assets = await extractSDTFigures(internal);
            } catch (e) {}
            const dom = cloneSDTDocument(internal);
            if (dom && ZOTERO_10_0.test(String(zoteroVersion || ''))) {
                return {
                    mode: 'dom',
                    structure: null,
                    dom,
                    getBlockCrops: null,
                    assets,
                    warning: modelError ? 'SDT_MODEL_FALLBACK' : '',
                };
            }
            const error = sdtError(
                'SDT_CONTENT_UNAVAILABLE',
                'Zotero Reading Mode content is unavailable'
            );
            if (modelError) error.cause = modelError;
            throw error;
        },
    };
}

export function isPDFSDTStructure(structure) {
    return Boolean(structure
        && typeof structure === 'object'
        && /^1\./u.test(String(structure.schemaVersion || ''))
        && structure.metadata?.processor?.type === 'pdf'
        && Array.isArray(structure.catalog?.outline)
        && Array.isArray(structure.catalog?.pages)
        && Array.isArray(structure.content));
}

function createCropReader(internal, structure) {
    const provider = internal?._primaryView
        ?.createSDTBlockCropProvider?.(structure);
    if (typeof provider !== 'function') return null;
    return ref => {
        throwIfInvalidRef(ref);
        const crops = provider([...ref]);
        return Array.isArray(crops) ? crops : [];
    };
}

function cloneSDTDocument(internal) {
    const document = internal?._primarySDTView?._iframeDocument;
    const content = document?.getElementById?.('sdt-content');
    if (!content?.cloneNode) return null;
    const clone = content.cloneNode(true);
    for (const unsafe of clone.querySelectorAll?.('script, style, noscript') || []) {
        unsafe.remove?.();
    }
    return clone;
}

function throwIfInvalidRef(ref) {
    if (!Array.isArray(ref) || !ref.length
        || ref.some(part => !Number.isSafeInteger(part) || part < 0)) {
        throw new TypeError('An SDT block ref path is required');
    }
}

function throwIfAborted(signal) {
    if (!signal?.aborted) return;
    const error = new Error('SDT export aborted');
    error.name = 'AbortError';
    throw error;
}

function sdtError(code, message) {
    return Object.assign(new Error(message), { code });
}

export function decodeBase64DataURI(uri) {
    if (!uri || typeof uri !== 'string') return null;
    const comma = uri.indexOf(',');
    if (comma < 0) return null;
    const payload = uri.slice(comma + 1);
    if (/;base64/i.test(uri.slice(0, comma))) {
        if (typeof atob === 'function') {
            const binary = atob(payload);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
            return bytes;
        }
        if (typeof Buffer !== 'undefined') {
            return new Uint8Array(Buffer.from(payload, 'base64'));
        }
    }
    return new TextEncoder().encode(decodeURIComponent(payload));
}

export async function extractSDTFigures(internal, { maxFigures = 200 } = {}) {
    const sdtView = internal?._primarySDTView;
    const sdtDoc = sdtView?._iframeDocument;
    if (!sdtDoc) return [];
    const figureSelector = '.sdt-source-crop, figure, img.sdt-figure, canvas.sdt-figure';
    const figures = Array.from(sdtDoc.querySelectorAll?.(figureSelector) || []);
    if (!figures.length) return [];

    for (const fig of figures) {
        if (fig.getAttribute?.('data-source-crop-state') !== 'loaded') {
            try {
                if (typeof sdtView._loadSourceCrop === 'function') {
                    await sdtView._loadSourceCrop(fig);
                }
            } catch {}
        }
    }

    const assets = [];
    let figIndex = 0;
    for (const fig of figures) {
        if (figIndex >= maxFigures) break;
        const img = fig.querySelector?.('img') || (fig.tagName?.toLowerCase() === 'img' ? fig : null);
        const canvas = fig.querySelector?.('canvas') || (fig.tagName?.toLowerCase() === 'canvas' ? fig : null);
        const svg = fig.querySelector?.('svg') || (fig.tagName?.toLowerCase() === 'svg' ? fig : null);
        let src = img?.currentSrc || img?.src || img?.getAttribute?.('data-src') || '';
        if (!src && canvas && typeof canvas.toDataURL === 'function') {
            try { src = canvas.toDataURL('image/png'); } catch {}
        }
        let bytes = null;
        let ext = 'png';
        if (svg) {
            try {
                const clone = svg.cloneNode(true);
                if (!clone.getAttribute?.('xmlns')) clone.setAttribute?.('xmlns', 'http://www.w3.org/2000/svg');
                const XMLSerializerType = globalThis.XMLSerializer || internal?._primaryView?._iframeWindow?.XMLSerializer;
                if (XMLSerializerType) {
                    const svgString = new XMLSerializerType().serializeToString(clone);
                    bytes = new TextEncoder().encode(svgString);
                    ext = 'svg';
                }
            } catch {}
        }
        else if (src && src.startsWith('data:')) {
            bytes = decodeBase64DataURI(src);
            const mime = src.match(/^data:image\/([^;,]+)/i)?.[1] || '';
            ext = /jpe?g/i.test(mime) ? 'jpg' : (/webp/i.test(mime) ? 'webp' : 'png');
        }
        else if (img && (img.naturalWidth || img.width)) {
            try {
                const offscreen = fig.ownerDocument?.createElement('canvas')
                    || globalThis.document?.createElement('canvas');
                if (offscreen) {
                    offscreen.width = img.naturalWidth || img.width;
                    offscreen.height = img.naturalHeight || img.height;
                    const ctx = offscreen.getContext('2d');
                    ctx.drawImage(img, 0, 0);
                    const dataUrl = offscreen.toDataURL('image/png');
                    if (dataUrl && dataUrl.startsWith('data:')) {
                        bytes = decodeBase64DataURI(dataUrl);
                        ext = 'png';
                    }
                }
            } catch {}
        }
        if (bytes) {
            figIndex++;
            const fname = `fig_${String(figIndex).padStart(3, '0')}.${ext}`;
            const alt = fig.getAttribute?.('aria-label') || img?.getAttribute?.('alt') || `Figure ${figIndex}`;
            const mimeType = ext === 'svg' ? 'image/svg+xml' : (ext === 'jpg' ? 'image/jpeg' : 'image/png');
            assets.push({
                path: `images/${fname}`,
                fname,
                mimeType,
                data: bytes,
                alt,
            });
            fig.setAttribute?.('data-asset-path', `images/${fname}`);
        }
    }
    return assets;
}
