/**
 * Wraps sfcc-ci (CommonJS) for OCAPI token WebDAV upload + job execution.
 */
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const sfcc = require('sfcc-ci');

/**
 * Path relative to .../webdav/Sites (sfcc-ci data:upload --target) for the parent folder of the file.
 * putPath is Impex-relative, e.g. /src/catalog/foo.xml → /Impex/src/catalog
 */
export function sfccCiWebdavSitesDirectory(putPath) {
    const p = putPath.startsWith('/') ? putPath : `/${putPath}`;
    const d = path.posix.dirname(p);
    if (d === '/') {
        return '/Impex';
    }
    return `/Impex${d}`;
}

export function impexRelativePath(putPath) {
    return putPath.replace(/^\/+/, '');
}

export function sfccCiAuth(clientId, clientSecret) {
    return new Promise((resolve, reject) => {
        sfcc.auth.auth(clientId, clientSecret, (err, token) => {
            if (err) {
                reject(err);
                return;
            }
            if (!token) {
                reject(new Error('sfcc-ci auth returned no token'));
                return;
            }
            resolve(token);
        });
    });
}

export function sfccCiWebdavUpload(instanceHost, webdavSitesDir, localFileAbs, token, options = {}) {
    return new Promise((resolve, reject) => {
        sfcc.webdav.upload(instanceHost, webdavSitesDir, localFileAbs, token, options, (err) => {
            if (err) {
                reject(err);
                return;
            }
            resolve();
        });
    });
}

export function sfccCiJobRun(instanceHost, jobId, requestBody, token) {
    return new Promise((resolve, reject) => {
        sfcc.job.run(instanceHost, jobId, requestBody, token, (err, res) => {
            if (err && !res) {
                reject(err);
                return;
            }
            if (!res) {
                reject(err || new Error('No response from sfcc-ci job.run'));
                return;
            }
            const code = res.statusCode;
            if (code === 200 || code === 202) {
                if (res.body && res.body.fault) {
                    reject(new Error(res.body.fault.message || 'OCAPI fault'));
                    return;
                }
                resolve(res.body);
                return;
            }
            const msg =
                (res.body && res.body.fault && res.body.fault.message) ||
                res.statusMessage ||
                `HTTP ${code}`;
            reject(new Error(msg));
        });
    });
}
