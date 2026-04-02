/**
 * Recursive download / upload helpers for SFCC WebDAV.
 */
import { createClient } from 'webdav';
import fs from 'node:fs';
import path from 'node:path';

/**
 * @param {{ webdavBaseUrl: string, username: string, password: string }} cfg
 */
export function createWebdavClient(cfg) {
    const url = cfg.webdavBaseUrl.replace(/\/$/, '');
    return createClient(url, {
        username: cfg.username,
        password: cfg.password
    });
}

/**
 * @param {import('webdav').WebDAVClient} client
 * @param {string} remoteDir path relative to client root (usually '' or '/')
 * @param {string} localRoot absolute local directory
 */
export async function downloadTree(client, remoteDir, localRoot) {
    fs.mkdirSync(localRoot, { recursive: true });
    const rootDir = remoteDir || '/';
    const normalizedRoot = rootDir === '/' ? '/' : rootDir.replace(/\/+$/, '');
    const items = await client.getDirectoryContents(rootDir, { deep: true });
    for (const item of items) {
        if (item.type !== 'file') {
            continue;
        }
        const fn = item.filename || item.basename;
        if (!fn) {
            continue;
        }
        let rel = fn.startsWith('/') ? fn.slice(1) : fn;
        const rootNoLead = normalizedRoot.startsWith('/') ? normalizedRoot.slice(1) : normalizedRoot;
        if (rootNoLead && rel.startsWith(`${rootNoLead}/`)) {
            rel = rel.slice(rootNoLead.length + 1);
        } else if (rootNoLead && rel === rootNoLead) {
            rel = path.basename(rel);
        }
        const dest = path.join(localRoot, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        const buf = await client.getFileContents(fn, { format: 'binary' });
        fs.writeFileSync(dest, Buffer.from(buf));
    }
}

/**
 * @param {import('webdav').WebDAVClient} client
 * @param {string} remotePath path relative to client root (leading /)
 * @param {Buffer} body
 * @param {string} [fullUrlForLog] complete HTTPS URL for console output only
 */
export async function uploadFile(client, remotePath, body, fullUrlForLog = null) {
    const p = remotePath.startsWith('/') ? remotePath : `/${remotePath}`;
    // eslint-disable-next-line no-console
    console.log(
        fullUrlForLog
            ? `[webdav upload] putFileContents ${fullUrlForLog} bytes=${body?.length ?? 0} (overwrite: true)`
            : `[webdav upload] putFileContents path=${JSON.stringify(p)} bytes=${body?.length ?? 0} (overwrite: true)`
    );
    await client.putFileContents(p, body, { overwrite: true });
}
