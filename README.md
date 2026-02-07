# TreeChat (Local-First Branching Chat)

TreeChat is a Chrome-first, local-first chat tool where conversations form a branching tree (not a linear transcript).

Docs:
- Product + architecture: `docs/DESIGN.md`
- Development: `docs/DEVELOPMENT.md`
- Deployment: `docs/DEPLOYMENT.md`

## Run (local dev)

This is a static web app built with TypeScript and shipped as plain files under `web/dist/`.

1) Start a local server:

```bash
npm install
npm run dev
```

Optional: override port

```bash
PORT=5181 npm run dev
```

2) Open in Chrome:
- `http://localhost:5179`

3) In the app, click **打开工作区文件夹** and pick an empty folder (or an existing workspace).
4) Click **新建对话**, then click a node in the graph and send a message.
   - Flow: click a node -> click **分支** to create a draft node -> type -> **发送**.
     - After a successful answer, TreeChat auto-creates the next draft under that answer node (no extra click required).
   - Tip: double-click a node to set it as the mainline head.

## Build for deployment

```bash
npm run build
```

Deploy the contents of `web/dist/` to your static host (HTTPS recommended/required for folder access).

## Notes

- Requires a secure context for File System Access API: `http://localhost` is OK.
- `file://...` will not work (folder write access requires HTTPS/localhost).
- BYOK: paste your API key in 设置 inside the app (Gemini / DeepSeek). The key is stored in browser storage and is **not** written to the workspace folder.
