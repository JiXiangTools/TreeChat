import { createStore } from "./app/store.js";
import { initialState } from "./app/initialState.js";
import { createController } from "./app/controller.js";
import { clear } from "./ui/dom.js";
import { renderApp } from "./ui/renderApp.js";

const root = document.getElementById("app") as HTMLElement;
if (!root) throw new Error("Missing #app");

const store = createStore(initialState());
const controller = createController(store);
let lastSettingsProvider = store.getState().settings.provider;
let lastSettingsApiKey = store.getState().settings.apiKeys?.[lastSettingsProvider] || "";
let lastSettingsModel = store.getState().settings.modelByProvider?.[lastSettingsProvider] || "";
let lastRenderThreadId = store.getState().currentThreadId || "";
let lastFocusNodeId = store.getState().focusNodeId || "";
let lastEditorNodeId = "";

function snapshotFormState(): {
  nodeEditor?: { nodeId: string; value: string; selectionStart: number | null; selectionEnd: number | null };
  settings?: { provider: string; apiKey: string; model: string };
  scroll?: { graph?: { left: number; top: number }; side?: { top: number } };
  newLabel: { key: string; name: string; type: string; options: string };
} {
  const snap: {
    nodeEditor?: { nodeId: string; value: string; selectionStart: number | null; selectionEnd: number | null };
    settings?: { provider: string; apiKey: string; model: string };
    scroll?: { graph?: { left: number; top: number }; side?: { top: number } };
    newLabel: { key: string; name: string; type: string; options: string };
  } = { newLabel: { key: "", name: "", type: "boolean", options: "" } };

  const editor = root.querySelector<HTMLTextAreaElement>('[data-action="node-editor-text"]');
  const editorNodeId = editor?.dataset?.node || "";
  if (editor && editorNodeId) {
    snap.nodeEditor = {
      nodeId: editorNodeId,
      value: editor.value,
      selectionStart: editor.selectionStart,
      selectionEnd: editor.selectionEnd,
    };
  }
  const provider = root.querySelector<HTMLSelectElement>('[data-action="settings-provider"]');
  const apiKey = root.querySelector<HTMLInputElement>('[data-action="settings-api-key"]');
  const model = root.querySelector<HTMLInputElement | HTMLSelectElement>('[data-action="settings-model"]');
  if (provider || apiKey || model) {
    snap.settings = {
      provider: provider?.value ?? "",
      apiKey: apiKey?.value ?? "",
      model: model?.value ?? "",
    };
  }
  const newLabelKey = root.querySelector<HTMLInputElement>('[data-action="new-label-key"]');
  const newLabelName = root.querySelector<HTMLInputElement>('[data-action="new-label-name"]');
  const newLabelType = root.querySelector<HTMLSelectElement>('[data-action="new-label-type"]');
  const newLabelOptions = root.querySelector<HTMLInputElement>('[data-action="new-label-options"]');
  snap.newLabel = {
    key: newLabelKey?.value ?? "",
    name: newLabelName?.value ?? "",
    type: newLabelType?.value ?? "boolean",
    options: newLabelOptions?.value ?? "",
  };

  const graph = root.querySelector<HTMLElement>(".graphViewport");
  const side = root.querySelector<HTMLElement>(".panel.side .panelBody");
  const currentThreadId = store.getState().currentThreadId || "";
  const sameThread = currentThreadId === lastRenderThreadId;
  if ((graph || side) && sameThread) {
    snap.scroll = {
      ...(graph ? { graph: { left: graph.scrollLeft, top: graph.scrollTop } } : {}),
      ...(side ? { side: { top: side.scrollTop } } : {}),
    };
  }
  return snap;
}

function restoreFormState(snap: ReturnType<typeof snapshotFormState>): void {
  if (!snap) return;
  const editor = root.querySelector<HTMLTextAreaElement>('[data-action="node-editor-text"]');
  const editorNodeId = editor?.dataset?.node || "";
  if (editor && snap.nodeEditor && editorNodeId === snap.nodeEditor.nodeId) {
    editor.value = snap.nodeEditor.value ?? editor.value;
    try {
      editor.selectionStart = snap.nodeEditor.selectionStart ?? editor.selectionStart;
      editor.selectionEnd = snap.nodeEditor.selectionEnd ?? editor.selectionEnd;
    } catch {
      // ignore
    }
  }

  const providerEl = root.querySelector<HTMLSelectElement>('[data-action="settings-provider"]');
  const apiKey = root.querySelector<HTMLInputElement>('[data-action="settings-api-key"]');
  const model = root.querySelector<HTMLInputElement | HTMLSelectElement>('[data-action="settings-model"]');
  if (providerEl && snap.settings) {
    const state = store.getState();
    const intended = state.settings.provider || "gemini";
    const stateChanged = intended !== lastSettingsProvider;
    providerEl.value = stateChanged ? intended : snap.settings.provider ?? providerEl.value;
  }
  if (apiKey && snap.settings) {
    const state = store.getState();
    const providerId = state.settings.provider;
    const intended = state.settings.apiKeys?.[providerId] || "";
    const stateChanged = providerId !== lastSettingsProvider || intended !== lastSettingsApiKey;
    apiKey.value = stateChanged ? intended : snap.settings.apiKey ?? apiKey.value;
  }
  if (model && snap.settings) {
    const state = store.getState();
    const providerId = state.settings.provider;
    const intended = state.settings.modelByProvider?.[providerId] || "";
    const stateChanged = providerId !== lastSettingsProvider || intended !== lastSettingsModel;
    model.value = stateChanged ? intended : snap.settings.model ?? model.value;
  }

  // Update "last" snapshots to detect when state changes should override the DOM snapshot.
  {
    const state = store.getState();
    lastSettingsProvider = state.settings.provider;
    lastSettingsApiKey = state.settings.apiKeys?.[lastSettingsProvider] || "";
    lastSettingsModel = state.settings.modelByProvider?.[lastSettingsProvider] || "";
  }

  const newLabelKey = root.querySelector<HTMLInputElement>('[data-action="new-label-key"]');
  const newLabelName = root.querySelector<HTMLInputElement>('[data-action="new-label-name"]');
  const newLabelType = root.querySelector<HTMLSelectElement>('[data-action="new-label-type"]');
  const newLabelOptions = root.querySelector<HTMLInputElement>('[data-action="new-label-options"]');
  if (newLabelKey) newLabelKey.value = snap.newLabel?.key ?? "";
  if (newLabelName) newLabelName.value = snap.newLabel?.name ?? "";
  if (newLabelType) newLabelType.value = snap.newLabel?.type ?? "boolean";
  if (newLabelOptions) newLabelOptions.value = snap.newLabel?.options ?? "";

  const graph = root.querySelector<HTMLElement>(".graphViewport");
  if (graph && snap.scroll?.graph) {
    graph.scrollLeft = snap.scroll.graph.left;
    graph.scrollTop = snap.scroll.graph.top;
  }
  const side = root.querySelector<HTMLElement>(".panel.side .panelBody");
  if (side && snap.scroll?.side) {
    side.scrollTop = snap.scroll.side.top;
  }
}

function render(): void {
  const snap = snapshotFormState();
  clear(root);
  const nodes = renderApp(store.getState());
  for (const n of nodes) root.append(n);
  restoreFormState(snap);
  root.classList.toggle("sideCollapsed", Boolean(store.getState().ui.sideCollapsed));

  // If focus moved, try to reveal the focused node in the graph (but don't fight the user if it's already visible).
  const focusId = store.getState().focusNodeId || "";
  if (focusId && focusId !== lastFocusNodeId) {
    const nodeEl = root.querySelector<HTMLElement>(`[data-action="select-node"][data-node="${focusId}"]`);
    const viewport = root.querySelector<HTMLElement>(".graphViewport");
    if (nodeEl && viewport) {
      const v = viewport.getBoundingClientRect();
      const n = nodeEl.getBoundingClientRect();
      const margin = 80;
      const visible =
        n.left >= v.left + margin &&
        n.right <= v.right - margin &&
        n.top >= v.top + margin &&
        n.bottom <= v.bottom - margin;
      if (!visible) {
        nodeEl.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
      }
    }
    lastFocusNodeId = focusId;
  }

  // Quality-of-life: when an editor appears (new draft or entering edit mode), focus it once.
  const editor = root.querySelector<HTMLTextAreaElement>('[data-action="node-editor-text"]');
  const editorNodeId = editor?.dataset?.node || "";
  if (editor && editorNodeId && editorNodeId !== lastEditorNodeId) {
    try {
      editor.focus({ preventScroll: true } as FocusOptions);
      editor.selectionStart = editor.selectionEnd = editor.value.length;
    } catch {
      // ignore
    }
    lastEditorNodeId = editorNodeId;
  }
  if (!editorNodeId) lastEditorNodeId = "";

  // Track which thread the DOM currently represents (used to avoid restoring scroll across thread switches).
  lastRenderThreadId = store.getState().currentThreadId || "";
}

store.subscribe(render);
render();

function closestActionEl(rawTarget: EventTarget | null): HTMLElement | null {
  // Some browsers/events can report a non-Element target (e.g. Text).
  // Make the delegated handler resilient so clicks on button text still work.
  const t = rawTarget;
  const elTarget = t instanceof Element ? t : (t as Node | null)?.parentElement;
  return (elTarget?.closest?.("[data-action]") as HTMLElement | null) || null;
}

async function flushActiveDraftEditor(): Promise<void> {
  // Persist the currently visible draft text before actions that may re-render/navigate.
  const editor = root.querySelector<HTMLTextAreaElement>('[data-action="node-editor-text"]');
  const nodeId = editor?.dataset?.node || "";
  if (!editor || !nodeId) return;
  try {
    await controller.saveUserNodeText({ nodeId, text: editor.value });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(err);
  }
}

const editorSaveTimers = new Map<string, number>();

function scheduleEditorSave({ nodeId, text }: { nodeId: string; text: string }): void {
  if (!nodeId) return;
  const prev = editorSaveTimers.get(nodeId);
  if (prev) window.clearTimeout(prev);
  const t = window.setTimeout(() => {
    editorSaveTimers.delete(nodeId);
    void controller.saveUserNodeText({ nodeId, text }).catch((err) => {
      // eslint-disable-next-line no-console
      console.error(err);
    });
  }, 380);
  editorSaveTimers.set(nodeId, t);
}

root.addEventListener("click", async (e) => {
  // Let normal links behave like links (open in a new tab) instead of being intercepted
  // by the node-level delegated click handler.
  {
    const t = e.target;
    const elTarget = t instanceof Element ? t : (t as Node | null)?.parentElement;
    const a = elTarget?.closest?.("a") as HTMLAnchorElement | null;
    if (a && !a.dataset.action) return;
  }

  const actionEl = closestActionEl(e.target);
  if (!actionEl) return;
  const action = actionEl.dataset.action;

  try {
    // Persist draft text only when the user is navigating away / triggering model calls.
    // Avoid awaiting here for actions that rely on a fresh user-activation (folder picker, window.open, etc).
    if (
      action === "select-node" ||
      action === "set-main-head" ||
      action === "create-draft" ||
      action === "retry-assistant" ||
      action === "toggle-edit" ||
      action === "delete-node"
    ) {
      await flushActiveDraftEditor();
    }

    switch (action) {
      case "open-workspace":
        e.preventDefault();
        await controller.openWorkspace();
        break;
      case "create-thread":
        e.preventDefault();
        await controller.createThread();
        break;
      case "select-thread":
        e.preventDefault();
        await controller.openThread(actionEl.dataset.thread as string);
        break;
      case "rename-thread": {
        e.preventDefault();
        const threadId = actionEl.dataset.thread as string;
        const currentTitle = store.getState().manifest?.threads?.find((t) => t.id === threadId)?.title || "";
        const next = window.prompt("重命名对话：", currentTitle);
        if (next == null) return;
        await controller.renameThread({ threadId, title: next });
        break;
      }
      case "select-node":
        e.preventDefault();
        await controller.selectNode(actionEl.dataset.node as string);
        break;
      case "focus-node":
        e.preventDefault();
        await controller.selectNode(actionEl.dataset.node as string);
        break;
      case "set-main-head":
        e.preventDefault();
        await controller.setMainHead(actionEl.dataset.node as string);
        break;
      case "create-draft":
        e.preventDefault();
        await controller.createDraftUnder(actionEl.dataset.node as string);
        break;
      case "toggle-edit": {
        e.preventDefault();
        const nodeId = actionEl.dataset.node as string;
        const s = store.getState();
        if (s.ui.editingNodeId === nodeId) controller.stopEditingNode();
        else await controller.startEditingNode(nodeId);
        break;
      }
      case "add-to-context":
        e.preventDefault();
        controller.addNodeToContext(actionEl.dataset.node as string);
        break;
      case "context-remove":
        e.preventDefault();
        controller.removeNodeFromContext(actionEl.dataset.node as string);
        break;
      case "context-reset":
        e.preventDefault();
        controller.resetContextToMainline();
        break;
      case "ensure-summary":
      case "summarize-node":
        e.preventDefault();
        await controller.ensureSummaryFor(actionEl.dataset.node as string);
        break;
      case "toggle-multiselect":
        e.preventDefault();
        controller.toggleMultiSelect();
        break;
      case "toggle-node-multiselect":
        // Let checkbox toggle itself; we only record the selection.
        controller.toggleNodeMultiSelect(actionEl.dataset.node as string);
        break;
      case "synthesize-selected":
        e.preventDefault();
        await controller.synthesizeSelected();
        break;
      case "rebuild-index":
        e.preventDefault();
        await controller.rebuildIndex();
        break;
      case "send-user-node": {
        e.preventDefault();
        const nodeId = actionEl.dataset.node as string;
        const textarea = root.querySelector<HTMLTextAreaElement>(`[data-action="node-editor-text"][data-node="${nodeId}"]`);
        const text = textarea?.value ?? "";
        await controller.sendUserNode({ userNodeId: nodeId, text });
        break;
      }
      case "settings-save": {
        e.preventDefault();
        const provider = root.querySelector<HTMLSelectElement>('[data-action="settings-provider"]')?.value ?? "";
        const apiKey = root.querySelector<HTMLInputElement>('[data-action="settings-api-key"]')?.value ?? "";
        const model =
          root.querySelector<HTMLInputElement | HTMLSelectElement>('[data-action="settings-model"]')?.value ?? "";
        await controller.saveSettings({ provider, apiKey, model });
        break;
      }
      case "settings-refresh-models":
        e.preventDefault();
        await controller.refreshModels();
        break;
      case "reconnect-model":
        e.preventDefault();
        await controller.reconnectModel();
        break;
      case "toggle-side":
        e.preventDefault();
        controller.toggleSideCollapsed();
        break;
      case "settings-clear":
        e.preventDefault();
        await controller.clearApiKey();
        break;
      case "retry-assistant": {
        e.preventDefault();
        const nodeId = actionEl.dataset.node as string;
        if (!nodeId) return;
        await controller.retryAssistantReply({ userNodeId: nodeId });
        break;
      }
      case "delete-node": {
        e.preventDefault();
        const nodeId = actionEl.dataset.node as string;
        if (!nodeId) return;
        const ok = window.confirm("确定要删除该节点及其所有子节点吗？此操作不可撤销。");
        if (!ok) return;
        await controller.deleteNode({ nodeId });
        break;
      }
      case "prompt-add-label-def": {
        e.preventDefault();
        const key = (window.prompt("标签 key（如 priority）") || "").trim();
        if (!key) return;
        const name = (window.prompt("显示名（可留空）") || "").trim();
        const typeRaw = (window.prompt("类型：boolean 或 enum", "boolean") || "boolean").trim();
        const type = (typeRaw === "enum" ? "enum" : "boolean") as "boolean" | "enum";
        const options =
          type === "enum"
            ? (window.prompt("枚举选项（逗号分隔）", "") || "")
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean)
            : [];
        await controller.addLabelDefinition({ key, name: name || key, type, options });
        break;
      }
      case "add-label-def": {
        e.preventDefault();
        const key = (root.querySelector<HTMLInputElement>('[data-action="new-label-key"]')?.value ?? "").trim();
        const name = (root.querySelector<HTMLInputElement>('[data-action="new-label-name"]')?.value ?? "").trim();
        const type = root.querySelector<HTMLSelectElement>('[data-action="new-label-type"]')?.value ?? "boolean";
        const opts = (root.querySelector<HTMLInputElement>('[data-action="new-label-options"]')?.value ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        if (!key) return;
        await controller.addLabelDefinition({ key, name, type: type as "boolean" | "enum", options: type === "enum" ? opts : [] });
        // Clear form fields
        const keyEl = root.querySelector<HTMLInputElement>('[data-action="new-label-key"]');
        const nameEl = root.querySelector<HTMLInputElement>('[data-action="new-label-name"]');
        const optEl = root.querySelector<HTMLInputElement>('[data-action="new-label-options"]');
        if (keyEl) keyEl.value = "";
        if (nameEl) nameEl.value = "";
        if (optEl) optEl.value = "";
        break;
      }
      case "open-attachment": {
        e.preventDefault();
        const attId = actionEl.dataset.att as string;
        const nodeId =
          (actionEl.dataset.node as string | undefined) ||
          ((actionEl.closest(".bubble") as HTMLElement | null)?.dataset?.node as string | undefined) ||
          ((actionEl.closest("[data-node]") as HTMLElement | null)?.dataset?.node as string | undefined) ||
          (store.getState().focusNodeId || undefined);
        if (!nodeId) return;
        await controller.openAttachment({ nodeId, attId });
        break;
      }
      default:
        break;
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(err);
  }
});

root.addEventListener("dblclick", async (e) => {
  const target = e.target;
  // Avoid accidental mainline changes when double-clicking form controls.
  const tag = (target instanceof HTMLElement ? target : (target as Node | null)?.parentElement)?.tagName || "";
  if (tag === "INPUT" || tag === "BUTTON" || tag === "SELECT" || tag === "TEXTAREA") return;
  const elTarget = target instanceof Element ? target : (target as Node | null)?.parentElement;
  const nodeEl = elTarget?.closest?.('[data-action="select-node"]') as HTMLElement | null;
  const nodeId = nodeEl?.dataset?.node;
  if (!nodeId) return;
  try {
    await controller.setMainHead(nodeId);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(err);
  }
});

root.addEventListener("input", (e) => {
  const actionEl = closestActionEl(e.target);
  if (!actionEl) return;
  const action = actionEl.dataset.action;
  try {
    switch (action) {
      case "settings-api-key": {
        const input = e.target as HTMLInputElement;
        void controller.saveSettings({ apiKey: input.value }, { silent: true, refreshModels: false });
        break;
      }
      case "settings-model": {
        const el = e.target as HTMLInputElement | HTMLSelectElement;
        void controller.saveSettings({ model: el.value }, { silent: true, refreshModels: false });
        break;
      }
      case "node-editor-text": {
        const textarea = e.target as HTMLTextAreaElement;
        const nodeId = actionEl.dataset.node as string;
        if (!nodeId) return;
        scheduleEditorSave({ nodeId, text: textarea.value });
        break;
      }
      default:
        break;
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(err);
  }
});

root.addEventListener("change", async (e) => {
  const actionEl = closestActionEl(e.target);
  if (!actionEl) return;
  const action = actionEl.dataset.action;
  try {
    switch (action) {
      case "thread-picker": {
        const sel = e.target as HTMLSelectElement;
        const threadId = sel.value || "";
        if (!threadId) return;
        await flushActiveDraftEditor();
        await controller.openThread(threadId);
        break;
      }
      case "settings-provider": {
        const sel = e.target as HTMLSelectElement;
        await controller.saveSettings({ provider: sel.value }, { silent: true, refreshModels: true });
        break;
      }
      case "settings-api-key": {
        const input = e.target as HTMLInputElement;
        await controller.saveSettings({ apiKey: input.value }, { silent: true, refreshModels: true });
        break;
      }
      case "settings-model": {
        const el = e.target as HTMLInputElement | HTMLSelectElement;
        await controller.saveSettings({ model: el.value }, { silent: true, refreshModels: false });
        break;
      }
      case "ui-promote-toggle": {
        const input = e.target as HTMLInputElement;
        controller.setPromoteToMainline(Boolean(input.checked));
        break;
      }
      case "node-add-files": {
        const input = e.target as HTMLInputElement;
        const files = input.files;
        const nodeId = actionEl.dataset.node as string;
        if (files?.length && nodeId) await controller.addFilesToNode({ nodeId, files });
        // Reset input so selecting same file again triggers change
        input.value = "";
        break;
      }
      case "node-editor-text": {
        const textarea = e.target as HTMLTextAreaElement;
        const nodeId = actionEl.dataset.node as string;
        if (!nodeId) return;
        await controller.saveUserNodeText({ nodeId, text: textarea.value });
        break;
      }
      case "node-context-toggle": {
        const nodeId = actionEl.dataset.node as string;
        const input = e.target as HTMLInputElement;
        const included = Boolean(input.checked);
        controller.setNodeContextIncluded({ nodeId, included });
        break;
      }
      case "context-set-rep": {
        const nodeId = actionEl.dataset.node as string;
        const sel = e.target as HTMLSelectElement;
        const mode = sel.value as "raw" | "summary";
        controller.setContextRepMode({ nodeId, mode });
        break;
      }
      case "context-toggle-base": {
        const nodeId = actionEl.dataset.node as string;
        const input = e.target as HTMLInputElement;
        const included = Boolean(input.checked);
        controller.setContextBaseIncluded({ nodeId, included });
        break;
      }
      case "set-node-label": {
        const nodeId = actionEl.dataset.node as string;
        if (!nodeId) return;
        const key = actionEl.dataset.key as string;
        const def = (store.getState().labels?.labels || []).find((l) => l.key === key);
        let value: boolean | string | number | null = null;
        if (def?.type === "boolean") value = Boolean((e.target as HTMLInputElement).checked);
        else if (def?.type === "enum") value = (e.target as HTMLSelectElement).value || null;
        else value = (e.target as HTMLInputElement).value || null;
        await controller.setNodeLabel({ nodeId, key, value });
        break;
      }
      default:
        break;
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(err);
  }
});

root.addEventListener("dragover", (e) => {
  const t = e.target;
  const elTarget = t instanceof Element ? t : (t as Node | null)?.parentElement;
  const zone = elTarget?.closest?.('[data-dropzone="node"]');
  if (!zone) return;
  e.preventDefault();
});

root.addEventListener("drop", (e) => {
  const t = e.target;
  const elTarget = t instanceof Element ? t : (t as Node | null)?.parentElement;
  const zone = elTarget?.closest?.('[data-dropzone="node"]') as HTMLElement | null;
  if (!zone) return;
  e.preventDefault();
  const files = e.dataTransfer?.files;
  const nodeId = zone?.dataset?.node || "";
  if (files?.length && nodeId) void controller.addFilesToNode({ nodeId, files });
});

controller.init().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
});
