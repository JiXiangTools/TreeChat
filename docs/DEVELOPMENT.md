# Development

TreeChat is a static web app written in TypeScript. Development builds compile `web/src/` into `web/dist/src/`
and serve `web/dist/` locally.

Related docs:
- Product + architecture: `docs/DESIGN.md`
- Deployment: `docs/DEPLOYMENT.md`

## Prerequisites

- Node.js >= 18
- Chrome (File System Access API support)

## NPM scripts

- `npm install` - install dev dependencies (TypeScript)
- `npm run dev` - build + start local static server (`http://localhost:5179`)
- `npm run build` - build static output into `web/dist/` (for deployment)
- `npm test` - build + run unit tests (`node --test`)
- `npm run clean` - remove `web/dist/`

## Local development workflow

1) Install dependencies:

```bash
npm install
```

2) Build and start the local server:

```bash
npm run dev
```

To use a different port:

```bash
PORT=5181 npm run dev
```

3) Open in Chrome:
- `http://localhost:5179`

4) In the app:
- Click **打开工作区文件夹** and select an empty folder (or an existing workspace).
- Create a thread (**新建对话**). Threads can be switched via the top dropdown.
- Click a node in the graph, click **分支** to create a draft node, then type in that draft node and send (requires an API key in **设置**).
  - After a successful answer, TreeChat auto-creates the next draft under the answer node so you can keep typing without extra clicks.
- The whole "working line" (root -> current working head) is expanded by default; other branches are compact.
- Sent user prompts can be edited:
  - If the prompt has no answers yet: **编辑** (in-place) then **重新访问模型**
  - If it already has answers: **改写** creates a new editable draft version (old answers remain)
- Tip: double-click a node to set it as the mainline head (**设为主线**).
- You can delete any non-root node (deletes the entire subtree).

Notes:
- This repo intentionally avoids bundlers/frameworks. There is no hot reload in v0.1; re-run `npm run dev`
  after changes.
- Folder read/write requires a secure context: `http://localhost` is OK, but `file://` is not.
- The **发送** button is disabled when prerequisites are missing (workspace/thread/API key/model); the draft node shows the exact reason inline.

## Project structure (high level)

- `web/public/` - static files copied verbatim to `web/dist/`
- `web/src/` - TypeScript sources (compiled by `tsc` into `web/dist/src/`)
- `dev-server.mjs` - tiny static server for `web/dist/`
- `scripts/` - build helpers (clean, copy static)
- `docs/` - design + operational docs
- `test/` - unit tests (run against build output)

## Manual smoke test checklist (dev)

In Chrome (after `npm run dev`):

- Workspace
  - Open workspace folder, ensure it creates `manifest.json`, `labels.json`, `threads/`, `blobs/`, `artifacts/`.
  - Reload the page, ensure the workspace can be re-opened (or the app asks to re-authorize if permissions changed).
- Threads
  - Create thread, rename thread, reopen thread.
- Branching
  - Send on mainline, then double-click an older node to set it as mainline head and send again; confirm the graph shows a branch.
  - Promote a different branch result by double-clicking that node (or via the right-side inspector).
  - Edit a previously sent user prompt:
    - If it has no answers yet: **编辑** then **重新访问模型**
    - If it already has answers: **改写** -> edit draft -> **发送**
    - Confirm assistant answer versions appear (v1/v2…).
- Context
  - Default context = mainline; exclude a mainline node from context; pin an off-mainline node into context.
  - Toggle raw/summary for the selected node; generate a summary once and reuse it.
- Labels
  - Toggle default labels; add a new boolean/enum label definition; set it on a node.
- Settings / Models
  - Fill in API key in **设置** (it auto-saves). Click **刷新模型列表** and confirm the model list loads from the selected provider.
  - Click **重新连接模型** to verify the app can recover from transient model/network failures.
  - Simulate a model error (e.g. invalid model id) and confirm you can use **重新访问模型（重试回答）** on a user node that has no assistant reply yet.
- Attachments
  - Attach an image and confirm preview; attach a non-image and confirm Open works.
  - Confirm attachments do not affect model context (v0.1).
- Resilience
  - Click **重建索引** and confirm the graph still renders.
- Deletion
  - Delete a draft node; confirm it disappears and focus moves to its parent.
  - Delete one assistant answer version (when multiple exist); confirm version chips update.

## Troubleshooting

- "当前浏览器不支持选择本地文件夹"
  - Use desktop Chrome. File System Access API is not reliably available on all browsers.
- "未获得工作区读写权限"
  - Click **打开工作区文件夹** again and re-authorize.
- 模型调用错误
  - 确认当前服务商、模型名称与 API Key 都正确；必要时点 **重新连接模型** 重新拉取模型列表。
