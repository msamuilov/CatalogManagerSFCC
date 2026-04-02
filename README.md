# Catalog WebDAV tool — User manual

A local web app for **Salesforce Commerce Cloud (SFCC)** catalog work: mirror catalogs over **WebDAV**, build a **searchable index**, **export** subset XML for import, pull **Cloudinary** assets by product ID, and **upload** exports back to a sandbox.

---

## 1. What you need

- **Node.js 22+**
- Network access to your SFCC **WebDAV** endpoints and (optionally) **Cloudinary** APIs
- A **config** file and **environment variables** (see below)

---

## 2. Installation

From the project root:

```bash
npm install
npm run ensure-data-dirs
```

Copy the example config and env templates:

```bash
cp config.example.json config.local.json
cp .env.passwords.example .env.passwords
```

Edit `config.local.json` for your realms and (if used) brands. Edit `.env` for non-secret values (URLs, usernames, public cloud names) and `.env.passwords` for passwords and API secrets. The server loads `.env` first, then `.env.passwords` (overrides).

---

## 3. Configuration overview

### 3.1 `config.local.json`

| Area | Purpose |
|------|---------|
| **`profiles`** | Named WebDAV realms (staging/sandbox): base URL env var, username/password env vars, `remoteDir`, archive paths, optional `businessManagerImportUrl`, optional **`sfccCi`** (OCAPI upload + job import). |
| **`downloadProfileKey`** | Default realm for **Download catalog** when not overridden in the UI. |
| **`localCatalogDir`** | Where mirrored XML lives (default `data/catalog`). |
| **`brands`** | If this object is **non-empty**, the UI runs in **brand mode**: each brand has `webdavProfileKey`, optional path overrides, `cloudinaryProfileKey`, catalog defaults, etc. |
| **`defaultBrandKey`** | Initial brand in the UI. |
| **`cloudinaryProfiles`** | Named Cloudinary accounts: `cloudNameEnv`, `apiKeyEnv`, `apiSecretEnv` pointing at variables in `.env` / `.env.passwords`. |
| **`defaultCloudinaryProfileKey`** | Default **source** cloud in legacy mode. |

**Legacy mode:** omit `brands` or set `"brands": {}`. Then one **local catalog profile** maps to `data/catalog/<profileKey>/` and `data/index/<profileKey>.json`.

**Brand mode:** local paths are `data/catalog/<instance>/<brandFolder>/` and `data/index/<instance>-<brand>.json`, where `<instance>` is the **Download from instance** profile and `<brandFolder>` comes from the brand (usually the brand key).

See `config.example.json` for a full annotated example (`$comment` in that file summarizes brand vs legacy layout).

### 3.2 `.env` (non-secrets)

Typical contents: `WEBDAV_*_URL`, `WEBDAV_*_USER`, sandbox URL/user, and **Cloudinary cloud names** (`CLD_*_CLOUD_NAME`). URLs are often hostnames or full `https://…` values as required by your environment.

### 3.3 `.env.passwords` (secrets, gitignored)

WebDAV passwords, Cloudinary API key/secret pairs, and optional **SFCC-CI** values (`SFCC_OCAPI_CLIENT_ID`, `SFCC_OCAPI_CLIENT_SECRET`, `SFCC_SANDBOX_HOST`) when you use OCAPI-based upload.

Match the variable names referenced in `config.local.json` for each profile and Cloudinary profile.

---

## 4. Starting the application

```bash
npm start
```

Open the URL printed in the terminal (default **`http://localhost:3790`**). Override the port with `PORT` in the environment.

**Cloudinary console (new tab):** open **`/cloudinary-console.html`** on the same origin (or use the link in the catalog app header). It loads **`cloudinaryProfiles`** from config and credentials from `.env` / `.env.passwords`, runs the Admin **Search** API with a default expression of `public_id=*`, and can highlight rows whose **`public_id`** matches a JavaScript regex you provide.

---

## 5. Using the web UI

The page has sections: **Profiles**, **Search products**, **Selection actions**, **Upload to sandbox**, and **Exports**. A **log** at the bottom shows timestamps and outcomes.

### 5.1 Brand mode vs legacy mode

- **Brand mode** (`brands` configured): choose **Brand** and **Download from instance**. Search, index, export, download, Cloudinary, and full zip use that combination. The Cloudinary **source** account comes from the brand’s `cloudinaryProfileKey` (the “Cloudinary cloud” dropdown is hidden).
- **Legacy mode**: choose **Local catalog** profile for index/search/export; choose **Cloudinary cloud** for zip/mirror source when applicable.

Selections in lists are remembered in the browser (**localStorage**) where noted.

### 5.2 Download catalog (WebDAV)

1. Set **Brand** + **Download from instance** (brand mode) or use the default profile (legacy).
2. Click **Download catalog (WebDAV)**.

Files are written under the local catalog path for that scope. Run this when the remote catalog changed or you have no local copy.

### 5.3 Rebuild index only

**Rebuild index only** rescans local XML and refreshes the JSON index used for search. Use after a download or if you changed files on disk manually.

### 5.4 Search and select products

1. Enter part of a product ID or name.
2. Click **Search**.
3. Use checkboxes to select products. **Selection actions** apply only to selected rows.

### 5.5 Export selected → catalog XML

1. Set **Target catalog-id** for master and site (values depend on your SFCC catalog setup; defaults are hints only).
2. Click **Export selected → catalog XML**.

Outputs appear under **`exports/`** and in the **Exports** list with download links.

### 5.6 Cloudinary: download images (ZIP)

For each selected product ID, the tool queries the **source** Cloudinary with Search API logic equivalent to `filename:<productId>*`, then builds a **ZIP** of those assets.

- **Legacy:** pick the source in **Cloudinary cloud**.
- **Brand:** source is fixed by the brand’s `cloudinaryProfileKey`.

Click **Download Cloudinary images (zip) for selected IDs**. Each ZIP is saved under **`exports/cloudinary/`** (not the main **Exports** list, which is for XML and other files in `exports/` root).

### 5.7 Cloudinary zips → testdeckers

When **`cloudinaryProfiles.testdeckers`** is configured, the **Cloudinary zips → testdeckers** section is shown. **Refresh Cloudinary zip list** reads `exports/cloudinary/`. The multi-select and upload button appear only when at least one `.zip` is present there.

1. Multi-select one or more zips (same shortcuts as elsewhere: Ctrl/Cmd/Shift).
2. Set **Testdeckers folder** if you want something other than the default (e.g. `deckers-test-import`).
3. Click **Upload selected zips to testdeckers…**. The server unpacks each zip locally and uploads every file inside (skips `__MACOSX`, dotfiles, and empty entries) into the testdeckers Cloudinary.

Use **Refresh Cloudinary zip list** after downloading new zips if the section was hidden before.

The HTTP API can still mirror **without** local zips by sending **`productIds`** (and brand/catalog scope as today): the server then re-fetches from the source Cloudinary. The UI uses the **zip file** path only.

Requirements:

- `testdeckers` in `cloudinaryProfiles` with env vars set (`CLD_TESTDECKERS_*` in the example config).
- For zip-based upload, no extra source credentials are needed at upload time (images are read from the archives). Downloading those zips still requires a valid source Cloudinary (brand `cloudinaryProfileKey` or legacy cloud dropdown).

### 5.8 Zip entire local catalog folder

**Zip entire local catalog folder** creates an archive of the whole local tree for the current scope. Useful for backups or handoff.

### 5.9 Upload to sandbox (WebDAV)

1. Choose **Instance** (and **Brand** in brand mode if shown).
2. In **Files from exports**, select one or more files (multi-select with Ctrl/Cmd/Shift).
3. Set **Remote path**:
   - **One file:** full path including filename, e.g. `src/import/my-export.xml`.
   - **Several files** or a path ending with **`/`:** directory only; each file keeps its basename.

Optional **sfcc-ci** checkboxes (visible when the profile has `sfccCi` configured):

- **Upload via sfcc-ci:** OCAPI Bearer WebDAV upload (same idea as `sfcc-ci data:upload`).
- **After upload, run OCAPI job:** runs the job ID from config; must be allowed for your API client.

Click **Upload**. The log shows paths and any import job execution IDs.

### 5.10 Import in Business Manager

After XML is on the sandbox Impex path, import in **Administration → Site Development → Import & Export → Import**. If the profile defines **`businessManagerImportUrl`**, use the link under the upload section. Import **master** catalog XML before **site** when you exported both.

---

## 6. Where data lives

| Path | Contents |
|------|----------|
| `data/catalog/…` | Mirrored catalog XML (layout depends on brand vs legacy; see **Brand mode vs legacy mode** above). |
| `data/index/*.json` | Search index files. |
| `exports/` | Catalog XML, full-catalog zips, and other exports (files only; subdirectories are not listed for WebDAV upload). |
| `exports/cloudinary/` | Cloudinary image zips from **Download Cloudinary images**. |

---

## 7. HTTP API (reference)

The UI calls these JSON endpoints (same host as the app):

| Method | Path | Role |
|--------|------|------|
| GET | `/api/health` | Liveness. |
| GET | `/api/profiles` | Profiles, brands, Cloudinary keys, UI defaults. |
| POST | `/api/sync/download` | WebDAV download for a scope. |
| POST | `/api/index/rebuild` | Rebuild index. |
| GET | `/api/search` | Query products (`profileKey` or `brandKey` + `webdavProfileKey`). |
| POST | `/api/export/catalog-xml` | Export XML for selected IDs. |
| GET | `/api/exports` | List **files** in `exports/` root (not `exports/cloudinary/`). |
| GET | `/api/exports/download?name=…` | Download one file from `exports/` root. |
| GET | `/api/cloudinary/exports` | List `.zip` files in `exports/cloudinary/`. |
| GET | `/api/cloudinary/exports/download?name=…` | Download one zip from `exports/cloudinary/`. |
| POST | `/api/upload/webdav` | Upload selected exports. |
| POST | `/api/cloudinary/console/search` | Search API proxy for the **Cloudinary console** page (`cloudinaryProfileKey`, `expression`, optional `max_results`). |
| POST | `/api/cloudinary/zip` | Build Cloudinary asset ZIP → `exports/cloudinary/`. |
| POST | `/api/cloudinary/mirror-upload` | **`zipFileNames`** → unpack and upload to testdeckers; or **`productIds`** (+ scope) → fetch from source then upload to testdeckers. |
| POST | `/api/export/full-zip` | Zip full local catalog folder. |

Request bodies match what the UI sends (`brandKey` / `webdavProfileKey` vs `profileKey`, `productIds`, etc.).

---

## 8. Troubleshooting

| Symptom | Things to check |
|---------|------------------|
| **401 / connection errors on WebDAV** | URLs in `.env`, user/password env names in config, VPN. |
| **Search returns nothing** | Rebuild index; confirm download populated the expected `data/catalog/…` path; correct brand/instance or profile. |
| **Cloudinary zip empty or 404** | Source API credentials; assets exist with filenames matching `productId` prefix; brand `cloudinaryProfileKey` in brand mode. |
| **Testdeckers section missing** | Add `testdeckers` to `cloudinaryProfiles` and reload the app. |
| **Zip → testdeckers fails** | Zips must live under `exports/cloudinary/`; check `CLD_TESTDECKERS_*`; archives must contain real files (not only `__MACOSX`). |
| **Old Cloudinary zips in `exports/` root** | Move `cloudinary-*.zip` files into `exports/cloudinary/` so they appear in the testdeckers picker. |
| **sfcc-ci upload unavailable** | `sfccCi` block on profile; OCAPI client permissions for WebDAV and jobs. |

Server-side messages may include `[cloudinary]` or other prefixes in the terminal for debugging.

---

## 9. Project scripts

| Command | Purpose |
|---------|---------|
| `npm start` | Run the web server (`src/server.js`). |
| `npm run ensure-data-dirs` | Create expected `data/` layout. |

---

*This manual matches the tool as shipped; behavior of SFCC and Cloudinary APIs is subject to your org’s configuration and quotas.*
