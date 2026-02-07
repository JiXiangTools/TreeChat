import { idbDel, idbGet, idbSet } from "../infra/idb.js";
import { requestReadWritePermission } from "../infra/fs/fsAccess.js";
import { WorkspaceStoreFs } from "../infra/fs/workspaceStore.js";
import { ThreadStoreFs } from "../infra/fs/threadStore.js";
import { AttachmentStoreFs } from "../infra/fs/attachmentStore.js";
import { BlobsIndexStoreFs } from "../infra/fs/blobsIndexStore.js";
import { ArtifactStoreFs } from "../infra/fs/artifactStore.js";
import {
  makeInitialContextSelection,
  contextSelectionFromRefs,
  resolveContext,
  resetContextSelection,
  setExcluded,
  setRepresentation,
  pinNode,
  unpinNode,
} from "../domain/context.js";
import { pathToRoot, subtreeIds } from "../domain/tree.js";
import { nowIso } from "../domain/time.js";
import { newId } from "../domain/ids.js";
import {
  emptyModelCatalog,
  errorCatalog,
  getProvider,
  loadedCatalog,
  loadingCatalog,
  type LlmTextBlock,
  type ProviderId,
} from "../llm/providers.js";
import type { Store } from "./store.js";
import type { AppState } from "./state.js";
import type { Id, LabelDefinition, LabelValue, NodeAttachment, NodeFile, ThreadFile } from "../domain/types.js";

const KV = {
  workspaceHandle: "workspaceHandle",
  provider: "llmProvider",
  apiKeyPrefix: "apiKey:",
  modelPrefix: "model:",
  // Back-compat for older builds (single-provider gemini).
  legacyApiKey: "apiKey",
  legacyModel: "model",
  lastThreadId: "lastThreadId",
} as const;

function apiKeyKey(providerId: ProviderId): string {
  return `${KV.apiKeyPrefix}${providerId}`;
}

function modelKey(providerId: ProviderId): string {
  return `${KV.modelPrefix}${providerId}`;
}

function isProviderId(v: unknown): v is ProviderId {
  return v === "gemini" || v === "deepseek";
}

function sortUnique(ids: Id[]): Id[] {
  return [...new Set((ids || []).filter(Boolean))].sort();
}

function synthesisKey(sourceNodeIds: Id[]): string {
  return sortUnique(sourceNodeIds).join(",");
}

export function createController(store: Store<AppState>) {
  const ctx: {
    workspaceHandle: FileSystemDirectoryHandle | null;
    workspaceStore: WorkspaceStoreFs | null;
    threadStore: ThreadStoreFs | null;
    attachmentStore: AttachmentStoreFs | null;
    blobsIndexStore: BlobsIndexStoreFs | null;
    artifactStore: ArtifactStoreFs | null;
  } = {
    workspaceHandle: null,
    workspaceStore: null,
    threadStore: null,
    attachmentStore: null,
    blobsIndexStore: null,
    artifactStore: null,
  };

  function cleanupObjectUrls(nodeCache: Record<Id, NodeFile>): void {
    if (!ctx.attachmentStore) return;
    for (const node of Object.values(nodeCache || {})) {
      for (const att of node.attachments || []) {
        if (att.__objectUrl) ctx.attachmentStore.revokeObjectUrl(att.__objectUrl);
        delete att.__objectUrl;
      }
    }
  }

  async function loadSettings(): Promise<void> {
    const storedProvider = await idbGet<string>(KV.provider);
    const provider: ProviderId = isProviderId(storedProvider) ? storedProvider : "gemini";

    const storedKey = (await idbGet<string>(apiKeyKey(provider))) || "";
    const legacyKey = provider === "gemini" ? (await idbGet<string>(KV.legacyApiKey)) || "" : "";
    const apiKey = storedKey || legacyKey;

    const storedModel = (await idbGet<string>(modelKey(provider))) || "";
    const legacyModel = provider === "gemini" ? (await idbGet<string>(KV.legacyModel)) || "" : "";
    const fallbackModel = provider === "gemini" ? "gemini-2.5-flash-lite" : "deepseek-chat";
    const model = storedModel || legacyModel || fallbackModel;

    store.setState((s) => ({
      ...s,
      settings: {
        ...s.settings,
        provider,
        apiKeys: { ...s.settings.apiKeys, [provider]: apiKey },
        modelByProvider: { ...s.settings.modelByProvider, [provider]: model },
      },
      llm: {
        ...s.llm,
        modelCatalog: { ...s.llm.modelCatalog, [provider]: s.llm.modelCatalog?.[provider] || emptyModelCatalog() },
      },
    }));
  }

  async function tryAutoOpenWorkspace(): Promise<void> {
    const handle = await idbGet<FileSystemDirectoryHandle>(KV.workspaceHandle);
    if (!handle) return;
    ctx.workspaceHandle = handle;

    try {
      const perm = await handle.queryPermission?.({ mode: "readwrite" });
      if (perm !== "granted") {
        store.setState((s) => ({
          ...s,
          banner: {
            type: "info",
            message:
              "检测到上次的工作区，但当前未授予读写权限。请点击“打开工作区文件夹”重新授权。",
          },
        }));
        return;
      }
      await openWorkspaceHandle(handle, { persist: false });
    } catch {
      // Ignore auto-open failures; user can re-open manually.
    }
  }

  async function openWorkspaceHandle(
    handle: FileSystemDirectoryHandle,
    { persist }: { persist: boolean }
  ): Promise<void> {
    store.setState((s) => ({ ...s, workspace: { status: "opening" }, banner: null }));
    const perm = await requestReadWritePermission(handle);
    if (perm !== "granted") {
      store.setState((s) => ({
        ...s,
        workspace: { status: "denied" },
        banner: { type: "error", message: "未获得工作区读写权限，请重新选择文件夹。" },
      }));
      return;
    }

    const workspaceStore = new WorkspaceStoreFs(handle);
    try {
      await workspaceStore.initWorkspace();
    } catch (err) {
      store.setState((s) => ({
        ...s,
        workspace: { status: "denied" },
        banner: { type: "error", message: String((err as Error)?.message || err) },
      }));
      return;
    }

    let manifest: AppState["manifest"];
    let labels: AppState["labels"];
    try {
      manifest = await workspaceStore.loadManifest();
      labels = await workspaceStore.loadLabels();
    } catch (err) {
      store.setState((s) => ({
        ...s,
        workspace: { status: "denied" },
        banner: { type: "error", message: String((err as Error)?.message || err) },
      }));
      return;
    }

    const threadStore = new ThreadStoreFs(workspaceStore.threadsDir);
    const blobsIndexStore = new BlobsIndexStoreFs(handle);
    const attachmentStore = new AttachmentStoreFs(handle, workspaceStore.blobsDir, blobsIndexStore);
    const artifactStore = new ArtifactStoreFs(handle);
    await artifactStore.ensureStructure();

    ctx.workspaceHandle = handle;
    ctx.workspaceStore = workspaceStore;
    ctx.threadStore = threadStore;
    ctx.attachmentStore = attachmentStore;
    ctx.blobsIndexStore = blobsIndexStore;
    ctx.artifactStore = artifactStore;

    if (persist) await idbSet(KV.workspaceHandle, handle);

    store.setState((s) => ({
      ...s,
      workspace: { status: "open" },
      manifest,
      labels,
      banner: null,
    }));

    const lastThreadId = await idbGet<string>(KV.lastThreadId);
    const firstThreadId = manifest?.threads?.[0]?.id || null;
    const toOpen =
      lastThreadId && manifest?.threads?.some((t) => t.id === lastThreadId) ? lastThreadId : firstThreadId;
    if (toOpen) await openThread(toOpen);
  }

  async function openWorkspace(): Promise<void> {
    const showDirectoryPicker = (window as unknown as { showDirectoryPicker?: (options?: unknown) => Promise<FileSystemDirectoryHandle> })
      .showDirectoryPicker;
    if (!showDirectoryPicker) {
      store.setState((s) => ({
        ...s,
        banner: { type: "error", message: "当前浏览器不支持选择本地文件夹。请使用桌面版 Chrome。" },
      }));
      return;
    }
    const handle = await showDirectoryPicker({ mode: "readwrite" });
    await openWorkspaceHandle(handle, { persist: true });
  }

  async function refreshManifestAndLabels(): Promise<void> {
    if (!ctx.workspaceStore) return;
    const manifest = await ctx.workspaceStore.loadManifest();
    const labels = await ctx.workspaceStore.loadLabels();
    store.setState((s) => ({ ...s, manifest, labels }));
  }

  async function createThread(): Promise<void> {
    if (!ctx.threadStore || !ctx.workspaceStore) return;
    const title = window.prompt("对话标题？", "新对话") || "新对话";
    const threadJson = await ctx.threadStore.createThread({ title });

    const manifest = await ctx.workspaceStore.loadManifest();
    const nextManifest = {
      ...manifest,
      threads: [
        ...(manifest.threads || []),
        {
          id: threadJson.threadId,
          title: threadJson.title,
          path: `threads/${threadJson.threadId}/thread.json`,
          updatedAt: threadJson.updatedAt,
        },
      ],
    };
    await ctx.workspaceStore.saveManifest(nextManifest);

    store.setState((s) => ({ ...s, manifest: nextManifest }));
    await openThread(threadJson.threadId);
  }

  async function renameThread({ threadId, title }: { threadId: Id; title: string }): Promise<void> {
    if (!ctx.threadStore || !ctx.workspaceStore) return;
    const clean = String(title || "").trim() || "未命名对话";
    const t = await ctx.threadStore.loadThread(threadId);
    const nextThread: ThreadFile = { ...t, title: clean, updatedAt: nowIso() };
    await ctx.threadStore.saveThread(threadId, nextThread);

    const s = store.getState();
    const manifest = s.manifest;
    if (manifest) {
      const nextManifest = {
        ...manifest,
        threads: (manifest.threads || []).map((th) =>
          th.id === threadId ? { ...th, title: clean, updatedAt: nextThread.updatedAt } : th
        ),
      };
      await ctx.workspaceStore.saveManifest(nextManifest);
      store.setState((st) => ({
        ...st,
        manifest: nextManifest,
        thread: st.currentThreadId === threadId ? nextThread : st.thread,
      }));
    }
  }

  async function openThread(threadId: Id): Promise<void> {
    if (!ctx.threadStore) return;

    // Best-effort cleanup to avoid leaking object URLs when switching threads.
    const prev = store.getState();
    cleanupObjectUrls(prev.nodeCache);

    const threadJson = await ctx.threadStore.loadThread(threadId);
    await idbSet(KV.lastThreadId, threadId);

    const mainline = pathToRoot(threadJson.nodeIndex || {}, threadJson.mainHeadId);
    const contextSelection = makeInitialContextSelection();

    store.setState((s) => ({
      ...s,
      currentThreadId: threadId,
      thread: threadJson,
      focusNodeId: threadJson.mainHeadId,
      nodeCache: {},
      nodeErrors: {},
      contextSelection,
      multiSelect: { enabled: false, selectedNodeIds: [] },
      ui: { ...s.ui, editingNodeId: null },
    }));

    // Load the focused node so the inspector can show full content immediately.
    await ensureNodeLoaded(threadJson.mainHeadId);

    // Preload mainline nodes (best effort) for transcript readability.
    for (const id of mainline) {
      if (id === threadJson.rootNodeId) continue;
      // eslint-disable-next-line no-await-in-loop
      await ensureNodeLoaded(id);
    }
  }

  async function ensureNodeLoaded(nodeId: Id): Promise<NodeFile | null> {
    const s = store.getState();
    if (!s.thread || !s.currentThreadId || !ctx.threadStore) return null;
    if (s.nodeCache[nodeId]) return s.nodeCache[nodeId];

    try {
      const node = await ctx.threadStore.getNode(s.currentThreadId, nodeId);
      if (!node) return null;

      // Enrich image attachments with object URLs (ephemeral, not persisted).
      if (ctx.attachmentStore && Array.isArray(node.attachments)) {
        for (const att of node.attachments) {
          const mime = att?.blob?.mime || "";
          if (String(mime).startsWith("image/")) {
            try {
              // eslint-disable-next-line no-await-in-loop
              const file = await ctx.attachmentStore.openBlob(att.blob);
              att.__objectUrl = ctx.attachmentStore.toObjectUrl(file);
            } catch {
              // ignore
            }
          }
        }
      }

      store.setState((st) => ({
        ...st,
        nodeCache: { ...st.nodeCache, [nodeId]: node },
      }));
      return node;
    } catch (err) {
      store.setState((st) => ({
        ...st,
        nodeErrors: { ...st.nodeErrors, [nodeId]: String((err as Error)?.message || err) },
      }));
      return null;
    }
  }

  async function selectNode(nodeId: Id): Promise<void> {
    store.setState((s) => ({
      ...s,
      focusNodeId: nodeId,
      ui: { ...s.ui, editingNodeId: s.ui.editingNodeId === nodeId ? s.ui.editingNodeId : null },
    }));
    await ensureNodeLoaded(nodeId);

    // Prefetch the "question + answer" partner so the canvas can render the expanded working line
    // without flashing truncated previews.
    const t = store.getState().thread;
    const idx = t?.nodeIndex || {};
    const meta = idx?.[nodeId];
    if (!meta) return;

    const parentId = meta.parentId ?? null;
    if (meta.role === "assistant") {
      if (parentId) await ensureNodeLoaded(parentId);
      return;
    }

    if (meta.role === "user" && meta.kind === "message") {
      const st = (meta as unknown as { state?: string })?.state || "";
      if (st === "draft") {
        if (parentId) await ensureNodeLoaded(parentId);
        return;
      }

      // Load the latest assistant reply version under this user node (if any).
      let latestId: Id | null = null;
      let latestAt = "";
      for (const [cid, cm] of Object.entries(idx) as Array<[Id, { parentId?: Id | null; role?: string; kind?: string; createdAt?: string }]>) {
        if (!cm) continue;
        if ((cm.parentId ?? null) !== nodeId) continue;
        if (cm.role !== "assistant" || cm.kind !== "message") continue;
        const at = String(cm.createdAt || "");
        if (!latestId || at > latestAt) {
          latestId = cid;
          latestAt = at;
        }
      }
      if (latestId) await ensureNodeLoaded(latestId);
      return;
    }

    if (parentId) await ensureNodeLoaded(parentId);
  }

  async function startEditingNode(nodeId: Id): Promise<void> {
    if (!nodeId) return;
    // Focus the node first so the UI expanded area is visible.
    store.setState((s) => ({ ...s, focusNodeId: nodeId }));
    const node = await ensureNodeLoaded(nodeId);
    if (!node) return;
    if (node.role !== "user" || node.kind !== "message") return;

    // If this prompt already has assistant replies, editing it in-place would rewrite history and
    // make existing answers ambiguous. In that case we create a new editable draft version instead.
    const t = store.getState().thread;
    const idx = t?.nodeIndex || {};
    let hasAssistantChild = false;
    for (const m of Object.values(idx)) {
      if (!m) continue;
      if (m.parentId !== nodeId) continue;
      if (m.role === "assistant" && m.kind === "message") {
        hasAssistantChild = true;
        break;
      }
    }
    if (hasAssistantChild) {
      await rewriteUserNode({ userNodeId: nodeId });
      return;
    }

    store.setState((s) => ({ ...s, ui: { ...s.ui, editingNodeId: nodeId } }));
  }

  function stopEditingNode(): void {
    store.setState((s) => ({ ...s, ui: { ...s.ui, editingNodeId: null } }));
  }

  function toggleSideCollapsed(): void {
    store.setState((s) => ({ ...s, ui: { ...s.ui, sideCollapsed: !s.ui.sideCollapsed } }));
  }

  async function setMainHead(nodeId: Id): Promise<void> {
    const s = store.getState();
    if (!s.thread || !s.currentThreadId || !ctx.threadStore) return;
    const nextThread: ThreadFile = {
      ...s.thread,
      mainHeadId: nodeId,
      updatedAt: nowIso(),
    };
    await ctx.threadStore.saveThread(s.currentThreadId, nextThread);

    // Update manifest updatedAt too (best effort)
    const manifest = s.manifest;
    if (manifest && ctx.workspaceStore) {
      const nextManifest = {
        ...manifest,
        threads: (manifest.threads || []).map((t) =>
          t.id === s.currentThreadId ? { ...t, updatedAt: nextThread.updatedAt } : t
        ),
      };
      await ctx.workspaceStore.saveManifest(nextManifest);
      store.setState((st) => ({ ...st, manifest: nextManifest }));
    }

    store.setState((st) => ({
      ...st,
      thread: nextThread,
      focusNodeId: nodeId,
    }));

    // Load head node content for the inspector (root can be a valid head).
    await ensureNodeLoaded(nodeId);

    const mainline = pathToRoot(nextThread.nodeIndex || {}, nextThread.mainHeadId);
    for (const id of mainline) {
      if (id === nextThread.rootNodeId) continue;
      // eslint-disable-next-line no-await-in-loop
      await ensureNodeLoaded(id);
    }
  }

  function setPromoteToMainline(promote: boolean): void {
    store.setState((s) => ({
      ...s,
      ui: { ...s.ui, promoteToMainline: Boolean(promote) },
    }));
  }

  async function createDraftUnder(parentId: Id): Promise<Id | null> {
    const s = store.getState();
    if (s.workspace.status !== "open" || !ctx.threadStore || !ctx.workspaceStore) {
      store.setState((st) => ({ ...st, banner: { type: "error", message: "请先打开工作区文件夹。" } }));
      return null;
    }
    if (!s.thread || !s.currentThreadId) {
      store.setState((st) => ({ ...st, banner: { type: "error", message: "请先新建或打开一个对话。" } }));
      return null;
    }

    const threadId = s.currentThreadId;
    const createdAt = nowIso();
    const nodeId = newId();
    const draftNode: NodeFile = {
      schemaVersion: 1,
      id: nodeId,
      threadId,
      parentId,
      role: "user",
      kind: "message",
      state: "draft",
      createdAt,
      updatedAt: createdAt,
      content: { mime: "text/markdown", text: "" },
      attachments: [],
      labels: {},
      derivedFrom: null,
    };

    const nextThread = await ctx.threadStore.putNode(threadId, draftNode);

    // Update manifest updatedAt too (best effort)
    const manifest = s.manifest;
    if (manifest) {
      const nextManifest = {
        ...manifest,
        threads: (manifest.threads || []).map((t) =>
          t.id === threadId ? { ...t, updatedAt: nextThread.updatedAt } : t
        ),
      };
      await ctx.workspaceStore.saveManifest(nextManifest);
      store.setState((st) => ({ ...st, manifest: nextManifest }));
    }

    store.setState((st) => ({
      ...st,
      thread: nextThread,
      nodeCache: { ...st.nodeCache, [nodeId]: draftNode },
      focusNodeId: nodeId,
      ui: { ...st.ui, editingNodeId: null },
      banner: null,
    }));

    return nodeId;
  }

  async function rewriteUserNode({ userNodeId }: { userNodeId: Id }): Promise<Id | null> {
    const s = store.getState();
    if (s.workspace.status !== "open" || !ctx.threadStore || !ctx.workspaceStore) {
      store.setState((st) => ({ ...st, banner: { type: "error", message: "请先打开工作区文件夹。" } }));
      return null;
    }
    if (!s.thread || !s.currentThreadId) {
      store.setState((st) => ({ ...st, banner: { type: "error", message: "请先新建或打开一个对话。" } }));
      return null;
    }

    const source = await ensureNodeLoaded(userNodeId);
    if (!source) return null;
    if (source.role !== "user" || source.kind !== "message" || source.state === "draft") {
      store.setState((st) => ({ ...st, banner: { type: "error", message: "只能改写已发送的用户提问节点。" } }));
      return null;
    }

    // Best-effort: restore the original context snapshot (so edits are reproducible).
    // If mainline has moved since then, we still map the included set into today's mainline + pinned nodes.
    if (source.contextRefs) {
      const mainlinePath = pathToRoot(s.thread.nodeIndex || {}, s.thread.mainHeadId);
      const nextSel = contextSelectionFromRefs({ refs: source.contextRefs, mainlinePath, rootNodeId: s.thread.rootNodeId });
      store.setState((st) => ({ ...st, contextSelection: nextSel }));
    }

    const threadId = s.currentThreadId;
    const createdAt = nowIso();
    const nextId = newId();
    const draftNode: NodeFile = {
      schemaVersion: 1,
      id: nextId,
      threadId,
      parentId: source.parentId ?? s.thread.rootNodeId,
      role: "user",
      kind: "message",
      state: "draft",
      createdAt,
      updatedAt: createdAt,
      content: { mime: "text/markdown", text: source.content?.text || "" },
      attachments: [],
      labels: {},
      derivedFrom: { type: "node", sourceNodeIds: [userNodeId], method: "user_edit" },
    };

    const nextThread = await ctx.threadStore.putNode(threadId, draftNode);

    // Update manifest updatedAt too (best effort)
    const manifest = s.manifest;
    if (manifest) {
      const nextManifest = {
        ...manifest,
        threads: (manifest.threads || []).map((t) =>
          t.id === threadId ? { ...t, updatedAt: nextThread.updatedAt } : t
        ),
      };
      await ctx.workspaceStore.saveManifest(nextManifest);
      store.setState((st) => ({ ...st, manifest: nextManifest }));
    }

    store.setState((st) => ({
      ...st,
      thread: nextThread,
      nodeCache: { ...st.nodeCache, [nextId]: draftNode },
      focusNodeId: nextId,
      ui: { ...st.ui, editingNodeId: null },
      banner: { type: "info", message: "已创建一个可编辑的新版本（不会覆盖旧回答）。" },
    }));

    return nextId;
  }

  async function saveUserNodeText({
    nodeId,
    text,
  }: {
    nodeId: Id;
    text: string;
  }): Promise<void> {
    const s = store.getState();
    if (!s.currentThreadId || !s.thread || !ctx.threadStore) return;

    const node = (await ensureNodeLoaded(nodeId)) || null;
    if (!node) return;
    if (node.role !== "user" || node.kind !== "message") return;

    // Only draft nodes are freely editable. For sent prompts, we only allow editing when:
    // - the UI explicitly entered edit mode for this node, AND
    // - the prompt has no assistant replies yet (otherwise we'd rewrite history).
    if (node.state !== "draft") {
      if (s.ui.editingNodeId !== nodeId) return;
      const idx = s.thread.nodeIndex || {};
      for (const m of Object.values(idx)) {
        if (!m) continue;
        if (m.parentId !== nodeId) continue;
        if (m.role === "assistant" && m.kind === "message") return;
      }
    }

    const nextText = String(text ?? "");
    if (nextText === String(node.content?.text ?? "")) return;

    const nextNode: NodeFile = {
      ...node,
      updatedAt: nowIso(),
      content: { ...node.content, text: nextText },
    };
    const nextThread = await ctx.threadStore.putNode(s.currentThreadId, nextNode);
    store.setState((st) => ({
      ...st,
      thread: nextThread,
      nodeCache: { ...st.nodeCache, [nodeId]: nextNode },
    }));

    // Update manifest updatedAt too (best effort)
    const manifest = s.manifest;
    if (manifest && ctx.workspaceStore) {
      const nextManifest = {
        ...manifest,
        threads: (manifest.threads || []).map((t) =>
          t.id === s.currentThreadId ? { ...t, updatedAt: nextThread.updatedAt } : t
        ),
      };
      await ctx.workspaceStore.saveManifest(nextManifest);
      store.setState((st) => ({ ...st, manifest: nextManifest }));
    }
  }

  async function addFilesToNode({ nodeId, files }: { nodeId: Id; files: FileList }): Promise<void> {
    const s = store.getState();
    const attStore = ctx.attachmentStore;
    if (s.workspace.status !== "open" || !s.currentThreadId || !ctx.threadStore || !attStore) {
      store.setState((st) => ({ ...st, banner: { type: "error", message: "请先打开工作区文件夹。" } }));
      return;
    }
    const list = Array.from(files || []);
    if (!list.length) return;

    const node = (await ensureNodeLoaded(nodeId)) || null;
    if (!node) return;

    const createdAt = nowIso();
    const blobRefs = await attStore.importFiles(list);
    const attachments: NodeAttachment[] = blobRefs.map((b, idx) => {
      const f = list[idx];
      const a: NodeAttachment = {
        id: `att_${newId()}`,
        originalName: f?.name || "file",
        createdAt,
        blob: b,
        ingestion: { status: "none", artifactIds: [] },
      };
      if (f?.type && String(f.type).startsWith("image/")) {
        // Use the original File for a fast thumbnail; it will be stripped before persistence.
        a.__objectUrl = attStore.toObjectUrl(f);
      }
      return a;
    });

    const nextNode: NodeFile = {
      ...node,
      updatedAt: nowIso(),
      attachments: [...(node.attachments || []), ...attachments],
    };
    const nextThread = await ctx.threadStore.putNode(s.currentThreadId, nextNode);
    store.setState((st) => ({
      ...st,
      thread: nextThread,
      nodeCache: { ...st.nodeCache, [nodeId]: nextNode },
      banner: { type: "info", message: `已添加 ${attachments.length} 个附件。` },
    }));
  }

  async function deleteNode({ nodeId }: { nodeId: Id }): Promise<void> {
    const s = store.getState();
    if (s.workspace.status !== "open" || !s.currentThreadId || !s.thread || !ctx.threadStore) {
      store.setState((st) => ({ ...st, banner: { type: "error", message: "请先打开工作区文件夹。" } }));
      return;
    }

    const threadId = s.currentThreadId;
    const t = s.thread;
    const idx = t.nodeIndex || {};
    const meta = idx[nodeId];
    if (!meta) return;

    if (nodeId === t.rootNodeId) {
      store.setState((st) => ({ ...st, banner: { type: "error", message: "根节点不能删除。" } }));
      return;
    }

    const toDelete = subtreeIds(idx, nodeId);
    const deleted = new Set(toDelete);

    // Choose a stable fallback focus (parent if possible, otherwise root).
    const parentId = meta.parentId ?? t.rootNodeId;
    const fallbackFocusId =
      parentId && !deleted.has(parentId) ? parentId : t.rootNodeId;

    // Best-effort: revoke image object URLs for deleted nodes (avoid memory leaks).
    if (ctx.attachmentStore) {
      for (const id of toDelete) {
        const n = s.nodeCache?.[id];
        if (!n?.attachments?.length) continue;
        for (const att of n.attachments) {
          if (att.__objectUrl) ctx.attachmentStore.revokeObjectUrl(att.__objectUrl);
          delete att.__objectUrl;
        }
      }
    }

    try {
      await ctx.threadStore.deleteNodes(threadId, toDelete);
    } catch (err) {
      store.setState((st) => ({
        ...st,
        banner: { type: "error", message: String((err as Error)?.message || err) },
      }));
      return;
    }

    // Rebuild the thread index from disk to guarantee consistency (derivedIndex included).
    const rebuilt = await ctx.threadStore.rebuildThreadIndex(threadId);

    // If we deleted the main head, move it to the fallback node.
    const prevMainHeadId = t.mainHeadId;
    let nextMainHeadId = rebuilt.mainHeadId;
    if (deleted.has(prevMainHeadId)) nextMainHeadId = fallbackFocusId;
    if (!rebuilt.nodeIndex?.[nextMainHeadId]) nextMainHeadId = rebuilt.rootNodeId;

    let nextThread = rebuilt;
    if (nextMainHeadId !== rebuilt.mainHeadId) {
      nextThread = { ...rebuilt, mainHeadId: nextMainHeadId, updatedAt: nowIso() };
      await ctx.threadStore.saveThread(threadId, nextThread);
    }

    // Update manifest updatedAt too (best effort)
    const manifest = s.manifest;
    if (manifest && ctx.workspaceStore) {
      const nextManifest = {
        ...manifest,
        threads: (manifest.threads || []).map((th) =>
          th.id === threadId ? { ...th, updatedAt: nextThread.updatedAt } : th
        ),
      };
      await ctx.workspaceStore.saveManifest(nextManifest);
      store.setState((st) => ({ ...st, manifest: nextManifest }));
    }

    const nextIndex = nextThread.nodeIndex || {};
    const exists = (id: Id | null | undefined) => Boolean(id && nextIndex[id]);

    const nextFocusId = (() => {
      const cur = s.focusNodeId || t.mainHeadId;
      if (exists(cur) && !deleted.has(cur as Id)) return cur as Id;
      if (exists(fallbackFocusId)) return fallbackFocusId;
      if (exists(nextThread.mainHeadId)) return nextThread.mainHeadId;
      return nextThread.rootNodeId;
    })();

    store.setState((st) => {
      const nextCache = { ...(st.nodeCache || {}) } as Record<Id, NodeFile>;
      const nextErrors = { ...(st.nodeErrors || {}) } as Record<Id, string>;
      for (const id of toDelete) {
        delete nextCache[id];
        delete nextErrors[id];
      }

      // Keep context selection sane: remove deleted/missing ids and repair summary pointers.
      const sel = st.contextSelection || makeInitialContextSelection();
      const nextPinned = (sel.pinnedNodeIds || []).filter((id) => exists(id));
      const nextExcluded = (sel.excludedNodeIds || []).filter((id) => exists(id));

      const nextRep: AppState["contextSelection"]["representation"] = {};
      for (const [id, rep] of Object.entries(sel.representation || {}) as Array<
        [Id, { mode: "raw" } | { mode: "summary"; summaryNodeId?: Id }]
      >) {
        if (!exists(id)) continue;
        if (rep.mode === "summary") {
          const sid = rep.summaryNodeId;
          nextRep[id] = sid && exists(sid) ? rep : { mode: "summary" };
        } else {
          nextRep[id] = rep;
        }
      }

      const editingNodeId = st.ui.editingNodeId && exists(st.ui.editingNodeId) ? st.ui.editingNodeId : null;
      const selectedSet = new Set(st.multiSelect?.selectedNodeIds || []);
      for (const id of toDelete) selectedSet.delete(id);

      return {
        ...st,
        thread: nextThread,
        nodeCache: nextCache,
        nodeErrors: nextErrors,
        focusNodeId: nextFocusId,
        ui: { ...st.ui, editingNodeId },
        contextSelection: {
          ...sel,
          pinnedNodeIds: nextPinned,
          excludedNodeIds: nextExcluded,
          representation: nextRep,
        },
        multiSelect: { ...st.multiSelect, selectedNodeIds: [...selectedSet] },
        banner: { type: "info", message: `已删除 ${toDelete.length} 个节点。` },
      };
    });

    await ensureNodeLoaded(nextFocusId);
  }

  async function persistSettings({
    provider,
    apiKey,
    model,
  }: {
    provider?: ProviderId;
    apiKey?: string;
    model?: string;
  }): Promise<void> {
    const s = store.getState();
    const providerId = provider || s.settings.provider;

    await idbSet(KV.provider, providerId);
    if (typeof apiKey === "string") await idbSet(apiKeyKey(providerId), apiKey);
    if (typeof model === "string") await idbSet(modelKey(providerId), model);

    // Back-compat: also persist legacy single-provider keys for gemini.
    if (providerId === "gemini") {
      if (typeof apiKey === "string") await idbSet(KV.legacyApiKey, apiKey);
      if (typeof model === "string") await idbSet(KV.legacyModel, model);
    }
  }

  async function refreshModels({ providerId }: { providerId?: ProviderId } = {}): Promise<void> {
    const s = store.getState();
    const pid = providerId || s.settings.provider;
    const apiKey = s.settings.apiKeys?.[pid] || "";

    const prevCatalog = s.llm?.modelCatalog?.[pid] || emptyModelCatalog();
    store.setState((st) => ({
      ...st,
      llm: { ...st.llm, modelCatalog: { ...st.llm.modelCatalog, [pid]: loadingCatalog(prevCatalog) } },
    }));

    if (!apiKey) {
      store.setState((st) => ({
        ...st,
        llm: {
          ...st.llm,
          modelCatalog: { ...st.llm.modelCatalog, [pid]: errorCatalog(prevCatalog, "缺少 API Key。") },
        },
      }));
      return;
    }

    const provider = getProvider(pid);
    try {
      const models = await provider.listModels({ apiKey });
      store.setState((st) => {
        const nextCatalog = loadedCatalog(models);

        // If the model is empty (fresh install), auto-pick the first listed model.
        const currentModel = st.settings.modelByProvider?.[pid] || "";
        const picked = currentModel || models[0]?.id || "";

        return {
          ...st,
          settings: picked
            ? { ...st.settings, modelByProvider: { ...st.settings.modelByProvider, [pid]: picked } }
            : st.settings,
          llm: { ...st.llm, modelCatalog: { ...st.llm.modelCatalog, [pid]: nextCatalog } },
        };
      });
    } catch (err) {
      store.setState((st) => ({
        ...st,
        llm: {
          ...st.llm,
          modelCatalog: {
            ...st.llm.modelCatalog,
            [pid]: errorCatalog(prevCatalog, String((err as Error)?.message || err)),
          },
        },
      }));
    }
  }

  async function reconnectModel(): Promise<void> {
    const s = store.getState();
    const pid = s.settings.provider;
    const apiKey = s.settings.apiKeys?.[pid] || "";
    if (!apiKey) {
      store.setState((st) => ({
        ...st,
        banner: { type: "error", message: "请先在右侧“设置”中填写 API Key。" },
      }));
      return;
    }

    store.setState((st) => ({
      ...st,
      banner: { type: "info", message: "正在重新连接模型…" },
    }));

    await refreshModels({ providerId: pid });

    const cat = store.getState().llm?.modelCatalog?.[pid];
    if (!cat) return;
    if (cat.status === "loaded") {
      store.setState((st) => ({
        ...st,
        banner: { type: "info", message: `模型列表已更新（${cat.items.length} 个）` },
      }));
    } else if (cat.status === "error") {
      store.setState((st) => ({
        ...st,
        banner: { type: "error", message: `模型连接失败：${cat.error || "未知错误"}` },
      }));
    }
  }

  async function saveSettings(
    next: { provider?: string; apiKey?: string; model?: string },
    opts: { silent?: boolean; refreshModels?: boolean } = {}
  ): Promise<void> {
    const s = store.getState();
    const prevProviderId = s.settings.provider;
    const providerId: ProviderId = isProviderId(next?.provider) ? (next.provider as ProviderId) : prevProviderId;
    const providerChanged = typeof next?.provider === "string" && providerId !== prevProviderId;

    // When switching providers, pull the stored key/model for that provider so we don't accidentally
    // overwrite it with empty values from the current in-memory state.
    let apiKey = "";
    let model = "";
    if (providerChanged) {
      const storedKey = (await idbGet<string>(apiKeyKey(providerId))) || "";
      const legacyKey = providerId === "gemini" ? (await idbGet<string>(KV.legacyApiKey)) || "" : "";
      const storedApiKey = storedKey || legacyKey;

      const storedModel = (await idbGet<string>(modelKey(providerId))) || "";
      const legacyModel = providerId === "gemini" ? (await idbGet<string>(KV.legacyModel)) || "" : "";
      const fallbackModel = providerId === "gemini" ? "gemini-2.5-flash-lite" : "deepseek-chat";
      const storedPickedModel = storedModel || legacyModel || fallbackModel;

      apiKey = String(next?.apiKey ?? s.settings.apiKeys?.[providerId] ?? storedApiKey ?? "");
      model = String(next?.model ?? s.settings.modelByProvider?.[providerId] ?? storedPickedModel ?? "");
    } else {
      apiKey = String(next?.apiKey ?? s.settings.apiKeys?.[providerId] ?? "");
      model = String(next?.model ?? s.settings.modelByProvider?.[providerId] ?? "");
    }

    // Important UX: update UI state immediately, then persist in the background.
    // This prevents "click send but nothing happens" when the user just edited settings.
    store.setState((st) => ({
      ...st,
      settings: {
        ...st.settings,
        provider: providerId,
        apiKeys: { ...st.settings.apiKeys, [providerId]: apiKey },
        modelByProvider: { ...st.settings.modelByProvider, [providerId]: model },
      },
      llm: {
        ...st.llm,
        modelCatalog: { ...st.llm.modelCatalog, [providerId]: st.llm.modelCatalog?.[providerId] || emptyModelCatalog() },
      },
      banner: opts.silent ? null : { type: "info", message: "设置已保存。" },
    }));

    try {
      await persistSettings({ provider: providerId, apiKey, model });
    } catch (err) {
      // Persistence failures are rare; avoid noisy banners for silent auto-save.
      if (!opts.silent) {
        store.setState((st) => ({
          ...st,
          banner: { type: "error", message: String((err as Error)?.message || err) },
        }));
      }
    }

    const shouldRefresh = opts.refreshModels ?? true;
    if (!shouldRefresh) return;

    // Best effort: refresh models so the UI dropdown stays in sync with Google's catalog.
    if (apiKey) void refreshModels({ providerId });
    else {
      store.setState((st) => ({
        ...st,
        llm: { ...st.llm, modelCatalog: { ...st.llm.modelCatalog, [providerId]: emptyModelCatalog() } },
      }));
    }
  }

  async function clearApiKey(): Promise<void> {
    const s = store.getState();
    const pid = s.settings.provider;
    await idbDel(apiKeyKey(pid));
    if (pid === "gemini") await idbDel(KV.legacyApiKey);

    store.setState((st) => ({
      ...st,
      settings: { ...st.settings, apiKeys: { ...st.settings.apiKeys, [pid]: "" } },
      banner: { type: "info", message: "API Key 已清除。" },
      llm: { ...st.llm, modelCatalog: { ...st.llm.modelCatalog, [pid]: emptyModelCatalog() } },
    }));
  }

  async function addLabelDefinition({
    key,
    name,
    type,
    options,
  }: {
    key: string;
    name: string;
    type: LabelDefinition["type"];
    options: string[];
  }): Promise<void> {
    const s = store.getState();
    if (!ctx.workspaceStore) return;
    const labels = s.labels || { schemaVersion: 1, labels: [] };
    const exists = labels.labels?.some((l) => l.key === key);
    if (exists) {
      store.setState((st) => ({
        ...st,
        banner: { type: "error", message: `标签 key 已存在：${key}` },
      }));
      return;
    }
    const nextLabels = {
      ...labels,
      labels: [
        ...(labels.labels || []),
        { key, name: name || key, type, options: options || [], color: "#1b7f5a" },
      ],
    };
    await ctx.workspaceStore.saveLabels(nextLabels);
    store.setState((st) => ({ ...st, labels: nextLabels, banner: { type: "info", message: "标签已添加。" } }));
  }

  async function setNodeLabel({
    nodeId,
    key,
    value,
  }: {
    nodeId: Id;
    key: string;
    value: LabelValue;
  }): Promise<void> {
    const s = store.getState();
    if (!s.currentThreadId || !s.thread || !ctx.threadStore) return;
    const node = (await ensureNodeLoaded(nodeId)) || null;
    if (!node) return;
    const nextNode: NodeFile = {
      ...node,
      updatedAt: nowIso(),
      labels: { ...(node.labels || {}), [key]: value },
    };
    const nextThread = await ctx.threadStore.putNode(s.currentThreadId, nextNode);
    store.setState((st) => ({
      ...st,
      thread: nextThread,
      nodeCache: { ...st.nodeCache, [nodeId]: nextNode },
    }));
  }

  function addNodeToContext(nodeId: Id): void {
    store.setState((s) => ({ ...s, contextSelection: pinNode(s.contextSelection, nodeId) }));
  }

  function removeNodeFromContext(nodeId: Id): void {
    store.setState((s) => {
      const pinned = new Set(s.contextSelection?.pinnedNodeIds || []);
      if (pinned.has(nodeId)) return { ...s, contextSelection: unpinNode(s.contextSelection, nodeId) };
      // Otherwise exclude it (typically from mainline).
      return { ...s, contextSelection: setExcluded(s.contextSelection, nodeId, true) };
    });
  }

  function resetContextToMainline(): void {
    store.setState((s) => ({ ...s, contextSelection: resetContextSelection() }));
  }

  function setContextRepMode({ nodeId, mode }: { nodeId: Id; mode: "raw" | "summary" }): void {
    store.setState((s) => {
      const sel = s.contextSelection || makeInitialContextSelection();
      const prev = sel.representation?.[nodeId] || { mode: "raw" as const };
      const summaryNodeId = prev.mode === "summary" ? prev.summaryNodeId : undefined;
      const nextRep =
        mode === "summary"
          ? summaryNodeId
            ? { mode: "summary" as const, summaryNodeId }
            : { mode: "summary" as const }
          : { mode: "raw" as const };
      return { ...s, contextSelection: setRepresentation(sel, nodeId, nextRep) };
    });
  }

  function setContextBaseIncluded({ nodeId, included }: { nodeId: Id; included: boolean }): void {
    store.setState((s) => ({
      ...s,
      contextSelection: setExcluded(s.contextSelection, nodeId, !included),
    }));
  }

  function setNodeContextIncluded({ nodeId, included }: { nodeId: Id; included: boolean }): void {
    const s = store.getState();
    const t = s.thread;
    if (!t) return;
    if (!nodeId || nodeId === t.rootNodeId) return;
    const mainline = pathToRoot(t.nodeIndex || {}, t.mainHeadId).filter((id) => id && id !== t.rootNodeId);
    const isMainlineBase = mainline.includes(nodeId);

    if (isMainlineBase) setContextBaseIncluded({ nodeId, included });
    else {
      if (included) addNodeToContext(nodeId);
      else removeNodeFromContext(nodeId);
    }
  }

  async function ensureSummaryFor(nodeId: Id): Promise<Id | null> {
    const s = store.getState();
    if (!s.thread || !s.currentThreadId || !ctx.threadStore) return null;
    const providerId = s.settings.provider;
    const apiKey = s.settings.apiKeys?.[providerId] || "";
    const model = s.settings.modelByProvider?.[providerId] || "";

    if (!apiKey) {
      store.setState((st) => ({
        ...st,
        banner: { type: "error", message: "请先在右侧“设置”中填写 API Key。" },
      }));
      return null;
    }
    if (!model) {
      store.setState((st) => ({
        ...st,
        banner: { type: "error", message: "请先在右侧“设置”中选择一个模型。" },
      }));
      return null;
    }

    const derived = s.thread.derivedIndex || { summaryBySource: {}, synthesisByKey: {} };
    const existingId = derived.summaryBySource?.[nodeId];
    if (existingId) {
      await ensureNodeLoaded(existingId);
      store.setState((st) => ({
        ...st,
        contextSelection: setRepresentation({ ...st.contextSelection }, nodeId, {
          mode: "summary",
          summaryNodeId: existingId,
        }),
      }));
      return existingId;
    }

    const source = await ensureNodeLoaded(nodeId);
    if (!source) return null;

    store.setState((st) => ({ ...st, busy: { ...st.busy, summarizing: true }, banner: null }));
    try {
      const instruction =
        "请将下面这条消息总结成可复用的上下文摘要。" +
        "要求：简洁；保留关键事实；用要点列表保持结构；不要添加新信息；尽量使用中文。";

      const provider = getProvider(providerId);
      const text = await provider.generateText({
        apiKey,
        model,
        textBlocks: [{ role: "user", text: `${instruction}\n\n---\n\n${source.content.text}` }],
        generationConfig: { temperature: 0.2 },
      });

      const summaryNodeId = newId();
      const createdAt = nowIso();
      const summaryNode: NodeFile = {
        schemaVersion: 1,
        id: summaryNodeId,
        threadId: s.currentThreadId,
        parentId: nodeId,
        role: "assistant",
        kind: "summary",
        createdAt,
        updatedAt: createdAt,
        content: { mime: "text/markdown", text },
        attachments: [],
        labels: {},
        derivedFrom: { type: "node", sourceNodeIds: [nodeId], method: "llm_summary" },
      };

      const nextThread1 = await ctx.threadStore.putNode(s.currentThreadId, summaryNode);
      const nextThread: ThreadFile = {
        ...nextThread1,
        derivedIndex: {
          summaryBySource: { ...(nextThread1.derivedIndex?.summaryBySource || {}), [nodeId]: summaryNodeId },
          synthesisByKey: { ...(nextThread1.derivedIndex?.synthesisByKey || {}) },
        },
      };
      await ctx.threadStore.saveThread(s.currentThreadId, nextThread);

      store.setState((st) => ({
        ...st,
        thread: nextThread,
        nodeCache: { ...st.nodeCache, [summaryNodeId]: summaryNode },
        contextSelection: setRepresentation({ ...st.contextSelection }, nodeId, { mode: "summary", summaryNodeId }),
      }));

      return summaryNodeId;
    } catch (err) {
      store.setState((st) => ({
        ...st,
        banner: { type: "error", message: String((err as Error)?.message || err) },
      }));
      return null;
    } finally {
      store.setState((st) => ({ ...st, busy: { ...st.busy, summarizing: false } }));
    }
  }

  async function sendUserNode({
    userNodeId,
    text,
  }: {
    userNodeId: Id;
    text?: string;
  }): Promise<void> {
    const s0 = store.getState();
    if (s0.workspace.status !== "open" || !ctx.threadStore || !ctx.workspaceStore) {
      store.setState((st) => ({ ...st, banner: { type: "error", message: "请先打开工作区文件夹。" } }));
      return;
    }
    if (!s0.thread || !s0.currentThreadId) {
      store.setState((st) => ({ ...st, banner: { type: "error", message: "请先新建或打开一个对话。" } }));
      return;
    }

    const providerId = s0.settings.provider;
    const apiKey = s0.settings.apiKeys?.[providerId] || "";
    const model = s0.settings.modelByProvider?.[providerId] || "";
    if (!apiKey) {
      store.setState((st) => ({ ...st, banner: { type: "error", message: "请先在右侧“设置”中填写 API Key。" } }));
      return;
    }
    if (!model) {
      store.setState((st) => ({ ...st, banner: { type: "error", message: "请先在右侧“设置”中选择一个模型。" } }));
      return;
    }

    const threadId = s0.currentThreadId;
    const userNode0 = await ensureNodeLoaded(userNodeId);
    if (!userNode0) return;
    if (userNode0.role !== "user" || userNode0.kind !== "message") {
      store.setState((st) => ({ ...st, banner: { type: "error", message: "只能发送“用户消息节点”。" } }));
      return;
    }

    const promptText = String((userNode0.state === "draft" ? text ?? userNode0.content.text : userNode0.content.text) || "")
      .trim();
    if (!promptText) {
      store.setState((st) => ({ ...st, banner: { type: "info", message: "请输入内容后再发送。" }, focusNodeId: userNodeId }));
      return;
    }

    const promote = Boolean(s0.ui.promoteToMainline);

    store.setState((st) => ({
      ...st,
      busy: { ...st.busy, sending: true },
      ui: { ...st.ui, editingNodeId: null },
      banner: null,
      focusNodeId: userNodeId,
    }));
    try {
      // Persist/freeze the user node on first send: state=sent + context snapshot.
      const mainlinePath = pathToRoot(s0.thread.nodeIndex || {}, s0.thread.mainHeadId);
      const contextRefs: NodeFile["contextRefs"] =
        userNode0.contextRefs ||
        (() => {
          const resolved = resolveContext({
            selection: s0.contextSelection,
            mainlinePath,
            rootNodeId: s0.thread?.rootNodeId,
          });
          return {
            includedNodeIds: resolved.includedNodeIds,
            representation: resolved.representation,
            assetPolicy: { mode: "none" },
          };
        })();

      const userNode: NodeFile = {
        ...userNode0,
        updatedAt: nowIso(),
        content: { ...userNode0.content, text: promptText },
        state: "sent",
        contextRefs,
      };

      let nextThread = await ctx.threadStore.putNode(threadId, userNode);
      if (promote) {
        // Optionally promote: move head to the user message while generating the reply.
        nextThread = { ...nextThread, mainHeadId: userNodeId, updatedAt: nowIso() };
        await ctx.threadStore.saveThread(threadId, nextThread);
      }

      // Update manifest updatedAt too (best effort)
      const manifest = store.getState().manifest;
      if (manifest) {
        const nextManifest = {
          ...manifest,
          threads: (manifest.threads || []).map((t) => (t.id === threadId ? { ...t, updatedAt: nextThread.updatedAt } : t)),
        };
        await ctx.workspaceStore.saveManifest(nextManifest);
        store.setState((st) => ({ ...st, manifest: nextManifest }));
      }

      store.setState((st) => ({
        ...st,
        thread: nextThread,
        nodeCache: { ...st.nodeCache, [userNodeId]: userNode },
      }));

      // Build Gemini contents: context nodes (raw/summary) + current prompt.
      const textBlocks: LlmTextBlock[] = [];
      for (const id of contextRefs.includedNodeIds) {
        if (!id) continue;
        const rep = contextRefs.representation?.[id] || { mode: "raw" as const };
        if (rep.mode === "summary" && rep.summaryNodeId) {
          // eslint-disable-next-line no-await-in-loop
          const summaryNode = await ensureNodeLoaded(rep.summaryNodeId);
          if (summaryNode?.content?.text) textBlocks.push({ role: summaryNode.role, text: summaryNode.content.text });
          continue;
        }
        // eslint-disable-next-line no-await-in-loop
        const n = await ensureNodeLoaded(id);
        if (n?.content?.text) textBlocks.push({ role: n.role, text: n.content.text });
      }
      textBlocks.push({ role: "user", text: promptText });

      const provider = getProvider(providerId);
      const replyText = await provider.generateText({
        apiKey,
        model,
        textBlocks,
        systemInstructionText:
          "你是一个在“树状分叉、可选上下文”的本地聊天工具里的助手。" +
          "请回答用户的最新问题；如果上下文不足，请先提出澄清问题。" +
          "请优先使用与用户输入一致的语言（默认中文）。",
        generationConfig: { temperature: 0.4 },
      });

      // Persist assistant reply node (this also enables multiple answer versions).
      const assistantNodeId = newId();
      const createdAt = nowIso();
      const assistantNode: NodeFile = {
        schemaVersion: 1,
        id: assistantNodeId,
        threadId,
        parentId: userNodeId,
        role: "assistant",
        kind: "message",
        createdAt,
        updatedAt: createdAt,
        content: { mime: "text/markdown", text: replyText },
        attachments: [],
        labels: {},
        derivedFrom: null,
      };

      nextThread = await ctx.threadStore.putNode(threadId, assistantNode);
      if (promote) {
        nextThread = { ...nextThread, mainHeadId: assistantNodeId, updatedAt: nowIso() };
        await ctx.threadStore.saveThread(threadId, nextThread);
      }

      // Update manifest updatedAt too (best effort)
      const manifest2 = store.getState().manifest;
      if (manifest2) {
        const nextManifest = {
          ...manifest2,
          threads: (manifest2.threads || []).map((t) => (t.id === threadId ? { ...t, updatedAt: nextThread.updatedAt } : t)),
        };
        await ctx.workspaceStore.saveManifest(nextManifest);
        store.setState((st) => ({ ...st, manifest: nextManifest }));
      }

      store.setState((st) => ({
        ...st,
        thread: nextThread,
        nodeCache: { ...st.nodeCache, [assistantNodeId]: assistantNode },
        focusNodeId: assistantNodeId,
      }));

      // UX: after a successful answer, automatically create the next draft prompt under
      // the assistant node so the user can keep typing without clicking "分支".
      await createDraftUnder(assistantNodeId);
    } catch (err) {
      store.setState((st) => ({ ...st, banner: { type: "error", message: String((err as Error)?.message || err) } }));
    } finally {
      store.setState((st) => ({ ...st, busy: { ...st.busy, sending: false } }));
    }
  }

  async function retryAssistantReply({ userNodeId }: { userNodeId: Id }): Promise<void> {
    const s0 = store.getState();
    if (s0.workspace.status !== "open" || !ctx.threadStore || !ctx.workspaceStore) {
      store.setState((st) => ({
        ...st,
        banner: { type: "error", message: "请先打开工作区文件夹。" },
      }));
      return;
    }
    if (!s0.thread || !s0.currentThreadId) {
      store.setState((st) => ({
        ...st,
        banner: { type: "error", message: "请先新建或打开一个对话。" },
      }));
      return;
    }

    const providerId = s0.settings.provider;
    const apiKey = s0.settings.apiKeys?.[providerId] || "";
    const model = s0.settings.modelByProvider?.[providerId] || "";
    if (!apiKey) {
      store.setState((st) => ({
        ...st,
        banner: { type: "error", message: "请先在右侧“设置”中填写 API Key。" },
      }));
      return;
    }
    if (!model) {
      store.setState((st) => ({
        ...st,
        banner: { type: "error", message: "请先在右侧“设置”中选择一个模型。" },
      }));
      return;
    }

    const threadId = s0.currentThreadId;

    const userNode = await ensureNodeLoaded(userNodeId);
    if (!userNode) return;
    if (userNode.role !== "user") {
      store.setState((st) => ({
        ...st,
        banner: { type: "error", message: "只能对“用户节点”重新生成回答。" },
      }));
      return;
    }

    store.setState((st) => ({
      ...st,
      busy: { ...st.busy, sending: true },
      ui: { ...st.ui, editingNodeId: null },
      banner: null,
      focusNodeId: userNodeId,
    }));
    try {
      const contextRefs = userNode.contextRefs;
      const includedNodeIds = contextRefs?.includedNodeIds || [];
      const representation = contextRefs?.representation || {};

      // Build Gemini contents: context nodes (raw/summary) + the original user prompt
      const textBlocks: LlmTextBlock[] = [];
      for (const id of includedNodeIds) {
        if (!id) continue;
        const rep = representation?.[id] || { mode: "raw" as const };
        if (rep.mode === "summary" && rep.summaryNodeId) {
          // eslint-disable-next-line no-await-in-loop
          const summaryNode = await ensureNodeLoaded(rep.summaryNodeId);
          if (summaryNode?.content?.text) textBlocks.push({ role: summaryNode.role, text: summaryNode.content.text });
          continue;
        }
        // eslint-disable-next-line no-await-in-loop
        const n = await ensureNodeLoaded(id);
        if (n?.content?.text) textBlocks.push({ role: n.role, text: n.content.text });
      }
      textBlocks.push({ role: "user", text: userNode.content.text });

      const provider = getProvider(providerId);
      const replyText = await provider.generateText({
        apiKey,
        model,
        textBlocks,
        systemInstructionText:
          "你是一个在“树状分叉、可选上下文”的本地聊天工具里的助手。" +
          "请回答用户的最新问题；如果上下文不足，请先提出澄清问题。" +
          "请优先使用与用户输入一致的语言（默认中文）。",
        generationConfig: { temperature: 0.4 },
      });

      const assistantNodeId = newId();
      const createdAt = nowIso();
      const assistantNode: NodeFile = {
        schemaVersion: 1,
        id: assistantNodeId,
        threadId,
        parentId: userNodeId,
        role: "assistant",
        kind: "message",
        createdAt,
        updatedAt: createdAt,
        content: { mime: "text/markdown", text: replyText },
        attachments: [],
        labels: {},
        derivedFrom: { type: "node", sourceNodeIds: [userNodeId], method: "llm_retry" },
      };

      let nextThread = await ctx.threadStore.putNode(threadId, assistantNode);
      if (nextThread.mainHeadId === userNodeId) {
        nextThread = { ...nextThread, mainHeadId: assistantNodeId, updatedAt: nowIso() };
        await ctx.threadStore.saveThread(threadId, nextThread);
      }

      // Update manifest updatedAt too (best effort)
      const manifest = store.getState().manifest;
      if (manifest) {
        const nextManifest = {
          ...manifest,
          threads: (manifest.threads || []).map((t) =>
            t.id === threadId ? { ...t, updatedAt: nextThread.updatedAt } : t
          ),
        };
        await ctx.workspaceStore.saveManifest(nextManifest);
        store.setState((st) => ({ ...st, manifest: nextManifest }));
      }

      store.setState((st) => ({
        ...st,
        thread: nextThread,
        nodeCache: { ...st.nodeCache, [assistantNodeId]: assistantNode },
        focusNodeId: assistantNodeId,
        banner: { type: "info", message: "已重新生成回答。" },
      }));

      // Same UX as send: produce a ready-to-type draft under the newly generated answer.
      await createDraftUnder(assistantNodeId);
    } catch (err) {
      store.setState((st) => ({
        ...st,
        banner: { type: "error", message: String((err as Error)?.message || err) },
      }));
    } finally {
      store.setState((st) => ({ ...st, busy: { ...st.busy, sending: false } }));
    }
  }

  function toggleMultiSelect(): void {
    store.setState((s) => ({
      ...s,
      multiSelect: s.multiSelect.enabled ? { enabled: false, selectedNodeIds: [] } : { enabled: true, selectedNodeIds: [] },
    }));
  }

  function toggleNodeMultiSelect(nodeId: Id): void {
    store.setState((s) => {
      const set = new Set(s.multiSelect.selectedNodeIds || []);
      if (set.has(nodeId)) set.delete(nodeId);
      else set.add(nodeId);
      return { ...s, multiSelect: { ...s.multiSelect, selectedNodeIds: [...set] } };
    });
  }

  async function synthesizeSelected(): Promise<void> {
    const s = store.getState();
    if (!s.thread || !s.currentThreadId || !ctx.threadStore) return;
    const sourceNodeIds = s.multiSelect.selectedNodeIds || [];
    if (sourceNodeIds.length < 2) return;
    const providerId = s.settings.provider;
    const apiKey = s.settings.apiKeys?.[providerId] || "";
    const model = s.settings.modelByProvider?.[providerId] || "";

    if (!apiKey) {
      store.setState((st) => ({
        ...st,
        banner: { type: "error", message: "请先在右侧“设置”中填写 API Key。" },
      }));
      return;
    }
    if (!model) {
      store.setState((st) => ({
        ...st,
        banner: { type: "error", message: "请先在右侧“设置”中选择一个模型。" },
      }));
      return;
    }

    const key = synthesisKey(sourceNodeIds);
    const existing = s.thread.derivedIndex?.synthesisByKey?.[key];
    if (existing) {
      await ensureNodeLoaded(existing);
      await setMainHead(existing);
      store.setState((st) => ({ ...st, multiSelect: { enabled: false, selectedNodeIds: [] } }));
      return;
    }

    store.setState((st) => ({ ...st, busy: { ...st.busy, synthesizing: true }, banner: null }));
    try {
      const sourcesText: string[] = [];
      for (const id of sourceNodeIds) {
        // eslint-disable-next-line no-await-in-loop
        const n = await ensureNodeLoaded(id);
        if (!n?.content?.text) continue;
        sourcesText.push(`来源（${id}）\n${n.content.text}`);
      }

      const instruction =
        "请将下面多条来源综合成一条可复用的结论。" +
        "要求：结构清晰、简洁、避免重复；若来源之间有分歧，请明确权衡；尽量使用中文。";

      const provider = getProvider(providerId);
      const text = await provider.generateText({
        apiKey,
        model,
        textBlocks: [{ role: "user", text: `${instruction}\n\n---\n\n${sourcesText.join("\n\n---\n\n")}` }],
        generationConfig: { temperature: 0.35 },
      });

      const synthesisNodeId = newId();
      const createdAt = nowIso();
      const synthesisNode: NodeFile = {
        schemaVersion: 1,
        id: synthesisNodeId,
        threadId: s.currentThreadId,
        parentId: s.thread.mainHeadId,
        role: "assistant",
        kind: "synthesis",
        createdAt,
        updatedAt: createdAt,
        content: { mime: "text/markdown", text },
        attachments: [],
        labels: {},
        derivedFrom: { type: "node", sourceNodeIds: sortUnique(sourceNodeIds), method: "llm_merge" },
      };

      const nextThread1 = await ctx.threadStore.putNode(s.currentThreadId, synthesisNode);
      const nextThread: ThreadFile = {
        ...nextThread1,
        derivedIndex: {
          summaryBySource: { ...(nextThread1.derivedIndex?.summaryBySource || {}) },
          synthesisByKey: { ...(nextThread1.derivedIndex?.synthesisByKey || {}), [key]: synthesisNodeId },
        },
        mainHeadId: synthesisNodeId,
        updatedAt: nowIso(),
      };
      await ctx.threadStore.saveThread(s.currentThreadId, nextThread);

      store.setState((st) => ({
        ...st,
        thread: nextThread,
        nodeCache: { ...st.nodeCache, [synthesisNodeId]: synthesisNode },
        focusNodeId: synthesisNodeId,
        multiSelect: { enabled: false, selectedNodeIds: [] },
      }));
    } catch (err) {
      store.setState((st) => ({
        ...st,
        banner: { type: "error", message: String((err as Error)?.message || err) },
      }));
    } finally {
      store.setState((st) => ({ ...st, busy: { ...st.busy, synthesizing: false } }));
    }
  }

  async function openAttachment({ nodeId, attId }: { nodeId: Id; attId: Id }): Promise<void> {
    const s = store.getState();
    if (!nodeId || !s.currentThreadId || !ctx.attachmentStore) return;
    const node = await ensureNodeLoaded(nodeId);
    const att = node?.attachments?.find((a) => a.id === attId);
    if (!att) return;
    try {
      const file = await ctx.attachmentStore.openBlob(att.blob);
      const url = ctx.attachmentStore.toObjectUrl(file);
      window.open(url, "_blank", "noopener,noreferrer");
      // Let the browser load it; revoke later.
      setTimeout(() => ctx.attachmentStore?.revokeObjectUrl(url), 60_000);
    } catch (err) {
      store.setState((st) => ({
        ...st,
        banner: { type: "error", message: String((err as Error)?.message || err) },
      }));
    }
  }

  async function rebuildIndex(): Promise<void> {
    const s = store.getState();
    if (!s.currentThreadId || !ctx.threadStore) return;
    cleanupObjectUrls(s.nodeCache);
    const threadJson = await ctx.threadStore.rebuildThreadIndex(s.currentThreadId);
    store.setState((st) => ({ ...st, thread: threadJson, nodeCache: {}, nodeErrors: {} }));
  }

  async function init(): Promise<void> {
    await loadSettings();
    const s = store.getState();
    const pid = s.settings.provider;
    const apiKey = s.settings.apiKeys?.[pid] || "";
    if (apiKey) void refreshModels({ providerId: pid });
    await tryAutoOpenWorkspace();
  }

  return {
    init,
    openWorkspace,
    createThread,
    renameThread,
    openThread,
    refreshManifestAndLabels,

    selectNode,
    startEditingNode,
    stopEditingNode,
    toggleSideCollapsed,
    setMainHead,

    setPromoteToMainline,

    createDraftUnder,
    rewriteUserNode,
    saveUserNodeText,
    addFilesToNode,
    deleteNode,
    sendUserNode,

    toggleMultiSelect,
    toggleNodeMultiSelect,
    synthesizeSelected,

    addNodeToContext,
    removeNodeFromContext,
    resetContextToMainline,
    setContextBaseIncluded,
    setContextRepMode,
    ensureSummaryFor,
    setNodeContextIncluded,

    addLabelDefinition,
    setNodeLabel,

    saveSettings,
    refreshModels,
    reconnectModel,
    clearApiKey,

    openAttachment,
    rebuildIndex,

    retryAssistantReply,
  };
}
