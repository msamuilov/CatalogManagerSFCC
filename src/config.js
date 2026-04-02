import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const toolRoot = path.join(__dirname, '..');

export function loadToolConfig() {
    const local = path.join(toolRoot, 'config.local.json');
    const example = path.join(toolRoot, 'config.example.json');
    const src = fs.existsSync(local) ? local : example;
    if (!fs.existsSync(src)) {
        throw new Error('Missing config.local.json (copy from config.example.json)');
    }
    return JSON.parse(fs.readFileSync(src, 'utf8'));
}

export function localCatalogBaseAbs(toolRootArg, cfg) {
    const rel = cfg.localCatalogDir || 'data/catalog';
    return path.isAbsolute(rel) ? rel : path.join(toolRootArg, rel);
}

export function catalogDataPathForProfile(toolRootArg, cfg, profileKey) {
    return path.join(localCatalogBaseAbs(toolRootArg, cfg), profileKey);
}

export function profileIndexPath(toolRootArg, profileKey) {
    return path.join(toolRootArg, 'data', 'index', `${profileKey}.json`);
}

/** Second path segment under data/catalog/<instance>/ (defaults to brand key; optional catalogFolder override). */
export function brandCatalogFolderName(cfg, brandKey) {
    const b = cfg.brands && cfg.brands[brandKey];
    if (!b) {
        return brandKey;
    }
    const cf = b.catalogFolder != null && String(b.catalogFolder).trim() !== '' ? String(b.catalogFolder).trim() : '';
    return cf || brandKey;
}

/**
 * WebDAV profile key (staging instance, etc.) used for brand-local storage.
 * Request may override (UI "Download from instance"); must match a key in cfg.profiles.
 */
export function resolveBrandInstanceKey(cfg, brandKey, requestedProfileKey) {
    const b = cfg.brands && cfg.brands[brandKey];
    if (!b) {
        return null;
    }
    const req = (requestedProfileKey || '').toString().trim();
    if (req && cfg.profiles && cfg.profiles[req]) {
        return req;
    }
    return b.webdavProfileKey;
}

/** Local mirror: data/catalog/<instance>/<brandFolder>/ */
export function catalogDataPathForBrand(toolRootArg, cfg, brandKey, webdavProfileKey) {
    const instanceKey = resolveBrandInstanceKey(cfg, brandKey, webdavProfileKey);
    const sub = brandCatalogFolderName(cfg, brandKey);
    return path.join(localCatalogBaseAbs(toolRootArg, cfg), instanceKey, sub);
}

/** Per instance + brand: data/index/<instance>-<brand>.json */
export function brandIndexPath(toolRootArg, cfg, brandKey, webdavProfileKey) {
    const instanceKey = resolveBrandInstanceKey(cfg, brandKey, webdavProfileKey);
    return path.join(toolRootArg, 'data', 'index', `${instanceKey}-${brandKey}.json`);
}

const BRAND_WEBDAV_OVERRIDE_KEYS = [
    'remoteDir',
    'remoteDirEnv',
    'masterCatalogArchiveDir',
    'masterCatalogArchiveDirEnv',
    'webdavBaseUrl',
    'webdavBaseUrlEnv',
    'usernameEnv',
    'passwordEnv',
    'sfccCi'
];

export function mergeProfileWithBrandOverrides(baseProfile, brandDef) {
    const merged = { ...baseProfile };
    for (const k of BRAND_WEBDAV_OVERRIDE_KEYS) {
        if (brandDef[k] != null && brandDef[k] !== '') {
            merged[k] = brandDef[k];
        }
    }
    return merged;
}

/**
 * WebDAV credentials for a brand: base profile (realm) + optional per-brand path/url overrides.
 */
export function resolveBrandCredentials(cfg, brandKey, env, baseProfileKeyOverride) {
    const b = cfg.brands && cfg.brands[brandKey];
    if (!b || !b.webdavProfileKey) {
        return null;
    }
    const baseKey = baseProfileKeyOverride || b.webdavProfileKey;
    const base = cfg.profiles[baseKey];
    if (!base) {
        return null;
    }
    const merged = mergeProfileWithBrandOverrides(base, b);
    return resolveProfileCredentials(merged, env);
}

export function brandsConfigured(cfg) {
    return cfg.brands && typeof cfg.brands === 'object' && Object.keys(cfg.brands).length > 0;
}

export function profileRole(profile) {
    const r = profile && profile.role;
    if (r === 'sandbox') {
        return 'sandbox';
    }
    return 'staging';
}

function normalizeWebdavUrl(url) {
    const t = (url || '').trim();
    if (!t) {
        return '';
    }
    if (/^https?:\/\//i.test(t)) {
        return t;
    }
    return `https://${t}`;
}

/**
 * SFCC Impex WebDAV root must include /on/demandware.servlet/webdav before /Sites/Impex.
 * BM-style or copy-paste URLs often omit the servlet segment; fix so PUT/download targets match SFCC.
 * Host-only URLs (path /) are expanded to the standard Impex WebDAV root.
 */
function canonicalizeImpexWebdavBaseUrl(url) {
    const t = (url || '').trim().replace(/\/+$/, '');
    if (!t || /\/webdav\//i.test(t)) {
        return t;
    }
    try {
        const u = new URL(t);
        const path = (u.pathname || '/').replace(/\/+$/, '') || '/';
        if (path === '/' || path === '') {
            u.pathname = '/on/demandware.servlet/webdav/Sites/Impex';
            return u.toString().replace(/\/+$/, '');
        }
        if (!/^\/Sites\/Impex$/i.test(path)) {
            return t;
        }
        u.pathname = '/on/demandware.servlet/webdav/Sites/Impex';
        return u.toString().replace(/\/+$/, '');
    } catch {
        return t;
    }
}

/**
 * When the WebDAV client root is .../webdav/Sites/Impex, resource paths must be Impex-relative (/src/...).
 * Strip a duplicate BM-style /Sites/Impex prefix from PUT paths.
 */
export function normalizeSfccImpexWebdavPutPath(webdavBaseUrl, remoteAbsolutePath) {
    const p = remoteAbsolutePath.startsWith('/') ? remoteAbsolutePath : `/${remoteAbsolutePath}`;
    const base = String(webdavBaseUrl || '').trim();
    if (!base) {
        return p;
    }
    try {
        const bu = new URL(base);
        const bp = (bu.pathname || '').replace(/\/+$/, '');
        const isImpexServletRoot = /\/Sites\/Impex$/i.test(bp) && /\/webdav\//i.test(bp);
        if (!isImpexServletRoot) {
            return p;
        }
        if (/^\/Sites\/Impex(\/|$)/i.test(p)) {
            const rest = p.replace(/^\/Sites\/Impex/i, '') || '/';
            return rest.startsWith('/') ? rest : `/${rest}`;
        }
        return p;
    } catch {
        return p;
    }
}

/** Full HTTPS URL for a WebDAV resource (logging), using canonical base + Impex-relative PUT path. */
export function formatSfccWebdavRequestUrl(webdavBaseUrl, putPathForClient) {
    const base = String(webdavBaseUrl || '').trim().replace(/\/+$/, '');
    const p = putPathForClient.startsWith('/') ? putPathForClient : `/${putPathForClient}`;
    if (!base) {
        return p;
    }
    try {
        const u = new URL(base);
        const bp = (u.pathname || '').replace(/\/+$/, '');
        return `${u.origin}${bp}${p}`;
    } catch {
        return `${base}${p}`;
    }
}

function normalizeRemoteDir(remoteDir) {
    const t = String(remoteDir || '').trim();
    if (!t || t === '/') {
        return '/';
    }
    const withLeading = t.startsWith('/') ? t : `/${t}`;
    return withLeading.replace(/\/+$/, '');
}

function normalizeOptionalRemoteDir(remoteDir) {
    if (remoteDir == null) {
        return '';
    }
    const t = String(remoteDir).trim();
    if (!t) {
        return '';
    }
    return normalizeRemoteDir(t);
}

export function resolveProfileCredentials(profile, env) {
    const uKey = profile.usernameEnv;
    const pKey = profile.passwordEnv;
    const urlEnvKey = profile.webdavBaseUrlEnv;
    const urlFromEnv = urlEnvKey && env[urlEnvKey] ? normalizeWebdavUrl(String(env[urlEnvKey])) : '';
    const urlFromConfig =
        profile.webdavBaseUrl != null && profile.webdavBaseUrl !== ''
            ? normalizeWebdavUrl(String(profile.webdavBaseUrl))
            : '';
    const remoteDirEnvKey = profile.remoteDirEnv;
    const remoteDirFromEnv =
        remoteDirEnvKey && env[remoteDirEnvKey] ? normalizeRemoteDir(env[remoteDirEnvKey]) : '';
    const remoteDirFromConfig =
        profile.remoteDir != null && profile.remoteDir !== ''
            ? normalizeRemoteDir(profile.remoteDir)
            : '';
    const masterArchiveEnvKey = profile.masterCatalogArchiveDirEnv;
    const masterArchiveFromEnv =
        masterArchiveEnvKey && env[masterArchiveEnvKey]
            ? normalizeOptionalRemoteDir(env[masterArchiveEnvKey])
            : '';
    const masterArchiveFromConfig = normalizeOptionalRemoteDir(profile.masterCatalogArchiveDir);
    const mergedBase = urlFromEnv || urlFromConfig;
    return {
        webdavBaseUrl: mergedBase ? canonicalizeImpexWebdavBaseUrl(mergedBase) : '',
        remoteDir: remoteDirFromEnv || remoteDirFromConfig || '/',
        masterCatalogArchiveDir:
            masterArchiveFromEnv ||
            masterArchiveFromConfig ||
            '/on/demandware.servlet/webdav/Sites/Impex/src/masterCatalog/Archive',
        username: (uKey && env[uKey]) || profile.username || '',
        password: (pKey && env[pKey]) || profile.password || ''
    };
}

export function instanceHostFromWebdavUrl(webdavBaseUrl) {
    try {
        return new URL(String(webdavBaseUrl || '').trim()).hostname;
    } catch {
        return '';
    }
}

/**
 * sfcc-ci: OCAPI client credentials + optional import job (see profile.sfccCi in config).
 */
export function resolveSfccCiSettings(profile, env) {
    const s = profile && profile.sfccCi;
    if (!s || typeof s !== 'object') {
        return null;
    }
    const id =
        (s.clientIdEnv && env[s.clientIdEnv] ? String(env[s.clientIdEnv]) : '') ||
        (s.clientId != null ? String(s.clientId) : '');
    const sec =
        (s.clientSecretEnv && env[s.clientSecretEnv] ? String(env[s.clientSecretEnv]) : '') ||
        (s.clientSecret != null ? String(s.clientSecret) : '');
    if (!id.trim() || !sec.trim()) {
        return null;
    }
    const hostRaw =
        (s.instanceHostEnv && env[s.instanceHostEnv] ? String(env[s.instanceHostEnv]).trim() : '') ||
        (s.instanceHost != null ? String(s.instanceHost).trim() : '');
    const host = hostRaw.replace(/^https?:\/\//i, '').split('/')[0];
    return {
        clientId: id.trim(),
        clientSecret: sec.trim(),
        instanceHost: host,
        importJobId: s.importJobId ? String(s.importJobId).trim() : '',
        importJobBody: s.importJobBody && typeof s.importJobBody === 'object' ? s.importJobBody : null,
        importFileParameterName: s.importFileParameterName
            ? String(s.importFileParameterName)
            : 'ImportFile'
    };
}

export function profileSfccCiImportReady(profile) {
    const s = profile && profile.sfccCi;
    return !!(s && s.importJobId && String(s.importJobId).trim());
}

export function resolveCloudinaryProfile(cfg, env, profileKey) {
    const profiles = cfg.cloudinaryProfiles;
    if (profiles && typeof profiles === 'object') {
        const key = profileKey || cfg.defaultCloudinaryProfileKey || Object.keys(profiles)[0];
        const p = profiles[key];
        if (!p) {
            return {
                cloudName: null,
                apiKey: null,
                apiSecret: null,
                profileKey: key,
                error: `Unknown cloudinary profile: ${key}`
            };
        }
        const cn = (p.cloudNameEnv && env[p.cloudNameEnv]) || p.cloudName;
        const apiKey = (p.apiKeyEnv && env[p.apiKeyEnv]) || p.apiKey;
        const apiSecret = (p.apiSecretEnv && env[p.apiSecretEnv]) || p.apiSecret;
        return { cloudName: cn, apiKey, apiSecret, profileKey: key };
    }
    const c = cfg.cloudinary || {};
    const cn = (c.cloudNameEnv && env[c.cloudNameEnv]) || c.cloudName;
    const apiKey = (c.apiKeyEnv && env[c.apiKeyEnv]) || c.apiKey;
    const apiSecret = (c.apiSecretEnv && env[c.apiSecretEnv]) || c.apiSecret;
    return { cloudName: cn, apiKey, apiSecret, profileKey: 'default' };
}
