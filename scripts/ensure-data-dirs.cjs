#!/usr/bin/env node
/**
 * Creates data/index and data/catalog/<profileKey>/ for every profile in config.local.json (or config.example.json).
 */
const fs = require('fs');
const path = require('path');

const toolRoot = path.join(__dirname, '..');
const local = path.join(toolRoot, 'config.local.json');
const example = path.join(toolRoot, 'config.example.json');
const src = fs.existsSync(local) ? local : example;
if (!fs.existsSync(src)) {
    console.error('Missing config.local.json');
    process.exit(1);
}
const cfg = JSON.parse(fs.readFileSync(src, 'utf8'));
const rel = cfg.localCatalogDir || 'data/catalog';
const base = path.isAbsolute(rel) ? rel : path.join(toolRoot, rel);

fs.mkdirSync(path.join(toolRoot, 'data', 'index'), { recursive: true });
for (const k of Object.keys(cfg.profiles || {})) {
    fs.mkdirSync(path.join(base, k), { recursive: true });
    console.log('ok', path.relative(toolRoot, path.join(base, k)));
}
for (const [bk, b] of Object.entries(cfg.brands || {})) {
    const folder = (b.catalogFolder && String(b.catalogFolder).trim()) || bk;
    const inst = (b.webdavProfileKey && String(b.webdavProfileKey).trim()) || 'staging-emea';
    const p = path.join(base, inst, folder);
    fs.mkdirSync(p, { recursive: true });
    console.log('ok brand', path.relative(toolRoot, p));
}
console.log('ok', path.relative(toolRoot, path.join(toolRoot, 'data', 'index')));
const expCld = path.join(toolRoot, 'exports', 'cloudinary');
fs.mkdirSync(expCld, { recursive: true });
console.log('ok', path.relative(toolRoot, expCld));
