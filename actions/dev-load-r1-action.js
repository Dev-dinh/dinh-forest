result = (async () => {
    const text = await IOUtils.readUTF8(PathUtils.join(root, 'r1-action.json'));
    const packageData = JSON.parse(text);
    const key = 'dinhtree-sdt-linked-export-r1';
    const action = packageData.actions?.[key];
    const manager = Zotero.ActionsTags?.api?.actionManager;
    if (!manager) throw new Error('Actions & Tags actionManager unavailable');
    if (!action) throw new Error('r1 action package is invalid');
    manager.updateAction(action, key);
    const loaded = manager.getActions(key);
    return {
        loaded: Boolean(loaded),
        key,
        name: loaded?.name,
        enabled: loaded?.enabled,
        readerMenu: loaded?.showInMenu?.reader,
        hasAPI: Boolean(Zotero.ActionsTags?.api?.actionManager),
    };
})();
