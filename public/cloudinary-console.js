/* global document, fetch, console */

const logEl = document.getElementById('log');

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

function logConsoleError(context, detail) {
    if (detail instanceof Error) {
        console.error('[cloudinary-console]', context, detail.message, detail);
    } else if (detail !== undefined) {
        console.error('[cloudinary-console]', context, detail);
    } else {
        console.error('[cloudinary-console]', context);
    }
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
        logConsoleError(`${path} → HTTP ${r.status}`, data.error || data || r.statusText);
        throw new Error(data.error || r.statusText);
    }
    return data;
}

function buildRegex(pattern, ignoreCase) {
    if (!pattern || !String(pattern).trim()) {
        return null;
    }
    try {
        return new RegExp(String(pattern), ignoreCase ? 'i' : '');
    } catch (e) {
        logConsoleError('Invalid regex', e);
        throw new Error(`Invalid regex: ${e.message || e}`);
    }
}

function testPublicId(re, publicId) {
    if (!re) {
        return null;
    }
    const s = publicId != null ? String(publicId) : '';
    return re.test(s);
}

function renderTable(resources, re) {
    const wrap = document.getElementById('resultsWrap');
    if (!resources.length) {
        wrap.innerHTML = '<p class="hint">No resources in this page of results.</p>';
        return;
    }
    const showMatch = re != null;
    const cols = showMatch
        ? ['Match', 'public_id', 'type', 'format', 'bytes', 'Link']
        : ['public_id', 'type', 'format', 'bytes', 'Link'];
    let html = '<table class="console-results"><thead><tr>';
    for (const c of cols) {
        html += `<th>${c}</th>`;
    }
    html += '</tr></thead><tbody>';
    for (const r of resources) {
        const pid = r.public_id != null ? String(r.public_id) : '';
        const match = testPublicId(re, pid);
        const rowClass =
            showMatch && match === true ? 'regex-match' : showMatch && match === false ? 'regex-nomatch' : '';
        html += `<tr class="${rowClass}">`;
        if (showMatch) {
            const badge =
                match === true
                    ? '<span class="badge badge-yes">yes</span>'
                    : '<span class="badge badge-no">no</span>';
            html += `<td>${badge}</td>`;
        }
        const url = r.secure_url || r.url || '';
        const link = url
            ? `<a href=${JSON.stringify(url)} target="_blank" rel="noopener">open</a>`
            : '—';
        html += `<td class="mono">${escapeHtml(pid)}</td>`;
        html += `<td>${escapeHtml(r.resource_type || '')}</td>`;
        html += `<td>${escapeHtml(r.format || '')}</td>`;
        html += `<td>${r.bytes != null ? escapeHtml(String(r.bytes)) : '—'}</td>`;
        html += `<td>${link}</td>`;
        html += '</tr>';
    }
    html += '</tbody></table>';
    wrap.innerHTML = html;
}

function escapeHtml(s) {
    return String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

async function loadProfiles() {
    const data = await api('/api/profiles');
    const sel = document.getElementById('profile');
    sel.innerHTML = '';
    const cld = data.cloudinaryProfiles && Object.keys(data.cloudinaryProfiles).length ? data.cloudinaryProfiles : {};
    const keys = Object.keys(cld);
    if (!keys.length) {
        const o = document.createElement('option');
        o.value = '';
        o.textContent = '(no cloudinaryProfiles in config)';
        sel.appendChild(o);
        return;
    }
    for (const k of keys) {
        const o = document.createElement('option');
        o.value = k;
        o.textContent = `${cld[k].label || k} (${k})`;
        sel.appendChild(o);
    }
    const def = lsGet('cldConsole:profile') || data.defaultCloudinaryProfileKey || keys[0];
    if (def && [...sel.options].some((o) => o.value === def)) {
        sel.value = def;
    }
    const ex = lsGet('cldConsole:expression');
    if (ex != null && ex !== '') {
        document.getElementById('expression').value = ex;
    } else {
        document.getElementById('expression').value = 'public_id=*';
    }
    const mx = lsGet('cldConsole:maxResults');
    if (mx != null && mx !== '') {
        const n = parseInt(mx, 10);
        if (n >= 1 && n <= 500) {
            document.getElementById('maxResults').value = String(n);
        }
    }
    const rx = lsGet('cldConsole:regex');
    if (rx != null) {
        document.getElementById('regex').value = rx;
    }
    document.getElementById('regexIgnoreCase').checked = lsGet('cldConsole:regexIC') === '1';
}

document.getElementById('profile').addEventListener('change', () => {
    lsSet('cldConsole:profile', document.getElementById('profile').value);
});

document.getElementById('expression').addEventListener('input', () => {
    lsSet('cldConsole:expression', document.getElementById('expression').value || '');
});

document.getElementById('maxResults').addEventListener('input', () => {
    lsSet('cldConsole:maxResults', document.getElementById('maxResults').value || '');
});

document.getElementById('regex').addEventListener('input', () => {
    lsSet('cldConsole:regex', document.getElementById('regex').value || '');
});

document.getElementById('regexIgnoreCase').addEventListener('change', () => {
    lsSet('cldConsole:regexIC', document.getElementById('regexIgnoreCase').checked ? '1' : '0');
});

document.getElementById('btnSearch').addEventListener('click', async () => {
    const summary = document.getElementById('summary');
    const regexErr = document.getElementById('regexError');
    summary.textContent = '';
    regexErr.classList.add('hidden');
    regexErr.textContent = '';
    document.getElementById('resultsWrap').innerHTML = '';

    const profile = document.getElementById('profile').value;
    if (!profile) {
        const msg = 'Select a Cloudinary profile';
        log(`ERROR: ${msg}`);
        logConsoleError(msg);
        return;
    }

    let re = null;
    try {
        re = buildRegex(document.getElementById('regex').value, document.getElementById('regexIgnoreCase').checked);
    } catch (e) {
        regexErr.textContent = e.message;
        regexErr.classList.remove('hidden');
        log(`ERROR: ${e.message}`);
        return;
    }

    const expression = (document.getElementById('expression').value || '').trim() || 'public_id=*';
    let maxResults = parseInt(document.getElementById('maxResults').value, 10);
    if (!Number.isFinite(maxResults) || maxResults < 1) {
        maxResults = 500;
    }
    if (maxResults > 500) {
        maxResults = 500;
    }

    try {
        log(`Search profile=${profile} expression=${JSON.stringify(expression)} max=${maxResults}`);
        const data = await api('/api/cloudinary/console/search', {
            method: 'POST',
            body: JSON.stringify({
                cloudinaryProfileKey: profile,
                expression,
                max_results: maxResults
            })
        });
        const list = data.resources || [];
        const total = data.total_count != null ? data.total_count : '—';
        let matchLine = '';
        if (re) {
            const yes = list.filter((r) => testPublicId(re, r.public_id)).length;
            matchLine = ` Regex: ${yes} of ${list.length} in this page match.`;
        }
        summary.textContent = `Cloud ${data.cloudName} · total_count (reported): ${total} · returned: ${list.length}.${matchLine}`;
        if (data.next_cursor) {
            summary.textContent += ' (next_cursor present — pagination not implemented in this console.)';
        }
        renderTable(list, re);
        log(`OK: ${list.length} resource(s)`);
    } catch (e) {
        log(`ERROR: ${e.message}`);
        logConsoleError('Search failed', e);
        summary.textContent = '';
    }
});

loadProfiles().catch((e) => {
    log(`Init error: ${e.message}`);
    logConsoleError('Failed to load profiles', e);
});
