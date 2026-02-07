# TreeChat (Local-First, Branching) - Design Doc

Last updated: 2026-02-07

## 0. Executive Summary

TreeChat is a local-first chat tool where the conversation is a **multi-branch tree** instead of a linear transcript.

- Both user prompts and assistant replies are **nodes**.
- Any node can be expanded into multiple follow-up questions (branches).
- Users can **promote** one or more branch results into the "mainline" and continue from there.
- Before asking, users can choose which nodes are included as **context** (default: mainline; optional: manually add nodes from anywhere in the tree).
- Users can label nodes (e.g. "knowledge", "bridge", custom labels).
- Users can create **summary** / **synthesis** nodes that are reusable and reference their source nodes.
- Storage is **file-based** in a user-selected local folder (Chrome File System Access API).
- Model calls are **BYOK** (Bring Your Own Key) via pluggable LLM providers (Gemini / DeepSeek); API keys are stored in browser storage, not in the workspace folder.
- Attachments are stored as binary blobs in the workspace folder and referenced by nodes. Attachments **do not** participate in model context for v0.1, but the design reserves an "artifacts" pipeline for later ingestion.

This document is top-down (product -> UX -> architecture -> storage -> interfaces), while implementation proceeds bottom-up (pure domain functions -> storage -> UI -> LLM wiring).

## 1. Design Principles (Non-Negotiables)

1) Single Responsibility
- Separate concerns: domain logic, persistence, LLM IO, UI rendering.

2) Dependency Inversion
- Domain/app logic depends on **interfaces**, not concrete browser APIs.
- Infrastructure (File System Access, IndexedDB, fetch) is injected.

3) One Problem, One Solution
- Pick a single persistence format (JSON per node + indexes) and stick to it.
- Avoid multiple competing representations of the same truth.

4) Do Not Re-invent Wheels
- Use platform primitives first (File System Access API, IndexedDB, `fetch`, `crypto.randomUUID`, `node:test`).
- Prefer simple, testable code over "mini frameworks".

5) Local-first by Default
- Workspace is user-owned files. App is a viewer/editor of that folder.

## 2. Glossary

- Workspace: A local folder selected by the user. Contains all TreeChat data (except API keys).
- Thread: A chat tree contained in a workspace.
- Node: A message or derived content item in a thread. Nodes form a tree via `parentId`.
- Root node: A synthetic starting node for a thread (not necessarily shown in the transcript).
- Mainline: A *path* from root to a chosen head node (`mainHeadId`). Default context is the mainline path.
- Focus node: The node currently selected in the UI for inspection/actions.
- Context basket: The explicit node selection (and representation choices) used to build the prompt for a new question.
- Summary node: A derived node summarizing one node (or a selection) for reuse in context.
- Synthesis node: A derived node merging multiple branch conclusions into one reusable node.
- Draft node: A user node in "draft" state (editable). After sending, it becomes a "sent" user node. If it has no answers yet, it can be edited in-place; once it already has answers, editing creates a new draft version (so old answers remain unambiguous).
- Attachment: A file stored in `blobs/` and referenced by a node.
- Artifact: A future derived product from an attachment (e.g. extracted text/OCR). Stored in `artifacts/`.

## 3. Requirements

### 3.1 Must-have (v0.1)

Workspace & Storage
- Open or create a workspace by selecting a local folder (Chrome).
- Store data as multi-file split format.
- Recover from broken indexes by rebuilding from `nodes/`.

Threads & Nodes
- Create/list/open threads.
- Create user nodes and assistant nodes (via the selected LLM provider).
- Node is the editor: new prompts are created as **draft user nodes** (editable in-place), then sent to the model.
- Navigate a node tree; branch by continuing from older nodes.
- Set any node as `mainHeadId` to change mainline.
- Delete nodes (delete a node and its entire subtree).

Context Selection
- Default context = mainline path (excluding synthetic root).
- Allow manually adding/removing nodes to context for the next prompt.
- For each included node: choose representation = raw or summary.
- Summaries are nodes and are reusable (no repeated summarization).
- Persist the exact context snapshot on the user prompt node (reproducibility).

Labels
- Default labels: `knowledge`, `bridge`.
- User can add custom label definitions (at least boolean + enum).
- User can set label values per node.

Attachments
- Attach any file type to a node (drag/drop and file picker).
- Save attachment binaries under `blobs/` and reference them from nodes.
- Preview images; download/open other files.
- Attachments do not enter model context (for now), but schema reserves ingestion fields.

LLM
- Providers: Gemini (Google AI Studio) and DeepSeek (OpenAI-compatible).
- BYOK: user enters provider API key (stored in browser storage).
- Make REST calls to the provider with selected context nodes.
- Store assistant response as a node.

### 3.2 Nice-to-have (later)

- Streaming responses (`streamGenerateContent`)
- Full-text search across nodes
- Attachment ingestion pipeline (artifacts), including OCR/PDF text extraction
- Multi-workspace management UI
- Export/import and conflict resolution for sync

### 3.3 Non-goals (v0.1)

- Multi-user collaboration
- Server-side storage / accounts
- Guaranteed Safari/Firefox support for folder write (Chrome-first)
- Real-time external filesystem change detection

## 4. UX & Interaction Design

### 4.1 Primary layout

Graph-first layout (desktop-first; responsive adapts on mobile):

1) Top bar (minimal)
   - 打开工作区文件夹
   - 对话选择（下拉）+ 新建对话
   - 多选/合并（合并分支结论）
   - 重新连接模型（用于模型/网络不稳定时快速恢复）

2) Canvas (graph)
   - 对话树以“图”的方式呈现；从根节点（主节点）开始
   - 点击节点=选中/聚焦；默认放大“正在工作的整条线”（根 → 当前工作头），其他分支自动缩小，便于专注
   - 节点卡片上直接操作（尽量不离开画布）：
     - 勾选：是否纳入上下文（主线默认勾选；分支节点需手动钉住）
     - 输入：在草稿节点内直接输入问题并发送；发送成功后会自动生成下一条草稿（无需再点按钮）
     - 重试：在用户节点上可“重新访问模型”生成新的回答版本（v1/v2…）
     - 删除：删除一个节点及其所有子节点（用于清理无效分支/草稿）
   - 主线（mainline）路径高亮；双击节点或在侧栏点击按钮可“设为主线”
   - 上下文纳入情况在图上以视觉标记显示（默认=主线；可钉住分支节点）

3) Inspector (side panel, restrained)
   - 当前选中节点的内容预览/附件
   - 必要动作：设为主线、加入/移出上下文、生成摘要、标签
   - 模型设置（Provider + API Key + 模型）与模型状态（含“重新连接模型”按钮）

### 4.2 Core flows

Open workspace
1) 用户点击“打开工作区文件夹”
2) Selects a directory
3) App requests read/write permission and initializes required structure/files
4) App loads `manifest.json`, threads list, labels

Create and branch
1) 在图上点击一个节点（默认：主线头节点 / 根节点）
2) 点击“分支” -> 在该节点下创建一个**草稿用户节点**（可编辑）
3) 直接在草稿节点里输入问题（可添加附件）
4) 点击发送 -> 将草稿节点固化为“已发送用户节点”，并在其下创建助手回复节点
5) App 根据当前上下文选择（默认=主线；可额外钉住节点）调用当前模型服务商 -> 创建助手节点
6) 若“自动提升到主线”开启：主线头指向新助手节点；否则主线保持不变
7) 回答生成成功后：App 会在该回答节点下自动创建下一条草稿，并将焦点移动到草稿（可以立刻继续输入）。
8) 分叉：点击旧节点 -> 点“分支”创建分支草稿；确定有效结论后在图上将对应节点“设为主线”

Summarize
1) 用户选中节点并点击“生成摘要”
2) App 调用当前模型服务商，总结该节点内容（可复用、尽量短）
3) 创建一个 `summary` 节点，并记录 `derivedFrom.sourceNodeIds=[nodeId]`
4) 后续上下文可选择用“摘要”替代原文

Synthesize (merge conclusions)
1) 用户在图上多选多个节点（可来自不同分支）
2) 点击“合并”
3) App 调用当前模型服务商合并结论 -> 创建 `synthesis` 节点，并引用来源节点
4) 用户可选择将该 `synthesis` 设为主线继续追问

Attachments
1) 用户在节点输入区添加附件（拖拽 / 文件选择）
2) UI 以附件卡片/标签展示
3) 发送时：文件复制到 `blobs/`，并在节点 JSON 中写入引用
4) 节点详情可预览图片 / 打开下载其他文件

Edit prompt (sent user node)
1) 用户选中一个已发送的“用户节点”
2) 若该提问尚无回答：点击“编辑”，直接在节点内修改提问文本（自动保存到本地文件），再点“重新访问模型”
3) 若该提问已有回答：点击“改写”，App 会创建一个新的草稿版本（不会覆盖旧回答），编辑后点“发送”

Retry / model recovery (when model errors)
1) 若生成回答时报错（网络/限流/服务暂时不可用等），用户节点会先落盘，避免内容丢失
2) 选中该“用户节点”（且其下暂无助手回复）后，可点击“重新访问模型”重试生成回答
3) 另提供“重新连接模型”按钮，用于重新拉取模型列表/恢复连接状态

### 4.3 Visual direction (intentional + distinctive)

Theme: "Cartographer's notebook"
- Warm paper background with subtle grid and ink/marker accents.
- Serif body for reading; mono for metadata.
- Strong hierarchy: nodes feel like pinned notes on a map.
- Motion: small, meaningful transitions (panel reveal, node select, new node pulse).

## 5. Data Model & On-disk Format (Workspace)

### 5.1 Directory structure (v0.1)

```
<workspace>/
  manifest.json
  labels.json
  threads/
    <threadId>/
      thread.json
      nodes/
        <nodeId>.json
  blobs/
    <blobId>.<ext>
  blobs.index.json           (recommended)
  artifacts/                 (reserved)
    <artifactId>.json
```

### 5.2 IDs and filenames

- Use `crypto.randomUUID()` for IDs (`threadId`, `nodeId`, `attId`, `blobId`, `artifactId`).
- Node file: `threads/<threadId>/nodes/<nodeId>.json`
- Blob file: `blobs/<blobId>.<ext>` (extension derived from original name if present; otherwise `bin`).

### 5.3 `manifest.json`

Purpose: global index of threads for quick listing.

```json
{
  "schemaVersion": 1,
  "workspaceId": "uuid",
  "createdAt": "ISO",
  "threads": [
    { "id": "uuid", "title": "string", "path": "threads/<id>/thread.json", "updatedAt": "ISO" }
  ]
}
```

### 5.4 `labels.json`

Purpose: user-defined label dictionary (key, display name, type).

Supported label types in v0.1:
- boolean
- enum (string options)

```json
{
  "schemaVersion": 1,
  "labels": [
    { "key": "knowledge", "name": "Knowledge", "type": "boolean", "color": "#1b7f5a" },
    { "key": "bridge", "name": "Bridge", "type": "boolean", "color": "#8a8f98" }
  ]
}
```

### 5.5 `threads/<threadId>/thread.json`

Purpose:
- thread metadata
- mainline head pointer
- lightweight `nodeIndex` for tree rendering without loading all nodes
- lightweight `derivedIndex` for reusing summary/synthesis nodes without scanning all node files

```json
{
  "schemaVersion": 1,
  "threadId": "uuid",
  "title": "string",
  "rootNodeId": "uuid",
  "mainHeadId": "uuid",
  "updatedAt": "ISO",
  "nodeIndex": {
    "<nodeId>": {
      "parentId": "<nodeId|null>",
      "role": "user|assistant|system",
      "kind": "message|summary|synthesis",
      "createdAt": "ISO",
      "preview": "string"
    }
  },
  "derivedIndex": {
    "summaryBySource": { "<sourceNodeId>": "<summaryNodeId>" },
    "synthesisByKey": { "<sortedSourceIdsJoinedByComma>": "<synthesisNodeId>" }
  }
}
```

### 5.6 Node file: `threads/<threadId>/nodes/<nodeId>.json`

Core properties:
- `parentId` defines the tree
- `role` and `kind` define semantics
- `state` defines whether a user message is a draft (editable) or already sent (editable until it has answers; afterwards "rewrite" creates a new version)
- `labels` stores label values by key
- `attachments` references blobs
- `derivedFrom` links summary/synthesis nodes to sources
- `contextRefs` is stored on **user prompt nodes** to reproduce what was sent

```json
{
  "schemaVersion": 1,
  "id": "uuid",
  "threadId": "uuid",
  "parentId": "uuid|null",
  "role": "user|assistant|system",
  "kind": "message|summary|synthesis",
  "state": "draft|sent",
  "createdAt": "ISO",
  "updatedAt": "ISO",
  "content": { "mime": "text/markdown", "text": "..." },
  "attachments": [
    {
      "id": "att_uuid",
      "originalName": "file.pdf",
      "createdAt": "ISO",
      "blob": { "id": "blob_uuid", "relPath": "blobs/blob_uuid.pdf", "mime": "application/pdf", "size": 123 },
      "ingestion": { "status": "none", "artifactIds": [] }
    }
  ],
  "labels": { "knowledge": true, "bridge": false },
  "derivedFrom": null,
  "contextRefs": {
    "includedNodeIds": ["uuid"],
    "representation": { "uuid": { "mode": "raw" } },
    "assetPolicy": { "mode": "none" }
  }
}
```

### 5.7 `blobs.index.json` (recommended)

Purpose: quick access to blob metadata and a future garbage collector.

```json
{
  "schemaVersion": 1,
  "blobs": {
    "blob_uuid": { "relPath": "blobs/blob_uuid.pdf", "mime": "application/pdf", "size": 123, "createdAt": "ISO" }
  }
}
```

### 5.8 `artifacts/<artifactId>.json` (reserved)

Artifacts are optional derived outputs from attachments for future "attachment-in-context".

```json
{
  "schemaVersion": 1,
  "id": "art_uuid",
  "createdAt": "ISO",
  "source": { "type": "attachment", "attachmentId": "att_uuid", "blobId": "blob_uuid" },
  "kind": "extracted_text",
  "content": { "mime": "text/plain", "text": "..." }
}
```

## 6. Architecture & Modules

Layering:

- Domain (pure, testable)
  - tree/path computation
  - context selection rules
  - schema helpers/validation

- Application (state orchestration)
  - open workspace
  - create node/thread
  - build context and call LLM
  - update indexes and UI state

- Infrastructure (browser APIs)
  - File System Access persistence
  - IndexedDB settings (API key, last workspace handle)
  - LLM providers (Gemini + DeepSeek via `fetch`)

- UI
  - event delegation + render functions
  - panels and interactions

Dependency inversion:
- Domain uses interfaces like `ThreadStore`, `WorkspaceStore`, `AttachmentStore`.
- LLM calls are routed through a provider interface (`LLMProvider`) so adding a new provider is one module + one settings field (API key), not a refactor.
- Concrete implementations are injected at app bootstrap.

## 7. LLM Integration (Provider-based)

### 7.1 Key handling (BYOK, multi-provider)
- API keys are stored in browser storage (IndexedDB/localStorage), keyed by provider.
- Never write API keys into the workspace folder.

### 7.2 Request model

- Each provider is responsible for:
  - mapping TreeChat roles (`user|assistant|system`) into the provider's message format
  - `generateText` calls
  - model catalog listing for the Settings UI (when supported)

Gemini (Google AI Studio) provider (v0.1):
- Generate: REST `POST https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent`
  - Headers: `Content-Type: application/json`, `x-goog-api-key: <key>`
- Models list (for the Settings dropdown): `GET https://generativelanguage.googleapis.com/v1beta/models`
  - Filter to models that support `generateContent`

Conversation format:
- `contents[]` array with alternating roles `user` and `model` (Gemini uses `model` for assistant).
- For v0.1 we transform TreeChat nodes into a linear list:
  - Each included context node becomes a `Content` item.
  - TreeChat `assistant` -> Gemini `model`.
  - TreeChat `system` (rare) -> a prefixed user message or a leading instruction block (single strategy: prepend to the first user content).

DeepSeek provider (v0.1):
- Generate (OpenAI-compatible): `POST https://api.deepseek.com/chat/completions`
  - Header: `Authorization: Bearer <key>`
  - Body: `{ model, messages, stream: false, temperature? }`
- Models list: `GET https://api.deepseek.com/models`

Conversation format:
- `messages[]` with roles `system|user|assistant`.
- We send TreeChat `systemInstructionText` as a leading `system` message, then append the selected context nodes + latest prompt.

### 7.3 Determinism and reproducibility

Store `contextRefs` on each user prompt node, so we can:
- inspect "what did we send"
- re-run later with the same context selection

## 8. Error Handling & Resilience

Workspace permission
- On open, call `queryPermission/readwrite`; if needed, `requestPermission`.
- If denied, show a blocking banner with "Re-open workspace" button.

Corrupt or missing files
- If `thread.json` missing or corrupt: allow rebuild by scanning `nodes/`.
- If a node file is corrupt: mark it as unreadable in UI and skip; provide a diagnostics panel listing errors.

Atomicity
- Write JSON via `createWritable()` and close.
- Update `thread.json` and `manifest.json` after node writes (best effort); rebuild index can repair.

## 9. Platform & Runtime Constraints

Chrome-first storage
- Requires a secure context: `https://` or `http://localhost` (not `file://`).
- Relies on File System Access API (`showDirectoryPicker`).
- The selected directory handle is persisted in browser storage (IndexedDB) to allow re-opening without reselecting, subject to user permission and browser eviction.

Dev workflow
- See `docs/DEVELOPMENT.md` for local dev workflow and manual smoke testing.
- See `docs/DEPLOYMENT.md` for static hosting details and origin-scoped settings.

## 10. Testing Strategy

- Unit tests for domain functions (Node index -> tree -> mainline path).
- Unit tests for context snapshot serialization and representation rules.
- No integration tests for File System Access in CI (browser-only), but provide a manual QA checklist.

## 11. Completeness Check (Self-review)

This doc is considered "complete enough to build" when:

- [x] Requirements are enumerated (MVP vs later).
- [x] UX flows are described for every MVP capability.
- [x] On-disk schema is defined and versioned.
- [x] Module boundaries and responsibilities are explicit.
- [x] Extensibility points exist for attachment ingestion (artifacts).
- [x] Key security decisions are documented (BYOK, no keys on disk).
- [x] Open questions are closed (decisions recorded below).

Recorded decisions (v0.1):
- Responses are **non-streaming** to keep the state machine simple and robust.
- Markdown rendering is a **minimal, safe subset** (escape HTML; support paragraphs, links, code fences, and attachment links).

## 12. Manual QA Checklist (v0.1)

Workspace
- Open a new empty folder -> app creates `manifest.json`, `labels.json`, `threads/`, `blobs/`, `artifacts/`.
- Re-open app -> automatically reuses the previously selected folder (or prompts to re-open if permission was revoked).

Threads
- Create thread -> root node exists on disk; thread appears in `manifest.json`.
- Rename thread -> `manifest.json` and `thread.json` update.

Branching
- 从任意节点点击“分支”创建草稿节点 -> 输入 -> 发送 -> 生成一问一答（线性增长）；发送成功后会自动生成下一条草稿。
- 选中旧节点 -> 分支 -> 发送 -> 新分支出现在树上（不影响其他分支）。
- 草稿节点发送后成为“已发送用户节点”；若该提问尚无回答，可直接编辑后点击“重新访问模型”；若已有回答，点击“改写”会创建一个新的草稿版本（不会覆盖旧回答）。

Context
- Default context = mainline path.
- Add extra node from another branch -> it appears in context basket and is included in the next prompt.
- Toggle representation raw/summary -> summary node is created once and reused.
Settings / Models
- Refresh models -> app fetches the model catalog from the provider (Gemini / DeepSeek) and updates the dropdown.

Attachments
- Attach image -> stored in `blobs/`, shows preview in node detail.
- Attach PDF/zip -> stored in `blobs/`, shows download/open affordance.
- Reload app -> attachments still load from disk.

Resilience
- Delete `thread.json` nodeIndex (or corrupt it) -> rebuild index from `nodes/` succeeds.
- Deny permissions -> app shows re-open prompt without crashing.
