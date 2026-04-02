/**
 * Local Express UI: WebDAV catalog sync, product search/export/upload, Cloudinary zip.
 */
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import archiver from 'archiver';
import {
    loadToolConfig,
    resolveProfileCredentials,
    resolveCloudinaryProfile,
    resolveBrandCredentials,
    localCatalogBaseAbs,
    catalogDataPathForProfile,
    catalogDataPathForBrand,
    profileIndexPath,
    brandIndexPath,
    profileRole,
    brandsConfigured,
    brandCatalogFolderName,
    resolveBrandInstanceKey,
    mergeProfileWithBrandOverrides,
    normalizeSfccImpexWebdavPutPath,
    formatSfccWebdavRequestUrl,
    instanceHostFromWebdavUrl,
    resolveSfccCiSettings,
    profileSfccCiImportReady
} from './config.js';
import {
    sfccCiAuth,
    sfccCiWebdavUpload,
    sfccCiWebdavSitesDirectory,
    impexRelativePath,
    sfccCiJobRun
} from './sfcc-ci-bridge.js';
import { createWebdavClient, downloadTree, uploadFile } from './webdav-sync.js';
import { buildIndex, loadIndex, buildExportCatalogXml, buildExportCatalogXmlPairStrings } from './catalog-index.js';
import {
    collectResourcesForProducts,
    zipCloudinaryResources,
    uploadProductImagesToCloudinaryAccount,
    uploadLocalCloudinaryZipsToTarget,
    cloudinarySearchRequest
} from './cloudinary-zip.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const toolRoot = path.join(__dirname, '..');

/** Mirror upload always targets this Cloudinary profile key (config `cloudinaryProfiles` + env). */
const CLOUDINARY_MIRROR_TARGET_PROFILE_KEY = 'testdeckers';

dotenv.config({ path: path.join(toolRoot, '.env') });
dotenv.config({ path: path.join(toolRoot, '.env.passwords'), override: true });

const app = express();
app.use(express.json({ limit: '4mb' }));
app.use(express.static(path.join(toolRoot, 'public')));

function getConfig() {
    return loadToolConfig();
}

function ensureIndexDir() {
    fs.mkdirSync(path.join(toolRoot, 'data', 'index'), { recursive: true });
}

function exportsDir() {
    const d = path.join(toolRoot, 'exports');
    fs.mkdirSync(d, { recursive: true });
    return d;
}

/** Cloudinary image zips only (not mixed with catalog XML / full zips in `exports/` root). */
function cloudinaryExportsDir() {
    const d = path.join(exportsDir(), 'cloudinary');
    fs.mkdirSync(d, { recursive: true });
    return d;
}

/**
 * WebDAV remote paths for one or more uploads.
 * - Several files: remotePath is a directory; each basename is appended.
 * - One file: remotePath is the full path unless it ends with /, then directory + basename.
 */
function webdavProfileDefForUpload(cfg, mode, catalogKey, webdavProfileKeyFromBody) {
    const wpk =
        (webdavProfileKeyFromBody && cfg.profiles[webdavProfileKeyFromBody]
            ? webdavProfileKeyFromBody
            : null) || (mode === 'brand' ? resolveBrandInstanceKey(cfg, catalogKey, null) : catalogKey);
    const base = cfg.profiles[wpk];
    if (!base) {
        return { wpk: null, def: null };
    }
    if (mode === 'brand' && cfg.brands[catalogKey]) {
        return { wpk, def: mergeProfileWithBrandOverrides(base, cfg.brands[catalogKey]) };
    }
    return { wpk, def: base };
}

function resolveRemoteUploadTargets(remotePath, localBasenames) {
    const r = (remotePath || '').trim();
    if (!r) {
        throw new Error('remotePath is required');
    }
    const names = localBasenames.map((n) => path.basename(String(n))).filter(Boolean);
    if (!names.length) {
        throw new Error('No files to upload');
    }
    const norm = r.startsWith('/') ? r : `/${r}`;
    const multi = names.length > 1;
    const treatAsDir = multi || /\/$/.test(norm);
    if (treatAsDir) {
        const dir = norm.replace(/\/+$/, '') || '/';
        return names.map((b) => `${dir}/${b}`);
    }
    if (multi) {
        throw new Error('Multiple files require a folder remote path (e.g. src/import/)');
    }
    return [norm];
}

function catalogDataPath(cfg, mode, key, webdavProfileKey) {
    if (mode === 'brand') {
        return catalogDataPathForBrand(toolRoot, cfg, key, webdavProfileKey);
    }
    return catalogDataPathForProfile(toolRoot, cfg, key);
}

function indexPathForCatalog(mode, key, cfg, webdavProfileKey) {
    if (mode === 'brand') {
        return brandIndexPath(toolRoot, cfg, key, webdavProfileKey);
    }
    return profileIndexPath(toolRoot, key);
}

/**
 * Resolves catalog scope for API calls: brand mode (config.brands) or legacy profile mode.
 * @param {Record<string, string>} q - req.body or req.query
 */
function resolveCatalogContext(cfg, q) {
    if (brandsConfigured(cfg)) {
        const k = (q.brandKey || cfg.defaultBrandKey || Object.keys(cfg.brands)[0] || '').toString();
        if (!k || !cfg.brands[k]) {
            return { error: 'brandKey must match a brand in config' };
        }
        return { mode: 'brand', key: k };
    }
    const k = (q.profileKey || cfg.downloadProfileKey || '').toString();
    if (!k || !cfg.profiles[k]) {
        return { error: 'profileKey must match a config profile' };
    }
    return { mode: 'profile', key: k };
}

function webdavCredForCatalog(cfg, mode, key, webdavProfileKeyOverride) {
    if (mode === 'brand') {
        return resolveBrandCredentials(cfg, key, process.env, webdavProfileKeyOverride);
    }
    return resolveProfileCredentials(cfg.profiles[key], process.env);
}

function isMasterCatalogXml(name) {
    return /^MASTER_CATALOG_.*\.xml$/i.test(name);
}

function isCaCatalog(name) {
    return /(?:^|_)CA(?:_|\.|$)/i.test(name);
}

function isXml(name) {
    return /\.xml$/i.test(String(name || ''));
}

function extractSortableMasterStamp(name) {
    const m = name.match(
        /_(\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2})(?:_(\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}))?\.xml$/i
    );
    if (!m) {
        return '';
    }
    return m[2] || m[1] || '';
}

function latestLocalMasterCatalogName(masterCatalogDir) {
    if (!fs.existsSync(masterCatalogDir)) {
        return null;
    }
    const allNames = fs.readdirSync(masterCatalogDir).filter((n) => isXml(n));

    // Prefer canonical MASTER_CATALOG_*.xml naming when present (existing behavior).
    const masterNames = allNames.filter((n) => isMasterCatalogXml(n) && !isCaCatalog(n));
    const stamped = masterNames
        .map((name) => ({ name, stamp: extractSortableMasterStamp(name) }))
        .filter((x) => !!x.stamp)
        .sort((a, b) => b.stamp.localeCompare(a.stamp));
    if (stamped.length) {
        return stamped[0].name;
    }

    // Fallback: accept any .xml filenames (user-provided / renamed exports), pick newest mtime.
    // This lets /data/catalog/<profile>/masterCatalog work even if files weren't downloaded by this tool.
    const byMtime = allNames
        .map((name) => {
            const full = path.join(masterCatalogDir, name);
            const st = fs.statSync(full);
            return { name, mtimeMs: st.mtimeMs || 0 };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
    return byMtime.length ? byMtime[0].name : null;
}

app.get('/api/health', (req, res) => {
    res.json({ ok: true, tool: 'catalog-webdav' });
});

app.get('/api/profiles', (req, res) => {
    try {
        const cfg = getConfig();
        const out = {};
        for (const [key, p] of Object.entries(cfg.profiles || {})) {
            const role = profileRole(p);
            const cred = resolveProfileCredentials(p, process.env);
            out[key] = {
                key,
                label: p.label || key,
                webdavBaseUrl: cred.webdavBaseUrl || null,
                remoteDir: cred.remoteDir || '/',
                masterCatalogArchiveDir: cred.masterCatalogArchiveDir || null,
                role,
                indexExists: fs.existsSync(profileIndexPath(toolRoot, key)),
                localCatalogPath: catalogDataPathForProfile(toolRoot, cfg, key),
                businessManagerImportUrl: p.businessManagerImportUrl || null,
                sfccCiClientConfigured: !!resolveSfccCiSettings(p, process.env),
                sfccCiImportConfigured: profileSfccCiImportReady(p)
            };
        }
        const cldOut = {};
        if (cfg.cloudinaryProfiles && typeof cfg.cloudinaryProfiles === 'object') {
            for (const [k, p] of Object.entries(cfg.cloudinaryProfiles)) {
                cldOut[k] = { key: k, label: p.label || k };
            }
        } else if (cfg.cloudinary && typeof cfg.cloudinary === 'object') {
            cldOut.default = { key: 'default', label: 'Cloudinary' };
        }
        const anyIndex = Object.keys(out).some((k) => out[k].indexExists);
        const brandsOut = {};
        if (cfg.brands && typeof cfg.brands === 'object') {
            for (const [bk, b] of Object.entries(cfg.brands)) {
                const folder = brandCatalogFolderName(cfg, bk);
                const defaultInst = resolveBrandInstanceKey(cfg, bk, null);
                const dataPath = catalogDataPathForBrand(toolRoot, cfg, bk, defaultInst);
                const idxPath = brandIndexPath(toolRoot, cfg, bk, defaultInst);
                brandsOut[bk] = {
                    key: bk,
                    label: b.label || bk,
                    webdavProfileKey: b.webdavProfileKey,
                    defaultWebdavProfileKey: defaultInst,
                    cloudinaryProfileKey: b.cloudinaryProfileKey || null,
                    defaultTargetCatalogId: b.defaultTargetCatalogId || 'import-subset',
                    catalogFolder: folder,
                    indexExists: fs.existsSync(idxPath),
                    localCatalogPath: dataPath
                };
            }
        }
        res.json({
            profiles: out,
            brands: brandsOut,
            useBrands: brandsConfigured(cfg),
            cloudinaryProfiles: cldOut,
            defaultCloudinaryProfileKey:
                cfg.defaultCloudinaryProfileKey ||
                (cldOut.default ? 'default' : null) ||
                (Object.keys(cldOut)[0] || null),
            downloadProfileKey: cfg.downloadProfileKey || null,
            defaultBrandKey: cfg.defaultBrandKey || Object.keys(brandsOut)[0] || null,
            localCatalogBase: localCatalogBaseAbs(toolRoot, cfg),
            indexExists: anyIndex
        });
    } catch (e) {
        res.status(500).json({ error: String(e.message || e) });
    }
});

app.post('/api/sync/download', async (req, res) => {
    try {
        const cfg = getConfig();
        const ctx = resolveCatalogContext(cfg, req.body);
        if (ctx.error) {
            res.status(400).json({ error: ctx.error });
            return;
        }
        const { mode, key } = ctx;
        const wpk = mode === 'brand' ? req.body.webdavProfileKey : undefined;
        const cred = webdavCredForCatalog(cfg, mode, key, wpk);
        if (!cred.webdavBaseUrl) {
            res.status(400).json({
                error: 'Missing WebDAV URL — set webdavBaseUrl in config or webdavBaseUrlEnv in .env for this profile'
            });
            return;
        }
        if (!cred.username || !cred.password) {
            res.status(400).json({ error: 'Missing WebDAV credentials in .env for this profile' });
            return;
        }
        ensureIndexDir();
        const localRoot = catalogDataPath(cfg, mode, key, wpk);
        fs.mkdirSync(localRoot, { recursive: true });
        const client = createWebdavClient(cred);
        const remoteDir = cred.remoteDir || '/';
        const siteLocalDir = path.join(localRoot, 'siteCatalog');
        fs.mkdirSync(siteLocalDir, { recursive: true });
        // eslint-disable-next-line no-console
        console.log(`Downloading catalog export from remote WebDAV folder: ${cred.webdavBaseUrl}${remoteDir}`);
        await downloadTree(client, remoteDir, siteLocalDir);

        const archiveDir = cred.masterCatalogArchiveDir;
        // eslint-disable-next-line no-console
        console.log(`Scanning master catalog archive folder: ${cred.webdavBaseUrl}${archiveDir}`);
        const archiveItems = await client.getDirectoryContents(archiveDir);
        // eslint-disable-next-line no-console
        console.log(`Master catalog archive entries found: ${archiveItems.length}`);
        const files = archiveItems
            .filter((item) => item.type === 'file')
            .map((item) => {
                const remotePath = item.filename || '';
                const basename = item.basename || path.basename(remotePath);
                const lastmod = item.lastmod || item.lastModified || '';
                return { basename, remotePath, lastmod };
            })
            .filter((f) => f.basename && isXml(f.basename));

        // Prefer canonical MASTER_CATALOG_*.xml naming; if missing, fall back to newest .xml file.
        const candidates = files
            .filter((f) => isMasterCatalogXml(f.basename) && !isCaCatalog(f.basename))
            .map((f) => ({ ...f, stamp: extractSortableMasterStamp(f.basename) }))
            .filter((f) => !!f.stamp)
            .sort((a, b) => b.stamp.localeCompare(a.stamp));

        const fallbackAnyXml = [...files]
            .sort((a, b) => String(b.lastmod || '').localeCompare(String(a.lastmod || '')));

        let downloadedMasterCatalog = null;
        if (candidates.length || fallbackAnyXml.length) {
            const latest = candidates[0] || fallbackAnyXml[0];
            // eslint-disable-next-line no-console
            console.log(
                `Latest non-CA master catalog candidate: ${latest.basename} (remote path: ${latest.remotePath})`
            );
            const masterLocalDir = path.join(localRoot, 'masterCatalog');
            fs.mkdirSync(masterLocalDir, { recursive: true });
            const masterLocalPath = path.join(masterLocalDir, latest.basename);
            const buf = await client.getFileContents(latest.remotePath, { format: 'binary' });
            fs.writeFileSync(masterLocalPath, Buffer.from(buf));
            downloadedMasterCatalog = latest.basename;
            // eslint-disable-next-line no-console
            console.log(`Downloaded latest non-CA master catalog: ${latest.basename}`);
        } else {
            // eslint-disable-next-line no-console
            console.log('No non-CA MASTER_CATALOG_*.xml files found in archive folder');
            // eslint-disable-next-line no-console
            console.log(
                `Master catalog files seen in archive: ${archiveItems
                    .map((x) => x.basename || path.basename(x.filename || ''))
                    .filter(Boolean)
                    .filter((name) => isMasterCatalogXml(name))
                    .join(', ') || '(none)'}`
            );
        }
        const idxPath = indexPathForCatalog(mode, key, cfg, wpk);
        const masterCatalogDir = path.join(localRoot, 'masterCatalog');
        const count = await buildIndex(masterCatalogDir, idxPath);
        res.json({
            ok: true,
            filesIndexed: count,
            localRoot,
            profileKey: mode === 'profile' ? key : undefined,
            brandKey: mode === 'brand' ? key : undefined,
            webdavProfileKey: mode === 'brand' ? resolveBrandInstanceKey(cfg, key, wpk) : undefined,
            masterCatalogFile: downloadedMasterCatalog
        });
    } catch (e) {
        res.status(500).json({ error: String(e.message || e) });
    }
});

app.post('/api/index/rebuild', async (req, res) => {
    try {
        const cfg = getConfig();
        const ctx = resolveCatalogContext(cfg, req.body);
        if (ctx.error) {
            res.status(400).json({ error: ctx.error });
            return;
        }
        const { mode, key } = ctx;
        const wpk = mode === 'brand' ? req.body.webdavProfileKey : undefined;
        ensureIndexDir();
        const localRoot = catalogDataPath(cfg, mode, key, wpk);
        if (!fs.existsSync(localRoot)) {
            res.status(400).json({ error: 'No local files for this scope — run Download first' });
            return;
        }
        const masterCatalogDir = path.join(localRoot, 'masterCatalog');
        const count = await buildIndex(masterCatalogDir, indexPathForCatalog(mode, key, cfg, wpk));
        res.json({
            ok: true,
            filesIndexed: count,
            profileKey: mode === 'profile' ? key : undefined,
            brandKey: mode === 'brand' ? key : undefined
        });
    } catch (e) {
        res.status(500).json({ error: String(e.message || e) });
    }
});

app.get('/api/search', (req, res) => {
    try {
        const cfg = getConfig();
        const ctx = resolveCatalogContext(cfg, req.query);
        if (ctx.error) {
            res.status(400).json({ error: ctx.error });
            return;
        }
        const { mode, key } = ctx;
        const wpk = mode === 'brand' ? req.query.webdavProfileKey : undefined;
        const idxPath = indexPathForCatalog(mode, key, cfg, wpk);
        if (!fs.existsSync(idxPath)) {
            res.status(400).json({
                error: `No index for "${key}" — download or rebuild index for this ${mode === 'brand' ? 'brand' : 'profile'}`
            });
            return;
        }
        const q = (req.query.q || '').toString().trim().toLowerCase();
        const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 80));
        const masterCatalogDir = path.join(catalogDataPath(cfg, mode, key, wpk), 'masterCatalog');
        const catalogName = latestLocalMasterCatalogName(masterCatalogDir);
        const { products } = loadIndex(idxPath);
        const scopeLabel = mode === 'brand' ? `brand="${key}"` : `profile="${key}"`;
        // eslint-disable-next-line no-console
        console.log(`[product lookup] ${scopeLabel} — searching for products via catalog index`);
        // eslint-disable-next-line no-console
        console.log(
            `[product lookup] Reading index file: ${idxPath} (${products.length} products indexed from master catalog XML)`
        );
        // eslint-disable-next-line no-console
        console.log(
            `[product lookup] Master catalog file on disk: ${catalogName || '(none — run sync to download MASTER_CATALOG_*.xml)'}`
        );
        // eslint-disable-next-line no-console
        console.log(`[product lookup] Master catalog directory: ${masterCatalogDir}`);
        if (!q) {
            // eslint-disable-next-line no-console
            console.log(
                `[product lookup] No query string — returning first ${limit} products from the index (index order from master catalog XML walk)`
            );
            res.json({ products: products.slice(0, limit) });
            return;
        }
        // eslint-disable-next-line no-console
        console.log(
            `[product lookup] Filtering index: product id or display name must contain ${JSON.stringify(q)} (case-insensitive)`
        );
        const hit = products.filter(
            (p) =>
                p.id.toLowerCase().includes(q) || (p.name && p.name.toLowerCase().includes(q))
        );
        // eslint-disable-next-line no-console
        console.log(`[product lookup] ${hit.length} match(es); responding with up to ${limit} results`);
        res.json({ products: hit.slice(0, limit) });
    } catch (e) {
        res.status(500).json({ error: String(e.message || e) });
    }
});

app.post('/api/export/catalog-xml', (req, res) => {
    try {
        const cfg = getConfig();
        const ctx = resolveCatalogContext(cfg, req.body);
        if (ctx.error) {
            res.status(400).json({ error: ctx.error });
            return;
        }
        const { mode, key } = ctx;
        const wpk = mode === 'brand' ? req.body.webdavProfileKey : undefined;
        const ids = req.body.productIds;
        const brandDef = mode === 'brand' ? cfg.brands[key] : null;
        const masterCatalogId =
            req.body.masterCatalogId ||
            req.body.targetCatalogId ||
            (brandDef && (brandDef.defaultMasterCatalogId || brandDef.defaultTargetCatalogId)) ||
            'deckers-master';
        const siteCatalogId =
            req.body.siteCatalogId ||
            (brandDef && brandDef.defaultSiteCatalogId) ||
            masterCatalogId;
        if (!Array.isArray(ids) || !ids.length) {
            res.status(400).json({ error: 'productIds array required' });
            return;
        }
        const catalogRoot = catalogDataPath(cfg, mode, key, wpk);
        const masterDir = path.join(catalogRoot, 'masterCatalog');
        const latestMasterFile = latestLocalMasterCatalogName(masterDir);
        const scope = mode === 'brand' ? `brand="${key}"` : `profile="${key}"`;
        // eslint-disable-next-line no-console
        console.log(
            `[catalog export lookup] ${scope} — collecting product XML for ${ids.length} id(s): ${ids.slice(0, 10).join(', ')}${ids.length > 10 ? '…' : ''}`
        );
        // eslint-disable-next-line no-console
        console.log(
            `[catalog export lookup] Walking local catalog tree under ${catalogRoot} (includes siteCatalog + masterCatalog); master file: ${latestMasterFile || '(none)'}`
        );
        const pairXml = buildExportCatalogXmlPairStrings(catalogRoot, ids, masterCatalogId, siteCatalogId);
        if (!pairXml) {
            res.status(404).json({ error: 'No matching products in local catalog (sync + index first)' });
            return;
        }
        const ts = Date.now();
        const masterExportName = `catalog-export-master-${masterCatalogId}-${ts}.xml`;
        const siteExportName = `catalog-export-site-${siteCatalogId}-${ts}.xml`;
        const masterDest = path.join(exportsDir(), masterExportName);
        const siteDest = path.join(exportsDir(), siteExportName);
        fs.writeFileSync(masterDest, pairXml.masterXml, 'utf8');
        fs.writeFileSync(siteDest, pairXml.siteXml, 'utf8');
        res.json({ ok: true, files: [masterExportName, siteExportName] });
    } catch (e) {
        res.status(500).json({ error: String(e.message || e) });
    }
});

app.get('/api/exports', (req, res) => {
    try {
        const d = exportsDir();
        const names = fs.readdirSync(d).filter((f) => {
            if (f.startsWith('.')) {
                return false;
            }
            try {
                return fs.statSync(path.join(d, f)).isFile();
            } catch {
                return false;
            }
        });
        res.json({ files: names });
    } catch (e) {
        res.status(500).json({ error: String(e.message || e) });
    }
});

app.get('/api/cloudinary/exports', (req, res) => {
    try {
        const d = cloudinaryExportsDir();
        const names = fs
            .readdirSync(d)
            .filter((f) => {
                if (!f.endsWith('.zip') || f.startsWith('.')) {
                    return false;
                }
                try {
                    return fs.statSync(path.join(d, f)).isFile();
                } catch {
                    return false;
                }
            })
            .sort();
        res.json({ files: names, dir: 'exports/cloudinary' });
    } catch (e) {
        res.status(500).json({ error: String(e.message || e) });
    }
});

app.get('/api/cloudinary/exports/download', (req, res) => {
    try {
        const name = path.basename((req.query.name || '').toString());
        if (!name || !name.endsWith('.zip')) {
            res.status(400).send('name must be a .zip basename');
            return;
        }
        const base = cloudinaryExportsDir();
        const full = path.join(base, name);
        if (!full.startsWith(base) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
            res.status(404).send('not found');
            return;
        }
        res.download(full, name);
    } catch (e) {
        res.status(500).send(String(e.message || e));
    }
});

app.post('/api/cloudinary/console/search', async (req, res) => {
    try {
        const cfg = getConfig();
        const profileKey = (req.body.cloudinaryProfileKey || '').toString().trim();
        if (!profileKey) {
            res.status(400).json({ error: 'cloudinaryProfileKey required' });
            return;
        }
        const cld = resolveCloudinaryProfile(cfg, process.env, profileKey);
        if (cld.error) {
            res.status(400).json({ error: cld.error });
            return;
        }
        if (!cld.cloudName || !cld.apiKey || !cld.apiSecret) {
            res.status(400).json({
                error: `Set Cloudinary env vars for profile "${cld.profileKey}" (see .env / .env.passwords)`
            });
            return;
        }
        let expression = (req.body.expression != null ? String(req.body.expression) : 'public_id=*').trim();
        if (!expression) {
            expression = 'public_id=*';
        }
        if (expression.length > 4000) {
            res.status(400).json({ error: 'expression too long (max 4000 chars)' });
            return;
        }
        const maxRequested = req.body.max_results != null ? parseInt(String(req.body.max_results), 10) : 500;
        const data = await cloudinarySearchRequest(
            cld.cloudName,
            cld.apiKey,
            cld.apiSecret,
            expression,
            Number.isFinite(maxRequested) ? maxRequested : 500
        );
        res.json({
            ok: true,
            profileKey: cld.profileKey,
            cloudName: cld.cloudName,
            expression,
            max_results: Math.min(500, Math.max(1, parseInt(String(maxRequested), 10) || 500)),
            total_count: data.total_count,
            time: data.time,
            resources: data.resources || [],
            next_cursor: data.next_cursor || null
        });
    } catch (e) {
        res.status(500).json({ error: String(e.message || e) });
    }
});

app.post('/api/upload/webdav', async (req, res) => {
    try {
        const { localFile, localFiles, remotePath } = req.body;
        const cfg = getConfig();
        const ctx = resolveCatalogContext(cfg, req.body);
        if (ctx.error) {
            res.status(400).json({ error: ctx.error });
            return;
        }
        const { mode, key } = ctx;
        let basenames = [];
        if (Array.isArray(localFiles) && localFiles.length) {
            basenames = localFiles.map((f) => path.basename(String(f)));
        } else if (localFile) {
            basenames = [path.basename(String(localFile))];
        }
        if (!basenames.length || !remotePath) {
            res.status(400).json({
                error:
                    'localFile or localFiles[] (names under exports/) and remotePath required. For several files, remotePath is the WebDAV folder (e.g. src/import/).'
            });
            return;
        }
        const exp = exportsDir();
        // eslint-disable-next-line no-console
        console.log(`[webdav upload] Phase: validate local — exports folder ${exp}`);
        for (const safe of basenames) {
            const full = path.join(exp, safe);
            if (!full.startsWith(exp) || !fs.existsSync(full)) {
                res.status(400).json({ error: `Invalid or missing export file: ${safe}` });
                return;
            }
            const st = fs.statSync(full);
            // eslint-disable-next-line no-console
            console.log(`[webdav upload]   file ${JSON.stringify(safe)} — ${full} (${st.size} bytes)`);
        }
        let remoteTargets;
        try {
            remoteTargets = resolveRemoteUploadTargets(remotePath, basenames);
        } catch (err) {
            res.status(400).json({ error: String(err.message || err) });
            return;
        }
        const wpkFromBody = mode === 'brand' ? req.body.webdavProfileKey : req.body.profileKey;
        const { wpk: webdavProfileKey, def: profileDef } = webdavProfileDefForUpload(
            cfg,
            mode,
            key,
            wpkFromBody
        );
        if (!profileDef) {
            res.status(400).json({ error: 'Unknown WebDAV profile for upload' });
            return;
        }

        const cred = webdavCredForCatalog(cfg, mode, key, req.body.webdavProfileKey);
        const sfccOpts = resolveSfccCiSettings(profileDef, process.env);
        const useSfccCi = !!req.body.useSfccCiUpload && !!sfccOpts;
        const useSfccImport = !!req.body.useSfccCiImport;

        if (useSfccImport && !useSfccCi) {
            res.status(400).json({
                error: 'SFCC-CI import requires SFCC-CI upload in the same request (enable both options)'
            });
            return;
        }
        if (useSfccImport && !profileDef.sfccCi?.importJobId) {
            res.status(400).json({
                error: 'SFCC-CI import requires profile.sfccCi.importJobId (and optional importJobBody) in config'
            });
            return;
        }

        let baseForNormalize = cred.webdavBaseUrl;
        if (!baseForNormalize && useSfccCi && sfccOpts.instanceHost) {
            baseForNormalize = `https://${sfccOpts.instanceHost}/on/demandware.servlet/webdav/Sites/Impex`;
        }
        if (!baseForNormalize) {
            res.status(400).json({
                error:
                    'Missing WebDAV base URL — set webdavBaseUrl / webdavBaseUrlEnv on this profile, or sfccCi.instanceHost / instanceHostEnv when using SFCC-CI-only upload'
            });
            return;
        }
        if (useSfccCi && !sfccOpts) {
            res.status(400).json({
                error:
                    'SFCC-CI upload enabled but profile.sfccCi is missing or OCAPI client id/secret env vars are not set'
            });
            return;
        }
        if (!useSfccCi && (!cred.username || !cred.password)) {
            res.status(400).json({ error: 'Missing WebDAV credentials' });
            return;
        }

        const instanceHost =
            (sfccOpts && sfccOpts.instanceHost) || instanceHostFromWebdavUrl(cred.webdavBaseUrl);
        if (useSfccCi && !instanceHost) {
            res.status(400).json({
                error:
                    'Cannot derive sandbox hostname — set sfccCi.instanceHost or instanceHostEnv, or a full webdavBaseUrl'
            });
            return;
        }

        // eslint-disable-next-line no-console
        console.log(
            `[webdav upload] Phase: plan — mode=${mode} catalogKey=${key} webdavProfile=${webdavProfileKey} transport=${useSfccCi ? 'sfcc-ci(OCAPI bearer)' : 'webdav(basic)'}`
        );
        // eslint-disable-next-line no-console
        console.log(
            `[webdav upload] Phase: remotePath (request) ${JSON.stringify(String(remotePath).trim())} → resolved path(s) before Impex normalization: ${remoteTargets.map((t) => JSON.stringify(t)).join(', ')}`
        );
        const putPaths = remoteTargets.map((dest) => {
            const destNorm = dest.startsWith('/') ? dest : `/${dest}`;
            return normalizeSfccImpexWebdavPutPath(baseForNormalize, destNorm);
        });
        const fullUrls = putPaths.map((pp) => formatSfccWebdavRequestUrl(baseForNormalize, pp));
        const webdavRoot = String(baseForNormalize).replace(/\/$/, '');
        // eslint-disable-next-line no-console
        console.log(
            `[webdav upload] Phase: WebDAV — client root ${webdavRoot} (PUT path relative to this root; full URL = origin + root path + PUT path)`
        );
        // eslint-disable-next-line no-console
        console.log(
            `[webdav upload] Phase: WebDAV — full request URL(s): ${fullUrls.map((u) => JSON.stringify(u)).join(', ')}`
        );

        const uploads = [];
        let token = null;
        if (useSfccCi) {
            // eslint-disable-next-line no-console
            console.log('[webdav upload] SFCC-CI: obtaining OCAPI token (client_credentials)…');
            token = await sfccCiAuth(sfccOpts.clientId, sfccOpts.clientSecret);
            for (let i = 0; i < basenames.length; i++) {
                const safe = basenames[i];
                const full = path.join(exp, safe);
                const putPath = putPaths[i];
                const fullUrl = fullUrls[i];
                const sitesDir = sfccCiWebdavSitesDirectory(putPath);
                // eslint-disable-next-line no-console
                console.log(
                    `[webdav upload] Phase: transfer (sfcc-ci) — ${fullUrl} ← ${full} | Sites-relative dir ${JSON.stringify(sitesDir)}`
                );
                await sfccCiWebdavUpload(instanceHost, sitesDir, full, token, {});
                uploads.push({ localFile: safe, remotePath: putPath });
            }
        } else {
            const client = createWebdavClient(cred);
            for (let i = 0; i < basenames.length; i++) {
                const safe = basenames[i];
                const full = path.join(exp, safe);
                const body = fs.readFileSync(full);
                const putPath = putPaths[i];
                const fullUrl = fullUrls[i];
                // eslint-disable-next-line no-console
                console.log(`[webdav upload] Phase: transfer — ${fullUrl} ← ${full}`);
                await uploadFile(client, putPath, body, fullUrl);
                uploads.push({ localFile: safe, remotePath: putPath });
            }
        }

        let sfccCiImportExecutions = null;
        if (useSfccImport && profileDef.sfccCi?.importJobId) {
            if (!token) {
                token = await sfccCiAuth(sfccOpts.clientId, sfccOpts.clientSecret);
            }
            const sci = profileDef.sfccCi;
            const jobId = String(sci.importJobId).trim();
            sfccCiImportExecutions = [];
            // eslint-disable-next-line no-console
            console.log(`[webdav upload] SFCC-CI: triggering OCAPI job ${JSON.stringify(jobId)} …`);
            if (sci.importJobBody && typeof sci.importJobBody === 'object' && Object.keys(sci.importJobBody).length) {
                const exec = await sfccCiJobRun(instanceHost, jobId, sci.importJobBody, token);
                sfccCiImportExecutions.push(exec);
            } else {
                const paramName = sci.importFileParameterName || 'ImportFile';
                for (const putPath of putPaths) {
                    const rel = impexRelativePath(putPath);
                    const jobBody = { parameters: [{ name: paramName, value: rel }] };
                    // eslint-disable-next-line no-console
                    console.log(
                        `[webdav upload] SFCC-CI: job execution with ${paramName}=${JSON.stringify(rel)}`
                    );
                    sfccCiImportExecutions.push(await sfccCiJobRun(instanceHost, jobId, jobBody, token));
                }
            }
        }

        // eslint-disable-next-line no-console
        console.log(`[webdav upload] Phase: done — ${uploads.length} file(s) uploaded`);
        res.json({
            ok: true,
            uploads,
            remotePath: uploads.length === 1 ? uploads[0].remotePath : undefined,
            transport: useSfccCi ? 'sfcc-ci' : 'webdav',
            sfccCiImportExecutions
        });
    } catch (e) {
        res.status(500).json({ error: String(e.message || e) });
    }
});

app.post('/api/cloudinary/zip', async (req, res) => {
    try {
        const cfg = getConfig();
        const { productIds } = req.body;
        if (!Array.isArray(productIds) || !productIds.length) {
            res.status(400).json({ error: 'productIds array required' });
            return;
        }
        let cloudinaryProfileKey = req.body.cloudinaryProfileKey;
        if (brandsConfigured(cfg)) {
            const ctx = resolveCatalogContext(cfg, req.body);
            if (ctx.error) {
                res.status(400).json({ error: ctx.error });
                return;
            }
            const b = cfg.brands[ctx.key];
            cloudinaryProfileKey = b.cloudinaryProfileKey;
            if (!cloudinaryProfileKey) {
                res.status(400).json({
                    error: `Brand "${ctx.key}" has no cloudinaryProfileKey in config`
                });
                return;
            }
        }
        const cld = resolveCloudinaryProfile(cfg, process.env, cloudinaryProfileKey);
        if (cld.error) {
            res.status(400).json({ error: cld.error });
            return;
        }
        if (!cld.cloudName || !cld.apiKey || !cld.apiSecret) {
            res.status(400).json({
                error: `Set Cloudinary env vars for profile "${cld.profileKey}" (see .env.passwords.example)`
            });
            return;
        }
        // eslint-disable-next-line no-console
        console.log(
            `[cloudinary] /api/cloudinary/zip profile=${cld.profileKey} cloud=${cld.cloudName} productIds=${productIds.length}`
        );
        const resources = await collectResourcesForProducts(
            cld.cloudName,
            cld.apiKey,
            cld.apiSecret,
            productIds
        );
        if (!resources.length) {
            res.status(404).json({ error: 'No Cloudinary resources matched filename=<id>* for given products' });
            return;
        }
        const zipBuf = await zipCloudinaryResources(resources);
        const name = `cloudinary-${cld.profileKey}-images-${Date.now()}.zip`;
        const dest = path.join(cloudinaryExportsDir(), name);
        fs.writeFileSync(dest, zipBuf);
        // eslint-disable-next-line no-console
        console.log(`[cloudinary] wrote exports/cloudinary/${name} (${zipBuf.length} bytes)`);
        res.json({
            ok: true,
            file: name,
            relativeDir: 'exports/cloudinary',
            resourceCount: resources.length,
            cloudinaryProfile: cld.profileKey
        });
    } catch (e) {
        res.status(500).json({ error: String(e.message || e) });
    }
});

app.post('/api/cloudinary/mirror-upload', async (req, res) => {
    try {
        const cfg = getConfig();
        const { productIds, uploadFolder, targetCloudinaryProfileKey } = req.body;
        const requestedTarget = targetCloudinaryProfileKey != null ? String(targetCloudinaryProfileKey).trim() : '';
        if (requestedTarget && requestedTarget !== CLOUDINARY_MIRROR_TARGET_PROFILE_KEY) {
            res.status(400).json({
                error: `Cloudinary mirror upload only supports target profile "${CLOUDINARY_MIRROR_TARGET_PROFILE_KEY}"`
            });
            return;
        }
        const targetKey = CLOUDINARY_MIRROR_TARGET_PROFILE_KEY;
        const targetCld = resolveCloudinaryProfile(cfg, process.env, targetKey);
        if (targetCld.error) {
            res.status(400).json({ error: targetCld.error });
            return;
        }
        if (!targetCld.cloudName || !targetCld.apiKey || !targetCld.apiSecret) {
            res.status(400).json({
                error: `Set Cloudinary env vars for target profile "${CLOUDINARY_MIRROR_TARGET_PROFILE_KEY}" in cloudinaryProfiles`
            });
            return;
        }

        const zipNames = Array.isArray(req.body.zipFileNames)
            ? [...new Set(req.body.zipFileNames.map((f) => path.basename(String(f))).filter(Boolean))]
            : [];

        if (zipNames.length) {
            const cldDir = cloudinaryExportsDir();
            const paths = [];
            for (const name of zipNames) {
                if (!name.endsWith('.zip')) {
                    res.status(400).json({ error: `Not a .zip in exports/cloudinary: ${name}` });
                    return;
                }
                const full = path.join(cldDir, name);
                if (!full.startsWith(cldDir) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
                    res.status(400).json({
                        error: `Missing Cloudinary zip in exports/cloudinary: ${name}`
                    });
                    return;
                }
                paths.push(full);
            }
            // eslint-disable-next-line no-console
            console.log(
                `[cloudinary] /api/cloudinary/mirror-upload from-zips target=${targetCld.profileKey} (${targetCld.cloudName}) files=${zipNames.join(', ')}`
            );
            const { results, resourceCount } = await uploadLocalCloudinaryZipsToTarget(targetCld, paths, {
                uploadFolder: uploadFolder || undefined
            });
            if (!resourceCount) {
                res.status(404).json({
                    error: 'No files extracted from selected zip(s) (empty archives or only skipped entries such as __MACOSX)'
                });
                return;
            }
            res.json({
                ok: true,
                uploaded: resourceCount,
                mode: 'from-zips',
                zipFileNames: zipNames,
                targetProfile: targetCld.profileKey,
                targetCloud: targetCld.cloudName,
                assets: results.map((r) => ({
                    public_id: r.public_id,
                    secure_url: r.secure_url
                }))
            });
            return;
        }

        if (!Array.isArray(productIds) || !productIds.length) {
            res.status(400).json({
                error: 'Provide zipFileNames[] (zips under exports/cloudinary) or productIds[] to fetch from source Cloudinary'
            });
            return;
        }

        let sourceKey = req.body.sourceCloudinaryProfileKey || req.body.cloudinaryProfileKey;
        if (brandsConfigured(cfg)) {
            const ctx = resolveCatalogContext(cfg, req.body);
            if (ctx.error) {
                res.status(400).json({ error: ctx.error });
                return;
            }
            const b = cfg.brands[ctx.key];
            sourceKey = b.cloudinaryProfileKey;
            if (!sourceKey) {
                res.status(400).json({
                    error: `Brand "${ctx.key}" has no cloudinaryProfileKey in config`
                });
                return;
            }
        }
        if (!sourceKey) {
            res.status(400).json({ error: 'cloudinaryProfileKey (source) required in legacy mode' });
            return;
        }
        const sourceCld = resolveCloudinaryProfile(cfg, process.env, sourceKey);
        if (sourceCld.error) {
            res.status(400).json({ error: sourceCld.error });
            return;
        }
        if (!sourceCld.cloudName || !sourceCld.apiKey || !sourceCld.apiSecret) {
            res.status(400).json({
                error: `Set Cloudinary env vars for source profile "${sourceCld.profileKey}"`
            });
            return;
        }
        // eslint-disable-next-line no-console
        console.log(
            `[cloudinary] /api/cloudinary/mirror-upload source=${sourceCld.profileKey} (${sourceCld.cloudName}) → target=${targetCld.profileKey} (${targetCld.cloudName}) products=${productIds.length}`
        );
        const { results, resourceCount } = await uploadProductImagesToCloudinaryAccount(
            sourceCld,
            targetCld,
            productIds,
            { uploadFolder: uploadFolder || undefined }
        );
        if (!resourceCount) {
            res.status(404).json({
                error: 'No Cloudinary resources matched filename=<id>* on source cloud for given products'
            });
            return;
        }
        res.json({
            ok: true,
            uploaded: resourceCount,
            mode: 'from-source',
            sourceProfile: sourceCld.profileKey,
            targetProfile: targetCld.profileKey,
            targetCloud: targetCld.cloudName,
            assets: results.map((r) => ({
                public_id: r.public_id,
                secure_url: r.secure_url
            }))
        });
    } catch (e) {
        res.status(500).json({ error: String(e.message || e) });
    }
});

app.post('/api/export/full-zip', async (req, res) => {
    try {
        const cfg = getConfig();
        const ctx = resolveCatalogContext(cfg, req.body);
        if (ctx.error) {
            res.status(400).json({ error: ctx.error });
            return;
        }
        const { mode, key } = ctx;
        const wpk = mode === 'brand' ? req.body.webdavProfileKey : undefined;
        const dir = catalogDataPath(cfg, mode, key, wpk);
        if (!fs.existsSync(dir)) {
            res.status(400).json({ error: 'No local catalog for this scope — run Download first' });
            return;
        }
        const inst = mode === 'brand' ? resolveBrandInstanceKey(cfg, key, wpk) : key;
        const name = `catalog-full-${inst}-${key}-${Date.now()}.zip`;
        const dest = path.join(exportsDir(), name);
        const output = fs.createWriteStream(dest);
        const archive = archiver('zip', { zlib: { level: 9 } });
        const done = new Promise((resolve, reject) => {
            output.on('close', resolve);
            archive.on('error', reject);
        });
        archive.pipe(output);
        archive.directory(dir, 'catalog');
        await archive.finalize();
        await done;
        res.json({ ok: true, file: name });
    } catch (e) {
        res.status(500).json({ error: String(e.message || e) });
    }
});

app.get('/api/exports/download', (req, res) => {
    try {
        const name = path.basename((req.query.name || '').toString());
        if (!name) {
            res.status(400).send('name required');
            return;
        }
        const base = exportsDir();
        const full = path.join(base, name);
        if (!full.startsWith(base) || !fs.existsSync(full)) {
            res.status(404).send('not found');
            return;
        }
        res.download(full);
    } catch (e) {
        res.status(500).send(String(e.message || e));
    }
});

const PORT = Number(process.env.PORT) || 3790;
app.listen(PORT, () => {
    // eslint-disable-next-line no-console
    console.log(`Catalog WebDAV tool: http://localhost:${PORT}`);
});
