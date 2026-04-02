/* global fetch, document, window */

const logEl = document.getElementById('log');

/** True when the brand UI is visible (config has brands). Prefer over cached flags so Download uses the correct scope after load. */
function isBrandMode() {
    const row = document.getElementById('brandScopeRow');
    return !!(row && !row.classList.contains('hidden'));
}

function lsGet(key) {
    try {
        return window.localStorage ? window.localStorage.getItem(key) : null;
    } catch {
        return null;
    }
}

function lsSet(key, value) {
    try {
        if (window.localStorage) {
            window.localStorage.setItem(key, value);
        }
    } catch {
        /* ignore */
    }
}

function log(msg) {
    logEl.textContent = `${new Date().toISOString()} ${msg}\n${logEl.textContent}`;
}

async function api(path, opts = {}) {
    const headers = { ...opts.headers };
    if (opts.body && typeof opts.body === 'string') {
        headers['Content-Type'] = 'application/json';
    }
    const r = await fetch(path, { ...opts, headers });
    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await r.json().catch(() => ({})) : {};
    if (!r.ok) {
        throw new Error(data.error || r.statusText);
    }
    return data;
}

const selected = new Set();

function renderResults(products) {
    const el = document.getElementById('results');
    el.innerHTML = '';
    for (const p of products) {
        const row = document.createElement('div');
        row.className = 'row';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = selected.has(p.id);
        cb.addEventListener('change', () => {
            if (cb.checked) {
                selected.add(p.id);
            } else {
                selected.delete(p.id);
            }
        });
        const label = document.createElement('span');
        label.textContent = `${p.id} — ${p.name || '(no name)'} [${p.file}]`;
        row.appendChild(cb);
        row.appendChild(label);
        el.appendChild(row);
    }
}

function sortProfileEntries(entries) {
    return [...entries].sort((a, b) => (a[1].label || a[0]).localeCompare(b[1].label || b[0]));
}

function fillWebdavProfileSelect(sel, profiles, defaultKey) {
    sel.innerHTML = '';
    const addGroup = (label, role) => {
        const entries = sortProfileEntries(Object.entries(profiles).filter(([, v]) => v.role === role));
        if (!entries.length) {
            return;
        }
        const og = document.createElement('optgroup');
        og.label = label;
        for (const [k, v] of entries) {
            const o = document.createElement('option');
            o.value = k;
            o.textContent = `${v.label || k} (${k})`;
            if (k === defaultKey) {
                o.selected = true;
            }
            og.appendChild(o);
        }
        sel.appendChild(og);
    };
    addGroup('Staging instances', 'staging');
    addGroup('Sandboxes', 'sandbox');
    if (!sel.options.length) {
        const o = document.createElement('option');
        o.value = '';
        o.textContent = '(no profiles in config)';
        sel.appendChild(o);
        return;
    }
    if (![...sel.options].some((o) => o.selected)) {
        sel.options[0].selected = true;
    }
}

function fillCatalogProfileSelect(sel, profiles, defaultKey) {
    sel.innerHTML = '';
    const entries = sortProfileEntries(Object.entries(profiles));
    for (const [k, v] of entries) {
        const o = document.createElement('option');
        o.value = k;
        o.textContent = `${v.label || k} (${k})${v.indexExists ? ' — indexed' : ''}`;
        if (k === defaultKey) {
            o.selected = true;
        }
        sel.appendChild(o);
    }
    if (!sel.options.length) {
        const o = document.createElement('option');
        o.value = '';
        o.textContent = '(no profiles)';
        sel.appendChild(o);
        return;
    }
    if (![...sel.options].some((o) => o.selected)) {
        sel.options[0].selected = true;
    }
}

function fillBrandSelect(sel, brands, defaultKey) {
    sel.innerHTML = '';
    const entries = sortProfileEntries(Object.entries(brands));
    for (const [k, v] of entries) {
        const o = document.createElement('option');
        o.value = k;
        o.textContent = `${v.label || k} (${k})${v.indexExists ? ' — indexed' : ''}`;
        if (k === defaultKey) {
            o.selected = true;
        }
        sel.appendChild(o);
    }
    if (!sel.options.length) {
        const o = document.createElement('option');
        o.value = '';
        o.textContent = '(no brands in config)';
        sel.appendChild(o);
        return;
    }
    if (![...sel.options].some((o) => o.selected)) {
        sel.options[0].selected = true;
    }
}

function catalogScopeKey() {
    if (isBrandMode()) {
        return document.getElementById('brand').value;
    }
    return document.getElementById('catalogProfile').value;
}

function brandInstanceKey() {
    return document.getElementById('dlProfile').value;
}

function catalogScopeBody(extra = {}) {
    if (isBrandMode()) {
        return {
            brandKey: catalogScopeKey(),
            webdavProfileKey: brandInstanceKey(),
            ...extra
        };
    }
    return { profileKey: catalogScopeKey(), ...extra };
}

function searchQueryString() {
    const k = catalogScopeKey();
    if (isBrandMode()) {
        return `brandKey=${encodeURIComponent(k)}&webdavProfileKey=${encodeURIComponent(brandInstanceKey())}`;
    }
    return `profileKey=${encodeURIComponent(k)}`;
}

function catalogIdStorageKey(which) {
    if (isBrandMode()) {
        return `${which}CatalogId:brand:${brandInstanceKey()}:${catalogScopeKey()}`;
    }
    return `${which}CatalogId:profile:${catalogScopeKey()}`;
}

function applyCatalogIdsForScope() {
    const masterEl = document.getElementById('masterCatalogId');
    const siteEl = document.getElementById('siteCatalogId');

    const savedMaster = window.localStorage && window.localStorage.getItem(catalogIdStorageKey('master'));
    const savedSite = window.localStorage && window.localStorage.getItem(catalogIdStorageKey('site'));

    const meta = isBrandMode() ? window.__brandsMeta && window.__brandsMeta[catalogScopeKey()] : null;
    const defMaster = meta ? meta.defaultMasterCatalogId || meta.defaultTargetCatalogId : null;
    const defSite = meta ? meta.defaultSiteCatalogId : null;

    masterEl.value = (savedMaster && savedMaster.trim()) || defMaster || masterEl.value || 'deckers-master';
    siteEl.value = (savedSite && savedSite.trim()) || defSite || siteEl.value || 'deckers-site';
}

function selectedExportFilenames() {
    const sel = document.getElementById('upFile');
    return [...sel.selectedOptions].map((o) => o.value).filter(Boolean);
}

function parseSavedUpFileList(raw) {
    if (raw == null || raw === '') {
        return [];
    }
    try {
        const j = JSON.parse(raw);
        if (Array.isArray(j)) {
            return j.filter(Boolean);
        }
        return j != null ? [String(j)] : [];
    } catch {
        return raw ? [String(raw)] : [];
    }
}

function saveUpFileSelection() {
    const sel = document.getElementById('upFile');
    const names = [...sel.selectedOptions].map((o) => o.value);
    lsSet('ui:upFile', JSON.stringify(names));
}

function updateSfccCiOptionsVisibility() {
    const meta = window.__webdavProfilesMeta;
    const key = document.getElementById('upProfile').value;
    const p = meta && meta[key];
    const upRow = document.getElementById('sfccCiUploadRow');
    const imRow = document.getElementById('sfccCiImportRow');
    const cbUp = document.getElementById('useSfccCiUpload');
    const cbIm = document.getElementById('useSfccCiImport');
    const hint = document.getElementById('sfccCiHint');
    if (!upRow || !imRow || !cbUp || !cbIm) {
        return;
    }
    const clientOk = !!(p && p.sfccCiClientConfigured);
    const importOk = !!(p && p.sfccCiImportConfigured);
    upRow.classList.toggle('hidden', !clientOk);
    imRow.classList.toggle('hidden', !clientOk || !importOk);
    if (hint) {
        hint.classList.toggle('hidden', !clientOk);
    }
    if (!clientOk) {
        cbUp.checked = false;
        cbIm.checked = false;
    } else if (!importOk) {
        cbIm.checked = false;
    }
}

function updateBusinessManagerImportLink() {
    const meta = window.__webdavProfilesMeta;
    const key = document.getElementById('upProfile').value;
    const row = document.getElementById('bmLinkRow');
    const a = document.getElementById('bmImportLink');
    if (!meta || !key || !row || !a) {
        return;
    }
    const p = meta[key];
    const url = p && p.businessManagerImportUrl ? String(p.businessManagerImportUrl).trim() : '';
    if (url) {
        a.href = url;
        row.classList.remove('hidden');
    } else {
        row.classList.add('hidden');
    }
}

function applyRememberedUiValues() {
    // Search query
    const q = lsGet('ui:q');
    if (q != null) {
        document.getElementById('q').value = q;
    }

    // Upload remote path
    const upRemote = lsGet('ui:upRemote');
    if (upRemote != null) {
        document.getElementById('upRemote').value = upRemote;
    }

    const sfccUp = lsGet('ui:useSfccCiUpload');
    if (sfccUp === '1') {
        document.getElementById('useSfccCiUpload').checked = true;
    }
    const sfccIm = lsGet('ui:useSfccCiImport');
    if (sfccIm === '1') {
        document.getElementById('useSfccCiImport').checked = true;
    }

    const mirrorFolder = lsGet('ui:cldMirrorFolder');
    if (mirrorFolder != null) {
        const mf = document.getElementById('cldMirrorFolder');
        if (mf) {
            mf.value = mirrorFolder;
        }
    }
}

async function loadProfiles() {
    const data = await api('/api/profiles');
    const selDl = document.getElementById('dlProfile');
    const selUp = document.getElementById('upProfile');
    const selCat = document.getElementById('catalogProfile');
    const selCld = document.getElementById('cldProfile');
    const selBrand = document.getElementById('brand');
    const selUpBrand = document.getElementById('upBrand');
    selCld.innerHTML = '';
    const profs = data.profiles || {};
    const brands = data.brands || {};
    const ub = !!data.useBrands;

    document.getElementById('brandScopeRow').classList.toggle('hidden', !ub);
    document.getElementById('legacyProfileRows').classList.toggle('hidden', ub);
    document.getElementById('cldRow').classList.toggle('hidden', ub);
    document.getElementById('cldHintBrand').classList.toggle('hidden', !ub);
    document.getElementById('cldHintLegacy').classList.toggle('hidden', ub);
    document.getElementById('upBrandRow').classList.toggle('hidden', !ub);

    window.__webdavProfilesMeta = profs;

    const profEl = document.getElementById('profiles');
    profEl.textContent = Object.entries(profs)
        .map(([k, v]) => `${k} (${v.role}): ${v.label}`)
        .join(' · ');
    const def = data.downloadProfileKey || '';
    const upDefault = Object.keys(profs).find((k) => profs[k].role === 'sandbox') || def;
    fillWebdavProfileSelect(selDl, profs, def);
    fillWebdavProfileSelect(selUp, profs, upDefault);
    fillCatalogProfileSelect(selCat, profs, def);

    const defBrand = data.defaultBrandKey || Object.keys(brands)[0] || '';
    fillBrandSelect(selBrand, brands, defBrand);
    fillBrandSelect(selUpBrand, brands, defBrand);
    window.__brandsMeta = brands;

    // Restore last-selected scope + profiles where possible.
    const savedBrand = lsGet('ui:brand');
    if (savedBrand && [...selBrand.options].some((o) => o.value === savedBrand)) {
        selBrand.value = savedBrand;
        selUpBrand.value = savedBrand;
    }
    const savedCatalogProfile = lsGet('ui:catalogProfile');
    if (savedCatalogProfile && [...selCat.options].some((o) => o.value === savedCatalogProfile)) {
        selCat.value = savedCatalogProfile;
    }
    const savedDlProfile = lsGet('ui:dlProfile');
    if (savedDlProfile && [...selDl.options].some((o) => o.value === savedDlProfile)) {
        selDl.value = savedDlProfile;
    }
    const savedUpProfile = lsGet('ui:upProfile');
    if (savedUpProfile && [...selUp.options].some((o) => o.value === savedUpProfile)) {
        selUp.value = savedUpProfile;
    }

    const cld =
        data.cloudinaryProfiles && Object.keys(data.cloudinaryProfiles).length
            ? data.cloudinaryProfiles
            : {};
    for (const [k, v] of Object.entries(cld)) {
        const o = document.createElement('option');
        o.value = k;
        o.textContent = v.label || k;
        if (k === data.defaultCloudinaryProfileKey) {
            o.selected = true;
        }
        selCld.appendChild(o);
    }
    if (!selCld.options.length) {
        const o = document.createElement('option');
        o.value = '';
        o.textContent = '(add cloudinary / cloudinaryProfiles to config)';
        selCld.appendChild(o);
    }
    const savedCld = lsGet('ui:cldProfile');
    if (savedCld && [...selCld.options].some((o) => o.value === savedCld)) {
        selCld.value = savedCld;
    }
    const cldKeys = Object.keys(cld);
    const hasTestdeckersTarget = cldKeys.includes('testdeckers');
    window.__hasTestdeckersTarget = hasTestdeckersTarget;
    document.getElementById('cldZipPathHint').classList.toggle('hidden', !hasTestdeckersTarget);
    document.getElementById('cldTestdeckersPanel').classList.toggle('hidden', !hasTestdeckersTarget);
    const indexed = Object.values(profs).filter((p) => p.indexExists).length;
    log(
        ub
            ? `Profiles loaded (brand mode). WebDAV realms + ${Object.keys(brands).length} brand(s).`
            : `Profiles loaded. Indexed mirrors: ${indexed}/${Object.keys(profs).length}`
    );
    if (ub) {
        applyCatalogIdsForScope();
    }
    applyRememberedUiValues();
    await refreshCloudinaryExports();
    updateBusinessManagerImportLink();
    updateSfccCiOptionsVisibility();
}

function parseSavedCldZipList(raw) {
    if (raw == null || raw === '') {
        return [];
    }
    return String(raw)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
}

function saveCldZipSelection() {
    const sel = document.getElementById('cldZipFiles');
    if (!sel) {
        return;
    }
    const v = [...sel.selectedOptions].map((o) => o.value).filter(Boolean);
    lsSet('ui:cldZipFiles', v.join(','));
}

async function refreshCloudinaryExports() {
    const panel = document.getElementById('cldTestdeckersPanel');
    const hasT = window.__hasTestdeckersTarget;
    if (!hasT) {
        panel.classList.add('hidden');
        return;
    }
    panel.classList.remove('hidden');
    const data = await api('/api/cloudinary/exports');
    const files = data.files || [];
    const sel = document.getElementById('cldZipFiles');
    const ul = document.getElementById('cldZipLinks');
    sel.innerHTML = '';
    ul.innerHTML = '';
    for (const f of files) {
        const o = document.createElement('option');
        o.value = f;
        o.textContent = f;
        sel.appendChild(o);
        const li = document.createElement('li');
        const a = document.createElement('a');
        a.href = `/api/cloudinary/exports/download?name=${encodeURIComponent(f)}`;
        a.textContent = f;
        a.download = f;
        li.appendChild(a);
        ul.appendChild(li);
    }
    const saved = parseSavedCldZipList(lsGet('ui:cldZipFiles'));
    for (const opt of sel.options) {
        opt.selected = saved.includes(opt.value);
    }
    const hasFiles = files.length > 0;
    document.getElementById('cldZipsEmptyHint').classList.toggle('hidden', hasFiles);
    document.getElementById('cldZipsWhenPresent').classList.toggle('hidden', !hasFiles);
}

async function refreshExports() {
    const data = await api('/api/exports');
    const sel = document.getElementById('upFile');
    sel.innerHTML = '';
    const ul = document.getElementById('exportLinks');
    ul.innerHTML = '';
    for (const f of data.files) {
        const o = document.createElement('option');
        o.value = f;
        o.textContent = f;
        sel.appendChild(o);
        const li = document.createElement('li');
        const a = document.createElement('a');
        a.href = `/api/exports/download?name=${encodeURIComponent(f)}`;
        a.textContent = f;
        a.download = f;
        li.appendChild(a);
        ul.appendChild(li);
    }
    const saved = parseSavedUpFileList(lsGet('ui:upFile'));
    for (const opt of sel.options) {
        opt.selected = saved.includes(opt.value);
    }
}

document.getElementById('brand').addEventListener('change', () => {
    document.getElementById('upBrand').value = document.getElementById('brand').value;
    lsSet('ui:brand', document.getElementById('brand').value);
    applyCatalogIdsForScope();
});

document.getElementById('catalogProfile').addEventListener('change', () => {
    lsSet('ui:catalogProfile', document.getElementById('catalogProfile').value);
    applyCatalogIdsForScope();
});

document.getElementById('dlProfile').addEventListener('change', () => {
    lsSet('ui:dlProfile', document.getElementById('dlProfile').value);
    if (isBrandMode()) {
        applyCatalogIdsForScope();
    }
});

document.getElementById('upProfile').addEventListener('change', () => {
    lsSet('ui:upProfile', document.getElementById('upProfile').value);
    updateBusinessManagerImportLink();
    updateSfccCiOptionsVisibility();
});

document.getElementById('useSfccCiUpload').addEventListener('change', () => {
    lsSet('ui:useSfccCiUpload', document.getElementById('useSfccCiUpload').checked ? '1' : '0');
    if (!document.getElementById('useSfccCiUpload').checked) {
        document.getElementById('useSfccCiImport').checked = false;
        lsSet('ui:useSfccCiImport', '0');
    }
});

document.getElementById('useSfccCiImport').addEventListener('change', () => {
    lsSet('ui:useSfccCiImport', document.getElementById('useSfccCiImport').checked ? '1' : '0');
});

document.getElementById('upBrand').addEventListener('change', () => {
    lsSet('ui:upBrand', document.getElementById('upBrand').value);
});

document.getElementById('cldProfile').addEventListener('change', () => {
    lsSet('ui:cldProfile', document.getElementById('cldProfile').value);
});

document.getElementById('cldMirrorFolder').addEventListener('input', () => {
    lsSet('ui:cldMirrorFolder', document.getElementById('cldMirrorFolder').value || '');
});

document.getElementById('cldZipFiles').addEventListener('change', () => {
    saveCldZipSelection();
});

document.getElementById('btnRefreshCloudinaryExports').addEventListener('click', () =>
    refreshCloudinaryExports().then(() => log('Cloudinary zip list refreshed'))
);

document.getElementById('q').addEventListener('input', () => {
    lsSet('ui:q', document.getElementById('q').value || '');
});

document.getElementById('upRemote').addEventListener('input', () => {
    lsSet('ui:upRemote', document.getElementById('upRemote').value || '');
});

document.getElementById('upFile').addEventListener('change', () => {
    saveUpFileSelection();
});

document.getElementById('masterCatalogId').addEventListener('input', () => {
    const v = document.getElementById('masterCatalogId').value || '';
    if (window.localStorage) {
        lsSet(catalogIdStorageKey('master'), v);
    }
});

document.getElementById('siteCatalogId').addEventListener('input', () => {
    const v = document.getElementById('siteCatalogId').value || '';
    if (window.localStorage) {
        lsSet(catalogIdStorageKey('site'), v);
    }
});

document.getElementById('btnSync').addEventListener('click', async () => {
    try {
        log('Downloading via WebDAV…');
        const data = await api('/api/sync/download', {
            method: 'POST',
            body: JSON.stringify(
                isBrandMode()
                    ? catalogScopeBody()
                    : { profileKey: document.getElementById('dlProfile').value }
            )
        });
        log(`OK: indexed ${data.filesIndexed} products → ${data.localRoot}`);
        if (isBrandMode() && data.brandKey) {
            document.getElementById('brand').value = data.brandKey;
            document.getElementById('upBrand').value = data.brandKey;
        } else if (data.profileKey) {
            document.getElementById('catalogProfile').value = data.profileKey;
        }
    } catch (e) {
        log(`ERROR: ${e.message}`);
    }
});

document.getElementById('btnIndex').addEventListener('click', async () => {
    try {
        const pk = catalogScopeKey();
        if (!pk) {
            log(isBrandMode() ? 'Select a brand' : 'Select a local catalog profile');
            return;
        }
        const data = await api('/api/index/rebuild', {
            method: 'POST',
            body: JSON.stringify(catalogScopeBody())
        });
        log(`Index rebuilt (${data.brandKey || data.profileKey}): ${data.filesIndexed} products`);
    } catch (e) {
        log(`ERROR: ${e.message}`);
    }
});

document.getElementById('btnSearch').addEventListener('click', async () => {
    try {
        const pk = catalogScopeKey();
        if (!pk) {
            log(isBrandMode() ? 'Select a brand' : 'Select a local catalog profile');
            return;
        }
        const q = document.getElementById('q').value;
        const data = await api(
            `/api/search?${searchQueryString()}&q=${encodeURIComponent(q)}&limit=200`
        );
        renderResults(data.products);
        log(`Search: ${data.products.length} rows`);
    } catch (e) {
        log(`ERROR: ${e.message}`);
    }
});

document.getElementById('btnExportXml').addEventListener('click', async () => {
    try {
        if (!selected.size) {
            log('Select at least one product');
            return;
        }
        const pk = catalogScopeKey();
        if (!pk) {
            log(isBrandMode() ? 'Select a brand' : 'Select a local catalog profile');
            return;
        }
        const data = await api('/api/export/catalog-xml', {
            method: 'POST',
            body: JSON.stringify(
                catalogScopeBody({
                    productIds: [...selected],
                    masterCatalogId: document.getElementById('masterCatalogId').value || 'deckers-master',
                    siteCatalogId:
                        document.getElementById('siteCatalogId').value ||
                        document.getElementById('masterCatalogId').value ||
                        'deckers-site'
                })
            )
        });
        log(`Exported ${Array.isArray(data.files) ? data.files.join(', ') : '(done)'}`);
        await refreshExports();
    } catch (e) {
        log(`ERROR: ${e.message}`);
    }
});

document.getElementById('btnCloudinary').addEventListener('click', async () => {
    try {
        if (!selected.size) {
            log('Select at least one product');
            return;
        }
        log('Cloudinary search + zip…');
        const payload = isBrandMode()
            ? catalogScopeBody({ productIds: [...selected] })
            : {
                  productIds: [...selected],
                  cloudinaryProfileKey: document.getElementById('cldProfile').value || undefined
              };
        const data = await api('/api/cloudinary/zip', {
            method: 'POST',
            body: JSON.stringify(payload)
        });
        log(
            `ZIP exports/cloudinary/${data.file} (${data.resourceCount} assets, ${data.cloudinaryProfile || 'default'})`
        );
        await refreshCloudinaryExports();
        await refreshExports();
    } catch (e) {
        log(`ERROR: ${e.message}`);
    }
});

document.getElementById('btnCloudinaryMirror').addEventListener('click', async () => {
    try {
        const zips = [...document.getElementById('cldZipFiles').selectedOptions]
            .map((o) => o.value)
            .filter(Boolean);
        if (!zips.length) {
            log('Select one or more zip files from exports/cloudinary');
            return;
        }
        log(`Upload from ${zips.length} local zip(s) to testdeckers…`);
        const folder = document.getElementById('cldMirrorFolder').value.trim();
        const data = await api('/api/cloudinary/mirror-upload', {
            method: 'POST',
            body: JSON.stringify({
                zipFileNames: zips,
                ...(folder ? { uploadFolder: folder } : {})
            })
        });
        const folderNote = folder ? `, folder=${folder}` : '';
        log(
            `Testdeckers upload: ${data.uploaded} file(s) from zip(s) → ${data.targetProfile} (${data.targetCloud})${folderNote}`
        );
    } catch (e) {
        log(`ERROR: ${e.message}`);
    }
});

document.getElementById('btnUpload').addEventListener('click', async () => {
    try {
        const files = selectedExportFilenames();
        if (!files.length) {
            log('Select at least one file from exports');
            return;
        }
        const remotePath = document.getElementById('upRemote').value.trim();
        if (!remotePath) {
            log('Set remote path (folder for multiple files, e.g. src/import/)');
            return;
        }
        // `localFile` (singular) kept for older server builds that only read that field.
        const uploadBody = {
            localFiles: files,
            remotePath,
            useSfccCiUpload: document.getElementById('useSfccCiUpload').checked,
            useSfccCiImport: document.getElementById('useSfccCiImport').checked,
            ...(files.length === 1 ? { localFile: files[0] } : {})
        };
        if (isBrandMode()) {
            uploadBody.brandKey = document.getElementById('upBrand').value;
            uploadBody.webdavProfileKey = document.getElementById('upProfile').value;
        } else {
            uploadBody.profileKey = document.getElementById('upProfile').value;
        }
        const data = await api('/api/upload/webdav', {
            method: 'POST',
            body: JSON.stringify(uploadBody)
        });
        const uploads = data.uploads || [];
        const summary = uploads.map((u) => `${u.localFile} → ${u.remotePath}`).join('; ');
        const via = data.transport === 'sfcc-ci' ? ' (sfcc-ci)' : '';
        log(uploads.length > 1 ? `Uploaded ${uploads.length} files${via}: ${summary}` : `Uploaded${via} → ${summary}`);
        if (data.sfccCiImportExecutions && data.sfccCiImportExecutions.length) {
            const ids = data.sfccCiImportExecutions.map((e) => e && e.id).filter(Boolean);
            log(`SFCC-CI import job execution(s): ${ids.length ? ids.join(', ') : JSON.stringify(data.sfccCiImportExecutions)}`);
        }
    } catch (e) {
        log(`ERROR: ${e.message}`);
    }
});

document.getElementById('btnZipFull').addEventListener('click', async () => {
    try {
        const pk = catalogScopeKey();
        if (!pk) {
            log(isBrandMode() ? 'Select a brand' : 'Select a local catalog profile');
            return;
        }
        log('Zipping full catalog folder…');
        const data = await api('/api/export/full-zip', {
            method: 'POST',
            body: JSON.stringify(catalogScopeBody())
        });
        log(`Created ${data.file}`);
        await refreshExports();
    } catch (e) {
        log(`ERROR: ${e.message}`);
    }
});

document.getElementById('btnRefreshExports').addEventListener('click', () =>
    refreshExports().then(() => log('Exports list refreshed'))
);

(function syncLegacyCatalogAndDownloadProfile() {
    const cat = document.getElementById('catalogProfile');
    const dl = document.getElementById('dlProfile');
    cat.addEventListener('change', () => {
        dl.value = cat.value;
    });
    dl.addEventListener('change', () => {
        cat.value = dl.value;
    });
})();

loadProfiles()
    .then(() => refreshExports())
    .catch((e) => log(`Init error: ${e.message}`));
