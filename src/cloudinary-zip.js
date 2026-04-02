/**
 * Cloudinary Admin Search API → zip downloaded assets + signed uploads to another cloud.
 */
import archiver from 'archiver';
import AdmZip from 'adm-zip';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** SHA-1 signature for authenticated upload (params sorted, api_secret appended). */
export function signCloudinaryUpload(paramsToSign, apiSecret) {
    const keys = Object.keys(paramsToSign)
        .filter((k) => paramsToSign[k] != null && paramsToSign[k] !== '')
        .sort();
    const str = keys.map((k) => `${k}=${paramsToSign[k]}`).join('&');
    return crypto.createHash('sha1').update(str + apiSecret).digest('hex');
}

export function resourceTypeForFilename(filename) {
    const ext = path.extname(filename).toLowerCase();
    if (['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.tif', '.tiff', '.ico', '.svg'].includes(ext)) {
        return 'image';
    }
    return 'raw';
}

/**
 * Upload one file buffer to a Cloudinary cloud (signed request).
 * @param {{ cloudName: string, apiKey: string, apiSecret: string }} target
 */
export async function uploadBufferToCloudinary(target, buffer, opts = {}) {
    const { cloudName, apiKey, apiSecret } = target;
    const {
        folder,
        publicId,
        filename = 'upload.bin',
        overwrite = 'true',
        resourceType = 'image'
    } = opts;
    const timestamp = Math.floor(Date.now() / 1000);
    const paramsToSign = { timestamp };
    if (folder) {
        paramsToSign.folder = folder;
    }
    if (publicId) {
        paramsToSign.public_id = publicId;
    }
    if (overwrite) {
        paramsToSign.overwrite = overwrite;
    }
    const signature = signCloudinaryUpload(paramsToSign, apiSecret);
    const url = `https://api.cloudinary.com/v1_1/${cloudName}/${resourceType}/upload`;
    // eslint-disable-next-line no-console
    console.log(
        `[cloudinary] upload POST ${resourceType}/upload cloud=${cloudName} folder=${JSON.stringify(folder || '')} public_id=${JSON.stringify(publicId || '')} bytes=${buffer.length}`
    );
    const form = new FormData();
    form.append('file', new Blob([buffer]), filename);
    form.append('api_key', apiKey);
    form.append('timestamp', String(timestamp));
    form.append('signature', signature);
    if (folder) {
        form.append('folder', folder);
    }
    if (publicId) {
        form.append('public_id', publicId);
    }
    if (overwrite) {
        form.append('overwrite', overwrite);
    }
    const res = await fetch(url, { method: 'POST', body: form });
    const text = await res.text();
    if (!res.ok) {
        // eslint-disable-next-line no-console
        console.log(`[cloudinary] upload failed status=${res.status} ${text.slice(0, 400)}`);
        throw new Error(`Cloudinary upload failed: ${res.status} ${text}`);
    }
    let data;
    try {
        data = JSON.parse(text);
    } catch {
        throw new Error(`Cloudinary upload: bad JSON response`);
    }
    // eslint-disable-next-line no-console
    console.log(`[cloudinary] upload ok public_id=${JSON.stringify(data.public_id)}`);
    return data;
}

/**
 * Same Search + fetch as the zip download, then uploads each asset into `target` (e.g. testdeckers).
 *
 * @param {{ cloudName: string, apiKey: string, apiSecret: string }} source
 * @param {{ cloudName: string, apiKey: string, apiSecret: string }} target
 * @param {string[]} productIds
 * @param {{ uploadFolder?: string }} [options]
 * @returns {Promise<{ results: object[], resourceCount: number }>}
 */
export async function uploadProductImagesToCloudinaryAccount(source, target, productIds, options = {}) {
    const uploadFolder = (options.uploadFolder || 'deckers-test-import').replace(/^\/+|\/+$/g, '');
    // eslint-disable-next-line no-console
    console.log(
        `[cloudinary] mirror upload → cloud=${target.cloudName} folder=${JSON.stringify(uploadFolder)} (source cloud=${source.cloudName}, ${productIds.length} product id(s))`
    );
    const resources = await collectResourcesForProducts(
        source.cloudName,
        source.apiKey,
        source.apiSecret,
        productIds
    );
    if (!resources.length) {
        return { results: [], resourceCount: 0 };
    }
    const results = [];
    let i = 0;
    for (const r of resources) {
        i++;
        const buf = await fetchBuffer(r.secure_url, `[mirror ${i}/${resources.length}] public_id=${JSON.stringify(r.public_id)}`);
        const urlPath = new URL(r.secure_url).pathname;
        const ext = path.extname(urlPath) || '.jpg';
        const publicId = r.public_id.replace(/\//g, '_') || `asset_${i}`;
        const filename = `${publicId}${ext}`;
        const rt = resourceTypeForFilename(filename);
        const data = await uploadBufferToCloudinary(target, buf, {
            folder: uploadFolder,
            publicId,
            filename,
            resourceType: rt
        });
        results.push(data);
    }
    // eslint-disable-next-line no-console
    console.log(`[cloudinary] mirror complete — ${results.length} file(s) uploaded to ${target.cloudName}`);
    return { results, resourceCount: results.length };
}

/**
 * @param {number} [maxResults] capped at 500 (Cloudinary Search API typical limit)
 * @returns {Promise<object>} Raw JSON body (resources, total_count, next_cursor, etc.)
 */
export async function cloudinarySearchRequest(cloudName, apiKey, apiSecret, expression, maxResults = 500) {
    const capped = Math.min(500, Math.max(1, parseInt(String(maxResults), 10) || 500));
    const url = `https://api.cloudinary.com/v1_1/${cloudName}/resources/search`;
    // eslint-disable-next-line no-console
    console.log(
        `[cloudinary] search POST resources/search cloud=${cloudName} expression=${JSON.stringify(expression)} max_results=${capped}`
    );
    const auth = Buffer.from(`${apiKey}:${apiSecret}`).toString('base64');
    const res = await fetch(url, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Basic ${auth}`
        },
        body: JSON.stringify({ expression, max_results: capped })
    });
    const text = await res.text();
    let data = {};
    try {
        data = text ? JSON.parse(text) : {};
    } catch {
        data = { raw: text };
    }
    if (!res.ok) {
        const errMsg =
            (data && data.error && (data.error.message || JSON.stringify(data.error))) ||
            (typeof data.raw === 'string' ? data.raw : text) ||
            res.statusText;
        // eslint-disable-next-line no-console
        console.log(`[cloudinary] search failed status=${res.status} body=${String(errMsg).slice(0, 500)}`);
        throw new Error(`Cloudinary search failed: ${res.status} ${errMsg}`);
    }
    const resources = data.resources || [];
    // eslint-disable-next-line no-console
    console.log(`[cloudinary] search ok — ${resources.length} resource(s) for ${JSON.stringify(expression)}`);
    return data;
}

async function searchExpression(cloudName, apiKey, apiSecret, expression) {
    const data = await cloudinarySearchRequest(cloudName, apiKey, apiSecret, expression, 500);
    return data.resources || [];
}

/**
 * @param {string[]} productIds
 * @returns {Promise<Array<{ secure_url: string, public_id: string }>>}
 */
export async function collectResourcesForProducts(cloudName, apiKey, apiSecret, productIds) {
    // eslint-disable-next-line no-console
    console.log(
        `[cloudinary] collectResourcesForProducts cloud=${cloudName} productIds=${productIds.length} (${productIds.slice(0, 15).join(', ')}${productIds.length > 15 ? '…' : ''})`
    );
    const seen = new Set();
    const out = [];
    for (const id of productIds) {
        const expression = `filename:${id}*`;
        const resources = await searchExpression(cloudName, apiKey, apiSecret, expression);
        let added = 0;
        for (const r of resources) {
            if (r.secure_url && r.public_id && !seen.has(r.public_id)) {
                seen.add(r.public_id);
                out.push({ secure_url: r.secure_url, public_id: r.public_id });
                added++;
            }
        }
        // eslint-disable-next-line no-console
        console.log(
            `[cloudinary] productId=${JSON.stringify(id)} — ${resources.length} hit(s), ${added} new unique public_id(s) (total unique so far: ${out.length})`
        );
    }
    // eslint-disable-next-line no-console
    console.log(`[cloudinary] collect done — ${out.length} unique asset(s) to download`);
    return out;
}

async function fetchBuffer(url, meta = '') {
    // eslint-disable-next-line no-console
    console.log(`[cloudinary] download GET ${meta || url}`);
    const res = await fetch(url);
    if (!res.ok) {
        // eslint-disable-next-line no-console
        console.log(`[cloudinary] download failed status=${res.status} ${meta || url}`);
        throw new Error(`Download failed ${res.status} ${url}`);
    }
    const ab = await res.arrayBuffer();
    const buf = Buffer.from(ab);
    // eslint-disable-next-line no-console
    console.log(`[cloudinary] download ok ${meta || url} — ${buf.length} bytes`);
    return buf;
}

/**
 * @returns {Promise<Buffer>}
 */
export function zipCloudinaryResources(resources) {
    // eslint-disable-next-line no-console
    console.log(`[cloudinary] zipCloudinaryResources — ${resources.length} file(s)`);
    return new Promise((resolve, reject) => {
        const chunks = [];
        const archive = archiver('zip', { zlib: { level: 9 } });
        archive.on('error', reject);
        archive.on('data', (c) => chunks.push(c));
        archive.on('end', () => {
            const zipBuf = Buffer.concat(chunks);
            // eslint-disable-next-line no-console
            console.log(`[cloudinary] zip finalized — ${zipBuf.length} bytes`);
            resolve(zipBuf);
        });

        (async () => {
            try {
                let i = 0;
                for (const r of resources) {
                    i++;
                    const ext = path.extname(new URL(r.secure_url).pathname) || '.bin';
                    const safeName = `${r.public_id.replace(/\//g, '_')}${ext}`;
                    const meta = `[${i}/${resources.length}] public_id=${JSON.stringify(r.public_id)} → ${safeName}`;
                    const buf = await fetchBuffer(r.secure_url, meta);
                    archive.append(buf, { name: safeName });
                    // eslint-disable-next-line no-console
                    console.log(`[cloudinary] zip append ${safeName} (${buf.length} bytes)`);
                }
                // eslint-disable-next-line no-console
                console.log('[cloudinary] zip finalizing…');
                await archive.finalize();
            } catch (e) {
                // eslint-disable-next-line no-console
                console.log(`[cloudinary] zip error: ${e?.message || e}`);
                reject(e);
            }
        })();
    });
}

/**
 * @param {Buffer} zipBuf
 * @returns {Array<{ relativePath: string, buffer: Buffer, filename: string }>}
 */
export function listExtractableEntriesFromZipBuffer(zipBuf) {
    const zip = new AdmZip(zipBuf);
    const out = [];
    for (const e of zip.getEntries()) {
        if (e.isDirectory) {
            continue;
        }
        const raw = e.rawEntryName != null ? e.rawEntryName.toString() : String(e.entryName);
        const norm = raw.replace(/\\/g, '/').replace(/^\/+/, '');
        if (!norm || norm.includes('..')) {
            continue;
        }
        const segs = norm.split('/');
        if (segs[0] === '__MACOSX') {
            continue;
        }
        const base = segs[segs.length - 1];
        if (!base || base.startsWith('.')) {
            continue;
        }
        const buf = e.getData();
        if (!buf || !buf.length) {
            continue;
        }
        out.push({ relativePath: norm, buffer: Buffer.from(buf), filename: base });
    }
    return out;
}

/**
 * Upload every extractable file from local Cloudinary zip(s) into `target` (e.g. testdeckers).
 *
 * @param {{ cloudName: string, apiKey: string, apiSecret: string }} target
 * @param {string[]} zipAbsolutePaths
 * @param {{ uploadFolder?: string }} [options]
 */
export async function uploadLocalCloudinaryZipsToTarget(target, zipAbsolutePaths, options = {}) {
    const uploadFolder = (options.uploadFolder || 'deckers-test-import').replace(/^\/+|\/+$/g, '');
    // eslint-disable-next-line no-console
    console.log(
        `[cloudinary] upload from local zip(s) → cloud=${target.cloudName} folder=${JSON.stringify(uploadFolder)} (${zipAbsolutePaths.length} zip file(s))`
    );
    const results = [];
    let zi = 0;
    for (const zipPath of zipAbsolutePaths) {
        zi++;
        const zipBuf = fs.readFileSync(zipPath);
        const entries = listExtractableEntriesFromZipBuffer(zipBuf);
        // eslint-disable-next-line no-console
        console.log(`[cloudinary] zip ${zi}/${zipAbsolutePaths.length} ${path.basename(zipPath)} — ${entries.length} entries`);
        let ei = 0;
        for (const ent of entries) {
            ei++;
            const ext = path.extname(ent.filename) || '.bin';
            const withoutExt = ent.relativePath.replace(/\.[^/.]+$/, '');
            const publicId = withoutExt.replace(/\//g, '_') || `asset_${ei}`;
            const rt = resourceTypeForFilename(ent.filename);
            // eslint-disable-next-line no-console
            console.log(
                `[cloudinary] from-zip [${ei}/${entries.length}] public_id=${JSON.stringify(publicId)} file=${JSON.stringify(ent.filename)}`
            );
            const data = await uploadBufferToCloudinary(target, ent.buffer, {
                folder: uploadFolder,
                publicId,
                filename: ent.filename,
                resourceType: rt
            });
            results.push(data);
        }
    }
    // eslint-disable-next-line no-console
    console.log(`[cloudinary] from-zip complete — ${results.length} file(s) uploaded to ${target.cloudName}`);
    return { results, resourceCount: results.length };
}
