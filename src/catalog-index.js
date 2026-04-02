/**
 * Index SFCC catalog XML files for search + export.
 */
import fs from 'node:fs';
import path from 'node:path';
import { XMLParser, XMLBuilder } from 'fast-xml-parser';
import sax from 'sax';

/** Above ~150–200 MB UTF-8, readFileSync + parse often hits V8 max string length (~512M code units). */
const LARGE_XML_BYTES = 160 * 1024 * 1024;

const parserOpts = {
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    // Must be false: removeNSPrefix mangles `xml:lang` into invalid `lang`, which
    // fails SFCC catalog XSD validation on import (cvc-complex-type.3.2.2).
    removeNSPrefix: false,
    // Master catalogs are huge and contain many `&lt;` / `&amp;` expansions in
    // descriptions; default maxTotalExpansions (1000) causes parse to throw and
    // indexing silently yields an empty product list.
    processEntities: { maxTotalExpansions: 10_000_000 }
};

const parser = new XMLParser(parserOpts);
const builder = new XMLBuilder({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    format: true,
    suppressEmptyNode: true
});

/**
 * fast-xml-parser with removeNSPrefix:true historically produced `@_lang`; normalize
 * before XMLBuilder so impex validates (schema allows xml:lang, not lang).
 */
function fixXmlLangAttributesDeep(val) {
    if (val == null || typeof val !== 'object') {
        return;
    }
    if (Array.isArray(val)) {
        for (const x of val) {
            fixXmlLangAttributesDeep(x);
        }
        return;
    }
    if (Object.prototype.hasOwnProperty.call(val, '@_lang')) {
        if (!Object.prototype.hasOwnProperty.call(val, '@_xml:lang')) {
            val['@_xml:lang'] = val['@_lang'];
        }
        delete val['@_lang'];
    }
    for (const k of Object.keys(val)) {
        fixXmlLangAttributesDeep(val[k]);
    }
}

function walkXmlFiles(dir, base = dir) {
    const out = [];
    if (!fs.existsSync(dir)) {
        return out;
    }
    for (const name of fs.readdirSync(dir)) {
        const full = path.join(dir, name);
        const st = fs.statSync(full);
        if (st.isDirectory()) {
            out.push(...walkXmlFiles(full, base));
        } else if (name.toLowerCase().endsWith('.xml')) {
            out.push({ full, rel: path.relative(base, full) });
        }
    }
    return out;
}

function displayNameFromProduct(p) {
    const dn = p['display-name'];
    if (!dn) {
        return '';
    }
    if (typeof dn === 'string') {
        return dn;
    }
    if (dn['#text']) {
        return String(dn['#text']);
    }
    if (Array.isArray(dn)) {
        const first = dn[0];
        if (typeof first === 'string') {
            return first;
        }
        return String(first?.['#text'] || '');
    }
    return String(dn);
}

function isV8MaxStringError(err) {
    const m = String(err && err.message);
    return m.includes('Cannot create a string longer') || m.includes('Invalid string length');
}

function isProductTagName(name) {
    if (!name) {
        return false;
    }
    return name === 'product' || name.endsWith(':product');
}

function localTagName(name) {
    if (!name || !name.includes(':')) {
        return name;
    }
    return name.slice(name.lastIndexOf(':') + 1);
}

function productIdFromAttributes(attrs) {
    if (!attrs || typeof attrs !== 'object') {
        return null;
    }
    if (attrs['product-id'] != null) {
        return String(attrs['product-id']);
    }
    for (const k of Object.keys(attrs)) {
        if (k === 'product-id' || k.endsWith(':product-id')) {
            return String(attrs[k]);
        }
    }
    return null;
}

/**
 * Stream-parse very large catalog XML (no single-string load) — same product id + display-name as visitForProducts.
 */
function indexXmlFileStreaming(fullPath, relFile, acc) {
    return new Promise((resolve, reject) => {
        const prevMax = sax.MAX_BUFFER_LENGTH;
        sax.MAX_BUFFER_LENGTH = Infinity;

        const stream = fs.createReadStream(fullPath);
        const parser = sax.createStream(true, {
            trim: true,
            normalize: false,
            lowercase: false
        });

        /** @type {{ id: string, inDn: boolean, name: string }[]} */
        const stack = [];

        const onOpenTag = (node) => {
            const name = node.name;
            if (isProductTagName(name)) {
                const id = productIdFromAttributes(node.attributes);
                stack.push({ id: id || '', inDn: false, name: '' });
                return;
            }
            const top = stack[stack.length - 1];
            if (!top || !top.id) {
                return;
            }
            if (localTagName(name) === 'display-name') {
                top.inDn = true;
            }
        };

        const onText = (text) => {
            const top = stack[stack.length - 1];
            if (top && top.inDn) {
                top.name += text;
            }
        };

        const onCloseTag = (name) => {
            const local = localTagName(name);
            if (local === 'display-name') {
                const top = stack[stack.length - 1];
                if (top) {
                    top.inDn = false;
                }
                return;
            }
            if (isProductTagName(name)) {
                const p = stack.pop();
                if (p && p.id) {
                    acc.push({ id: p.id, name: (p.name || '').trim(), file: relFile });
                }
            }
        };

        parser.on('opentag', onOpenTag);
        parser.on('text', onText);
        parser.on('cdata', onText);
        parser.on('closetag', onCloseTag);
        parser.on('error', (e) => {
            sax.MAX_BUFFER_LENGTH = prevMax;
            reject(e);
        });
        parser.on('end', () => {
            sax.MAX_BUFFER_LENGTH = prevMax;
            resolve();
        });
        stream.on('error', (e) => {
            sax.MAX_BUFFER_LENGTH = prevMax;
            reject(e);
        });
        stream.pipe(parser);
    });
}

function visitForProducts(node, relFile, acc) {
    if (!node || typeof node !== 'object') {
        return;
    }
    if (node.product) {
        const prods = Array.isArray(node.product) ? node.product : [node.product];
        for (const pr of prods) {
            const id = pr['@_product-id'];
            if (id) {
                acc.push({ id: String(id), name: displayNameFromProduct(pr), file: relFile });
            }
        }
    }
    for (const v of Object.values(node)) {
        if (Array.isArray(v)) {
            for (const x of v) {
                visitForProducts(x, relFile, acc);
            }
        } else if (v && typeof v === 'object') {
            visitForProducts(v, relFile, acc);
        }
    }
}

/**
 * @returns {Promise<number>} product count indexed
 */
export async function buildIndex(localRoot, indexPath) {
    const flat = [];
    const files = walkXmlFiles(localRoot);
    if (!files.length) {
        // eslint-disable-next-line no-console
        console.warn(`[catalog index] No .xml files under ${localRoot} — run Download for this profile first`);
    }
    for (const { full, rel } of files) {
        try {
            const st = fs.statSync(full);
            if (st.size >= LARGE_XML_BYTES) {
                // eslint-disable-next-line no-console
                console.warn(
                    `[catalog index] Large file (${Math.round(st.size / (1024 * 1024))} MiB) — streaming SAX: ${rel}`
                );
                await indexXmlFileStreaming(full, rel, flat);
            } else {
                const txt = fs.readFileSync(full, 'utf8');
                const parsed = parser.parse(txt);
                visitForProducts(parsed, rel, flat);
            }
        } catch (e) {
            if (isV8MaxStringError(e)) {
                try {
                    // eslint-disable-next-line no-console
                    console.warn(`[catalog index] Retrying with stream parser (string limit): ${rel}`);
                    await indexXmlFileStreaming(full, rel, flat);
                } catch (e2) {
                    // eslint-disable-next-line no-console
                    console.warn(`[catalog index] Failed to parse ${rel}: ${e2?.message || e2}`);
                }
            } else {
                // eslint-disable-next-line no-console
                console.warn(`[catalog index] Failed to parse ${rel}: ${e?.message || e}`);
            }
        }
    }
    const byId = new Map();
    for (const p of flat) {
        byId.set(p.id, p);
    }
    const products = [...byId.values()];
    fs.mkdirSync(path.dirname(indexPath), { recursive: true });
    fs.writeFileSync(indexPath, JSON.stringify({ products }), 'utf8');
    return products.length;
}

export function loadIndex(indexPath) {
    if (!fs.existsSync(indexPath)) {
        return { products: [] };
    }
    return JSON.parse(fs.readFileSync(indexPath, 'utf8'));
}

function collectProductNodes(node, want, collected) {
    if (!node || typeof node !== 'object') {
        return;
    }
    if (node.product) {
        const prods = Array.isArray(node.product) ? node.product : [node.product];
        for (const pr of prods) {
            const id = pr['@_product-id'];
            if (!id) {
                continue;
            }
            const sid = String(id);

            // If a master product is selected, include its variants too.
            // If a variant is selected, include the master product that declares it.
            const variantIds = [];
            const vars = pr.variations;
            const variantsNode = vars && vars.variants ? vars.variants : null;
            const v = variantsNode && variantsNode.variant ? variantsNode.variant : null;
            if (v) {
                const arr = Array.isArray(v) ? v : [v];
                for (const x of arr) {
                    const vid = x && typeof x === 'object' ? x['@_product-id'] : null;
                    if (vid) {
                        variantIds.push(String(vid));
                    }
                }
            }

            const masterSelected = want.has(sid);
            const isMasterOfWantedVariant = !masterSelected && variantIds.some((vid) => want.has(vid));
            if (masterSelected || isMasterOfWantedVariant) {
                want.add(sid);
                for (const vid of variantIds) {
                    want.add(vid);
                }
            }

            if (want.has(sid)) {
                collected.set(sid, pr);
            }
        }
    }
    for (const v of Object.values(node)) {
        if (Array.isArray(v)) {
            for (const x of v) {
                collectProductNodes(x, want, collected);
            }
        } else if (v && typeof v === 'object') {
            collectProductNodes(v, want, collected);
        }
    }
}

/**
 * Build impex-style catalog XML(s) for selected products.
 *
 * SFCC typically uses different catalog-ids for:
 * - master catalog: product definitions
 * - site catalog: categories + category assignments (menu)
 */
export function buildExportCatalogXml(catalogRoot, productIds, targetCatalogId) {
    // Backward-compatible single-file export: put everything in one catalog.
    const xmls = buildExportCatalogXmlPair(catalogRoot, productIds, targetCatalogId, targetCatalogId);
    if (!xmls) {
        return null;
    }
    const combined = {
        catalog: {
            '@_xmlns': 'http://www.demandware.com/xml/impex/catalog/2006-10-31',
            '@_catalog-id': targetCatalogId,
            category: xmls.site.categories,
            'category-assignment': xmls.site.assignments,
            product: xmls.master.products
        }
    };
    return `<?xml version="1.0" encoding="UTF-8"?>\n${builder.build(combined)}`;
}

export function buildExportCatalogXmlPair(catalogRoot, productIds, masterCatalogId, siteCatalogId) {
    const want = new Set(productIds.map(String));
    const collected = new Map();
    const masterRoot = path.join(catalogRoot, 'masterCatalog');
    // Prefer extracting product nodes from the master catalog tree.
    // If it's missing, fall back to walking the whole catalogRoot (legacy layouts).
    const rootsToTry = fs.existsSync(masterRoot) ? [masterRoot] : [catalogRoot];
    for (const r of rootsToTry) {
        for (const { full } of walkXmlFiles(r)) {
        try {
            const txt = fs.readFileSync(full, 'utf8');
            const parsed = parser.parse(txt);
            collectProductNodes(parsed, want, collected);
        } catch {
            /* skip */
        }
    }
        if (collected.size) {
            break;
        }
    }
    if (!collected.size) {
        return null;
    }

    const baseIds = productIds.map(String);
    const extraIds = [...want].filter((id) => !baseIds.includes(id));
    const finalIds = [...baseIds, ...extraIds].filter((id) => collected.has(String(id)));

    // IDs that appear as variation variants under another product — site catalog should
    // only assign the variation master (and simple products) to Staging Products, not SKUs.
    const variantChildIds = new Set();
    for (const pr of collected.values()) {
        const vars = pr.variations;
        const variantsNode = vars && vars.variants ? vars.variants : null;
        const v = variantsNode && variantsNode.variant ? variantsNode.variant : null;
        if (v) {
            const arr = Array.isArray(v) ? v : [v];
            for (const x of arr) {
                const vid = x && typeof x === 'object' ? x['@_product-id'] : null;
                if (vid) {
                    variantChildIds.add(String(vid));
                }
            }
        }
    }
    const stagingAssignmentIds = finalIds.filter((id) => !variantChildIds.has(String(id)));

    // Place extracted products into a menu-visible category for easy discovery post-import.
    // This is intentionally a very small category tree: root + one child category.
    const stagingCategoryId = 'staging-products';
    const categories = [
        {
            '@_category-id': 'root',
            'display-name': { '@_xml:lang': 'x-default', '#text': 'Root' },
            'online-flag': true
        },
        {
            '@_category-id': stagingCategoryId,
            'display-name': { '@_xml:lang': 'x-default', '#text': 'Staging Products' },
            'online-flag': true,
            parent: 'root',
            'custom-attributes': {
                'custom-attribute': { '@_attribute-id': 'showInMenu', '#text': 'true' }
            }
        }
    ];
    const categoryAssignments = stagingAssignmentIds.map((id) => ({
        '@_category-id': stagingCategoryId,
        '@_product-id': String(id)
    }));

    const products = finalIds.map((id) => collected.get(String(id))).filter(Boolean);
    for (const pr of products) {
        fixXmlLangAttributesDeep(pr);
    }
    for (const cat of categories) {
        fixXmlLangAttributesDeep(cat);
    }
    return {
        master: {
            catalogId: masterCatalogId,
            products
        },
        site: {
            catalogId: siteCatalogId,
            categories,
            assignments: categoryAssignments
        }
    };
}

export function buildExportCatalogXmlPairStrings(catalogRoot, productIds, masterCatalogId, siteCatalogId) {
    const pair = buildExportCatalogXmlPair(catalogRoot, productIds, masterCatalogId, siteCatalogId);
    if (!pair) {
        return null;
    }
    const masterDoc = {
        catalog: {
            '@_xmlns': 'http://www.demandware.com/xml/impex/catalog/2006-10-31',
            '@_catalog-id': masterCatalogId,
            product: pair.master.products
        }
    };
    const siteDoc = {
        catalog: {
            '@_xmlns': 'http://www.demandware.com/xml/impex/catalog/2006-10-31',
            '@_catalog-id': siteCatalogId,
            category: pair.site.categories,
            'category-assignment': pair.site.assignments
        }
    };
    return {
        masterXml: `<?xml version="1.0" encoding="UTF-8"?>\n${builder.build(masterDoc)}`,
        siteXml: `<?xml version="1.0" encoding="UTF-8"?>\n${builder.build(siteDoc)}`
    };
}
