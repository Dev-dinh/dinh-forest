import {
    constrainExportDirectoryName,
    createMarkdownExportDirectoryName,
    createMarkdownExportPlan,
    markdownExportTemporarySuffix,
} from '../markdown/markdown-export.js';
import {
    createObsidianAuthorYearDirectoryName,
    createObsidianDocumentMetadata,
    createObsidianNote,
    createObsidianTablesFiguresNote,
    resolveObsidianOutputRoot,
    separateObsidianImageCaptions,
    DEFAULT_OBSIDIAN_SUBDIRECTORY,
} from '../markdown/obsidian-note.js';
import {
    createObsidianCitationMapNote,
    enrichMarkdownForObsidian,
} from '../markdown/obsidian-markdown-enricher.js';
import { normalizeForFolderMatch } from '../markdown/obsidian-lit-map.js';
import { translateEnglish } from '../i18n/localization.js';

export function createZoteroMarkdownExporter({
    createFilePicker,
    ioUtils,
    pathUtils,
    createID,
    translate = translateEnglish,
    isWindows = false,
    now = () => new Date(),
    getVaultPath = null,
    getSubdirectory = () => DEFAULT_OBSIDIAN_SUBDIRECTORY,
}) {
    if (typeof createFilePicker !== 'function') {
        throw new TypeError('A Zotero file picker factory is required');
    }
    if (!ioUtils || !pathUtils) {
        throw new TypeError('Zotero file adapters are required');
    }
    if (typeof createID !== 'function') {
        throw new TypeError('A Markdown export ID factory is required');
    }
    if (typeof isWindows !== 'boolean') {
        throw new TypeError('A Windows platform flag is required');
    }
    return {
        // A batch resolves the destination folder once and then passes it to
        // every document, so a hundred papers do not mean a hundred folder
        // pickers. `null` means the user cancelled the picker.
        async resolveDirectory({ ownerWindow } = {}) {
            return pickExportDirectory({
                createFilePicker,
                translate,
                ownerWindow,
            });
        },

        async export({
            ownerWindow,
            directory = '',
            title,
            markdown,
            assets,
            assetBasePath,
            metadata = null,
            references = [],
            citedBy = [],
            annotations = [],
            localMatches = null,
            enrichBundle = false,
        }) {
            const selectedDirectory = typeof directory === 'string' && directory
                ? directory
                : await pickExportDirectory({
                    createFilePicker,
                    translate,
                    ownerWindow,
                });
            if (selectedDirectory === null) return { status: 'cancelled' };
            if (enrichBundle && metadata) {
                return writeDeLoeckerBundle({
                    title,
                    markdown,
                    assets,
                    assetBasePath,
                    metadata,
                    references,
                    citedBy,
                    annotations,
                    localMatches,
                    selectedDirectory,
                    createID,
                    ioUtils,
                    pathUtils,
                    translate,
                    now,
                    getVaultPath,
                    getSubdirectory,
                });
            }
            return writeMarkdownDocument({
                title,
                markdown,
                assets,
                assetBasePath,
                selectedDirectory,
                createID,
                ioUtils,
                pathUtils,
                translate,
                isWindows,
            });
        },
    };
}

async function pickExportDirectory({ createFilePicker, translate, ownerWindow }) {
    const picker = createFilePicker();
    picker.init(
        ownerWindow,
        translate('viewer.exportMarkdownDialogTitle'),
        picker.modeGetFolder
    );
    const result = await picker.show();
    if (result === picker.returnCancel) return null;
    const selectedDirectory = String(picker.file || '');
    if (!selectedDirectory) {
        throw new Error('The Markdown export directory is unavailable');
    }
    return selectedDirectory;
}

async function writeMarkdownDocument({
    title,
    markdown,
    assets,
    assetBasePath,
    selectedDirectory,
    createID,
    ioUtils,
    pathUtils,
    translate,
    isWindows,
}) {
    const plan = createMarkdownExportPlan({
        markdown,
        assets,
        assetBasePath,
        assetDirectoryName: 'assets',
    });
    const exportID = normalizeExportID(createID());
    const temporarySuffix = markdownExportTemporarySuffix(exportID);
    const join = (...parts) => pathUtils.join(...parts);
    let preferredDocumentName = createMarkdownExportDirectoryName(
        title,
        translate('viewer.exportMarkdownDefaultFileName')
    );
    if (isWindows) {
        preferredDocumentName = constrainExportDirectoryName({
            preferredName: preferredDocumentName,
            parentPath: selectedDirectory,
            join,
            temporarySuffix,
            assetRelativePaths: plan.assets.map(asset => (
                asset.relativePath
            )),
        });
    }
    let directoryPath = null;
    let outputPath = null;
    let assetDirectoryPath = null;
    let temporaryMarkdownPath = null;
    let createdDocumentDirectory = false;
    try {
        const available = await createAvailableExportDirectory({
            directory: selectedDirectory,
            preferredName: preferredDocumentName,
            ioUtils,
            pathUtils,
        });
        directoryPath = available.path;
        createdDocumentDirectory = true;
        outputPath = pathUtils.join(
            directoryPath,
            available.name + '.md'
        );
        temporaryMarkdownPath = outputPath + temporarySuffix;
        if (plan.assets.length) {
            assetDirectoryPath = pathUtils.join(directoryPath, 'assets');
            await ioUtils.makeDirectory(assetDirectoryPath, {
                ignoreExisting: false,
            });
            await writeExportAssets(
                assetDirectoryPath,
                plan.assets,
                ioUtils,
                pathUtils
            );
        }
        await ioUtils.writeUTF8(outputPath, plan.markdown, {
            tmpPath: temporaryMarkdownPath,
        });
    }
    catch (error) {
        if (temporaryMarkdownPath) {
            await ioUtils.remove(temporaryMarkdownPath, {
                ignoreAbsent: true,
            }).catch(() => {});
        }
        if (createdDocumentDirectory) {
            await ioUtils.remove(directoryPath, {
                recursive: true,
                ignoreAbsent: true,
            }).catch(() => {});
        }
        throw error;
    }
    return {
        status: 'exported',
        path: outputPath,
        assetDirectoryPath,
        assetCount: plan.assets.length,
    };
}

async function createAvailableExportDirectory({
    directory,
    preferredName,
    ioUtils,
    pathUtils,
}) {
    for (let index = 1; index <= 1_000; index += 1) {
        const name = index === 1
            ? preferredName
            : preferredName + '-' + index;
        const candidate = pathUtils.join(directory, name);
        if (await ioUtils.exists(candidate)) continue;
        try {
            await ioUtils.makeDirectory(candidate, {
                ignoreExisting: false,
            });
            return { name, path: candidate };
        }
        catch (error) {
            if (await ioUtils.exists(candidate)) continue;
            throw error;
        }
    }
    throw new Error('No safe Markdown export asset directory is available');
}

async function writeExportAssets(rootPath, assets, ioUtils, pathUtils) {
    const createdDirectories = new Set();
    for (const asset of assets) {
        const segments = asset.relativePath.split('/');
        if (segments.length > 1) {
            const directory = pathUtils.join(
                rootPath,
                ...segments.slice(0, -1)
            );
            if (!createdDirectories.has(directory)) {
                await ioUtils.makeDirectory(directory, {
                    ignoreExisting: true,
                });
                createdDirectories.add(directory);
            }
        }
        await ioUtils.write(
            pathUtils.join(rootPath, ...segments),
            asset.data
        );
    }
}

async function writeDeLoeckerBundle({
    title,
    markdown,
    assets,
    assetBasePath,
    metadata,
    references = [],
    citedBy = [],
    annotations = [],
    localMatches = null,
    selectedDirectory,
    createID,
    ioUtils,
    pathUtils,
    translate,
    now,
    getVaultPath,
    getSubdirectory,
}) {
    const exportedAt = now();
    const noteMetadata = createObsidianDocumentMetadata({
        ...metadata,
        title: metadata?.title || title,
        exportedAt,
        readingStatus: 'unread',
    });
    const plan = createMarkdownExportPlan({
        markdown,
        assets,
        assetBasePath,
        assetDirectoryName: '_attachments',
    });
    let vaultPaperFolders = new Map();
    try {
        const vault = typeof getVaultPath === 'function' ? String(getVaultPath() || '').trim() : '';
        if (vault && await ioUtils.exists(pathUtils.join(vault, '.obsidian'))) {
            const { outputRoot } = resolveObsidianOutputRoot(vault, getSubdirectory(), pathUtils.join);
            const children = typeof ioUtils.getChildren === 'function' ? await ioUtils.getChildren(outputRoot) : [];
            for (const childPath of Array.isArray(children) ? children : []) {
                const folderName = pathUtils.filename ? pathUtils.filename(childPath) : String(childPath).split(/[\\/]/u).pop();
                if (!folderName || folderName.startsWith('_') || folderName.startsWith('.')) continue;
                const key = normalizeForFolderMatch(folderName.replace(/^[^_]*_\s*/u, ''));
                if (key.length >= 10 && !vaultPaperFolders.has(key)) {
                    vaultPaperFolders.set(key, folderName);
                }
            }
        }
    }
    catch {}

    const separated = separateObsidianImageCaptions(plan.markdown);
    const enrichedBody = enrichMarkdownForObsidian({
        markdown: separated,
        references,
        annotations,
        localMatches: localMatches instanceof Map ? localMatches : new Map(),
        vaultPaperFolders,
    });
    const preferred = createObsidianAuthorYearDirectoryName(
        noteMetadata,
        translate('viewer.exportMarkdownDefaultFileName')
    );
    const exportID = normalizeExportID(createID());
    const temporarySuffix = markdownExportTemporarySuffix(exportID);
    const available = await createAvailableExportDirectory({
        directory: selectedDirectory,
        preferredName: preferred,
        ioUtils,
        pathUtils,
    });
    const directoryPath = available.path;
    const outputPath = pathUtils.join(directoryPath, available.name + '.md');
    let assetDirectoryPath = null;
    let tablesFiguresPath = null;
    let citationMapPath = null;

    if (plan.assets.length) {
        assetDirectoryPath = pathUtils.join(directoryPath, '_attachments');
        await ioUtils.makeDirectory(assetDirectoryPath, { ignoreExisting: false });
        await writeExportAssets(assetDirectoryPath, plan.assets, ioUtils, pathUtils);
    }
    await ioUtils.writeUTF8(
        outputPath,
        createObsidianNote({ ...noteMetadata, readingStatus: 'unread' }, enrichedBody),
        { tmpPath: outputPath + temporarySuffix }
    );
    const companion = createObsidianTablesFiguresNote(noteMetadata, enrichedBody, available.name);
    if (companion) {
        tablesFiguresPath = pathUtils.join(directoryPath, `${available.name} - Tables & Figures.md`);
        await ioUtils.writeUTF8(tablesFiguresPath, companion, { tmpPath: tablesFiguresPath + temporarySuffix });
    }
    if (references.length || citedBy.length) {
        const cmap = createObsidianCitationMapNote({
            metadata: noteMetadata,
            references,
            citedBy,
            localMatches: localMatches instanceof Map ? localMatches : new Map(),
            vaultPaperFolders,
            mainFileStem: available.name,
            exportedAt,
        });
        if (cmap) {
            citationMapPath = pathUtils.join(directoryPath, `${available.name} - Citation Map.md`);
            await ioUtils.writeUTF8(citationMapPath, cmap, { tmpPath: citationMapPath + temporarySuffix });
        }
    }
    return {
        status: 'exported',
        path: outputPath,
        tablesFiguresPath,
        citationMapPath,
        assetDirectoryPath,
        assetCount: plan.assets.length,
    };
}

function normalizeExportID(value) {
    const id = String(value || '');
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
        throw new Error('The Markdown export request ID is invalid');
    }
    return id;
}
