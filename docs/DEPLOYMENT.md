# Deployment

TreeChat deploys as a static web site. There is no required backend. All chat data lives in a user-selected
local folder (Chrome File System Access API).

Related docs:
- Development: `docs/DEVELOPMENT.md`
- Product + architecture: `docs/DESIGN.md`

## Build output

Build:

```bash
npm install
npm run build
```

Output directory:
- `web/dist/`

Contents:
- `index.html` + `styles.css`
- `src/` (compiled JS modules)

Deploy **everything** in `web/dist/` to your static host.

## Hosting requirements

- Must be served from a secure context for folder write access:
  - `https://<your-domain>` works
  - `http://localhost` works (development)
  - `file://...` does not
- Any static file server is fine (Nginx, Caddy, GitHub Pages, Cloudflare Pages, etc.).

Recommended:
- Serve `.js` with a JavaScript MIME type (commonly `text/javascript` or `application/javascript`).
- Serve `.css` as `text/css`.

## Origin-scoped settings

TreeChat stores settings in browser storage (IndexedDB) scoped to the site origin:
- Provider API key (BYOK) (Gemini / DeepSeek)
- Last opened workspace handle (directory handle), subject to browser permission and eviction

Implications:
- If you change domains/subdomains, users will re-enter the API key and re-authorize the workspace folder.
- If the browser revokes permission, the user will need to click **打开工作区文件夹** again.

## Security model (important)

- The provider API key is stored in browser storage and is **never written** to the workspace folder.
- The workspace folder is plain files (JSON + blobs). Anyone with access to that folder can read it.
  - Use OS-level encryption / backups according to your needs.

## Operational notes

- File System Access API requires a user gesture to pick a folder; you cannot silently write to disk.
- Large attachments are supported (copied into `blobs/`), but performance depends on the browser and disk.
