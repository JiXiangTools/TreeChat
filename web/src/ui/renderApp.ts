import { el } from "./dom.js";
import { formatIso } from "../domain/time.js";
import { clampText, formatBytes, previewFromMarkdown } from "../domain/text.js";
import { buildChildrenByParent, pathToRoot } from "../domain/tree.js";
import { resolveContext } from "../domain/context.js";
import { renderMarkdownLite } from "./markdownLite.js";
import { listProviders } from "../llm/providers.js";
import type { AppState } from "../app/state.js";
import type { Id, LabelDefinition, LabelValue, NodeAttachment, NodeFile, ThreadIndexEntry } from "../domain/types.js";

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {}
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

function panel(title: string, body: Node, { className }: { className?: string } = {}): HTMLElement {
  return el(
    "section",
    { class: `panel ${className || ""}`.trim() },
    el("div", { class: "panelHeader" }, el("h2", {}, title)),
    el("div", { class: "panelBody" }, body)
  );
}

function bannerView(banner: AppState["banner"]): HTMLElement | null {
  if (!banner) return null;
  const bg =
    banner.type === "error"
      ? "rgba(180,35,24,.10)"
      : banner.type === "info"
        ? "rgba(27,127,90,.10)"
        : "rgba(21,21,21,.06)";
  const border =
    banner.type === "error"
      ? "rgba(180,35,24,.20)"
      : banner.type === "info"
        ? "rgba(27,127,90,.20)"
        : "rgba(21,21,21,.12)";
  return el(
    "div",
    {
      class: "banner",
      style: {
        padding: "10px 12px",
        borderRadius: "14px",
        border: `1px solid ${border}`,
        background: bg,
        fontFamily: "var(--sans)",
      },
    },
    banner.message
  );
}

function topBarView(state: AppState): HTMLElement {
  const threads = state.manifest?.threads || [];
  const workspaceOpen = state.workspace.status === "open";
  const currentThreadId = state.currentThreadId || "";
  const bannerEl = bannerView(state.banner);

  const threadPicker = el(
    "select",
    {
      dataset: { action: "thread-picker" },
      disabled: workspaceOpen && threads.length ? null : "disabled",
      style: { width: "min(460px, 48vw)" },
    },
    ...(threads.length
      ? threads.map((t) =>
          el("option", { value: t.id, selected: t.id === currentThreadId ? "selected" : null }, t.title || "未命名对话")
        )
      : [el("option", { value: "", selected: "selected" }, workspaceOpen ? "暂无对话" : "请先打开工作区")])
  );

  const reconnectBtn = el(
    "button",
    { dataset: { action: "reconnect-model" } },
    "重新连接模型"
  );

  const toggleSideBtn = el(
    "button",
    { dataset: { action: "toggle-side" } },
    state.ui.sideCollapsed ? "展开工具栏" : "收起工具栏"
  );

  const modelPillText = (() => {
    const pid = state.settings.provider;
    const model = state.settings.modelByProvider?.[pid] || "";
    if (!pid) return "";
    const providerName = listProviders().find((p) => p.id === pid)?.displayName || pid;
    return model ? `${providerName} • ${model}` : providerName;
  })();

  const modelPill = modelPillText
    ? el("span", { class: "pill", style: { maxWidth: "320px" } }, clampText(modelPillText, 46))
    : null;

  return el(
    "header",
    { class: "topbar" },
    el(
      "div",
      { class: "rowWrap" },
      el("div", { class: "brand" }, "树状对话"),
      el("span", { class: "spacer" }),
      el(
        "button",
        { dataset: { action: "open-workspace" }, class: "primary" },
        workspaceOpen ? "工作区已打开" : "打开工作区文件夹"
      ),
      threadPicker,
      el("button", { dataset: { action: "create-thread" }, disabled: workspaceOpen ? null : "disabled" }, "新建对话"),
      reconnectBtn,
      toggleSideBtn,
      modelPill
    ),
    bannerEl ? el("div", { style: { marginTop: "10px" } }, bannerEl) : null
  );
}

function roleBadgeText(meta: ThreadIndexEntry | undefined, { isRoot }: { isRoot: boolean }): string {
  if (isRoot) return "根";
  const role = meta?.role || "system";
  const kind = meta?.kind || "message";
  if (role === "user") return "我";
  if (role === "assistant") {
    if (kind === "summary") return "摘要";
    if (kind === "synthesis") return "合并";
    return "助手";
  }
  return "系统";
}

type GraphLayout = {
  pos: Record<Id, { x: number; y: number; depth: number; leafX: number }>;
  width: number;
  height: number;
};

const GRAPH = {
  // The canvas uses a fixed *cell* width (to keep edges/layout stable) but allows nodes
  // to render in two visual densities:
  // - expanded: the current working line (root -> working head) is large and readable
  // - compact: other branches are small, but still clickable
  cellW: 460,
  nodeWCompact: 220,
  nodeWExpanded: 460,
  nodeWEdit: 460,

  nodeHCompact: 56,
  nodeHExpanded: 200,
  nodeHSelected: 360,
  nodeHEdit: 440,
  gapX: 22,
  gapY: 22,
  pad: 16,
} as const;

function clampNum(n: number, min: number, max: number): number {
  if (Number.isNaN(n)) return min;
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

function estimateWrappedLines(
  text: string,
  { charsPerLine, maxLines }: { charsPerLine: number; maxLines: number }
): number {
  const clean = String(text || "").trim();
  if (!clean) return 1;
  const parts = clean.split(/\r?\n+/);
  let lines = 0;
  for (const p of parts) {
    const len = p.trim().length;
    lines += Math.max(1, Math.ceil(len / Math.max(10, charsPerLine)));
    if (lines >= maxLines) return maxLines;
  }
  return Math.min(maxLines, lines);
}

function layoutGraph(
  nodeIndex: Record<Id, ThreadIndexEntry>,
  rootIds: Id[],
  { heightForNode, spinePath }: { heightForNode?: (id: Id) => number; spinePath?: Id[] } = {}
): GraphLayout {
  const childrenByParent = buildChildrenByParent(nodeIndex);
  const out = new Map<Id, { leafX: number; depth: number }>();
  let nextLeaf = 0;

  const spine = (spinePath || []).filter(Boolean);
  const spineSet = new Set<Id>(spine);
  const spineChild = new Map<Id, Id>();
  for (let i = 0; i < spine.length - 1; i += 1) {
    const a = spine[i];
    const b = spine[i + 1];
    if (a && b) spineChild.set(a, b);
  }

  let nextLeft = -1;
  let nextRight = 1;
  function allocLeafX(side: -1 | 0 | 1): number {
    // When there's no spine, keep the original "left-to-right" leaf indexing
    // so the tree layout stays stable and width math remains correct.
    if (!spine.length) {
      const x = nextLeaf;
      nextLeaf += 1;
      return x;
    }
    if (side < 0) {
      const x = nextLeft;
      nextLeft -= 1;
      return x;
    }
    if (side > 0) {
      const x = nextRight;
      nextRight += 1;
      return x;
    }
    const x = nextLeaf;
    nextLeaf += 1;
    return x;
  }

  function computeLeafX(nodeId: Id, depth: number, stack: Set<Id>, side: -1 | 0 | 1): number {
    const existing = out.get(nodeId);
    if (existing) return existing.leafX;
    if (stack.has(nodeId)) {
      // Cycle guard: place as a leaf.
      const leafX = spineSet.has(nodeId) ? 0 : allocLeafX(side);
      out.set(nodeId, { leafX, depth });
      return leafX;
    }

    stack.add(nodeId);
    const kids = childrenByParent.get(nodeId) || [];
    if (!kids.length) {
      const leafX = spineSet.has(nodeId) ? 0 : allocLeafX(side);
      out.set(nodeId, { leafX, depth });
      stack.delete(nodeId);
      return leafX;
    }

    if (spine.length && spineSet.has(nodeId)) {
      const spineKid = spineChild.get(nodeId) || null;
      const sideKids = kids.filter((k) => k && k !== spineKid);
      // Keep the mainline (spine) in the center; place all side branches to the right.
      // Ordering matters for edge readability: allocate deeper spine branches first (closer to the spine),
      // then higher-level branches later (further to the right) to reduce line crossings.
      if (spineKid) computeLeafX(spineKid, depth + 1, stack, 0);
      for (const kid of sideKids) {
        if (!kid) continue;
        computeLeafX(kid, depth + 1, stack, 1);
      }

      const leafX = 0;
      out.set(nodeId, { leafX, depth });
      stack.delete(nodeId);
      return leafX;
    }

    const childXs: number[] = [];
    for (const k of kids) childXs.push(computeLeafX(k, depth + 1, stack, side));
    const leafX = childXs.reduce((a, b) => a + b, 0) / childXs.length;
    out.set(nodeId, { leafX, depth });
    stack.delete(nodeId);
    return leafX;
  }

  const roots = (rootIds || []).filter(Boolean);
  for (const r of roots) computeLeafX(r, 0, new Set<Id>(), spineSet.has(r) ? 0 : 1);

  // Include orphan nodes (corrupt indexes) so the user can still see and repair them.
  for (const id of Object.keys(nodeIndex || {}) as Id[]) {
    if (out.has(id)) continue;
    computeLeafX(id, 0, new Set<Id>(), 1);
  }

  const heightOf = heightForNode || (() => GRAPH.nodeHCompact);

  // Row heights: max node height for each depth row, so the canvas never overlaps nodes.
  const rowHeights: number[] = [];
  let maxDepth = 0;
  let minLeafX = 0;
  let maxLeafX = 0;
  for (const [id, p] of out.entries()) {
    const d = p.depth;
    maxDepth = Math.max(maxDepth, d);
    minLeafX = Math.min(minLeafX, p.leafX);
    maxLeafX = Math.max(maxLeafX, p.leafX);
    const h = Math.max(1, Number(heightOf(id)) || GRAPH.nodeHCompact);
    rowHeights[d] = Math.max(rowHeights[d] || 0, h);
  }
  for (let d = 0; d <= maxDepth; d += 1) rowHeights[d] = rowHeights[d] || GRAPH.nodeHCompact;

  const yByDepth: number[] = [];
  {
    let y = GRAPH.pad;
    for (let d = 0; d <= maxDepth; d += 1) {
      yByDepth[d] = y;
      y += (rowHeights[d] ?? GRAPH.nodeHCompact) + GRAPH.gapY;
    }
  }

  const pos: Record<Id, { x: number; y: number; depth: number; leafX: number }> = {};
  const stepX = GRAPH.cellW + GRAPH.gapX;
  // Anchor layout so existing nodes don't shift when new branches appear.
  // (We center the mainline visually via a scroll-gutter, not by changing coordinates.)
  const shift = Math.max(0, -minLeafX);
  for (const [id, p] of out.entries()) {
    const x = GRAPH.pad + (p.leafX + shift) * stepX;
    const y = yByDepth[p.depth] ?? GRAPH.pad;
    pos[id] = { x, y, depth: p.depth, leafX: p.leafX };
  }

  const height =
    (yByDepth[maxDepth] ?? GRAPH.pad) + (rowHeights[maxDepth] ?? GRAPH.nodeHCompact) + GRAPH.pad;
  const width = 2 * GRAPH.pad + (maxLeafX - minLeafX) * stepX + GRAPH.cellW;
  return { pos, width, height };
}

function graphView(state: AppState): HTMLElement {
  const t = state.thread;
  if (!t) {
    return el(
      "div",
      { class: "graphEmpty" },
      el("div", { class: "hint" }, "打开工作区后，新建或选择一个对话即可开始。"),
      el("div", { class: "hint" }, "提示：点击节点 → 分支（创建草稿）→ 在草稿节点里输入 → 发送。发送成功后会自动生成下一条草稿。")
    );
  }

  const idx = t.nodeIndex || {};
  const childrenByParent = buildChildrenByParent(idx);

  const rootsFromIndex = childrenByParent.get(null) || [];
  const roots = [
    ...(t.rootNodeId ? [t.rootNodeId] : []),
    ...rootsFromIndex.filter((id) => id !== t.rootNodeId),
  ];

  // Working line:
  // - The mainline stays expanded and visually centered.
  // - The currently focused path is highlighted, but doesn't re-layout the whole canvas.
  const focusId = state.focusNodeId || t.mainHeadId;

  function latestAssistantChildId(userNodeId: Id): Id | null {
    const kids = childrenByParent.get(userNodeId) || [];
    for (let i = kids.length - 1; i >= 0; i -= 1) {
      const cid = kids[i];
      if (!cid) continue;
      const m = idx[cid];
      if (m?.role === "assistant" && m?.kind === "message") return cid;
    }
    return null;
  }

  const workingHeadId: Id | null = (() => {
    if (!focusId) return null;
    const m = idx[focusId];
    if (!m) return focusId;
    // If the user focuses a *sent* prompt that already has answers, treat the latest answer
    // as the working head so the whole "question -> answer" flow stays expanded.
    if (m.role === "user" && m.kind === "message" && m.state !== "draft") {
      const latest = latestAssistantChildId(focusId);
      return latest || focusId;
    }
    return focusId;
  })();

  const mainline = pathToRoot(idx, t.mainHeadId);
  const mainlineSet = new Set(mainline);

  const workingPath = workingHeadId ? pathToRoot(idx, workingHeadId) : [];
  const expandedSet = new Set<Id>(mainline);
  const activeEdges = new Set<string>();
  for (let i = 1; i < workingPath.length; i += 1) {
    const a = workingPath[i - 1];
    const b = workingPath[i];
    if (a && b) activeEdges.add(`${a}->${b}`);
  }

  const heightForNode = (id: Id): number => {
    const m = idx[id];
    if (!m) return GRAPH.nodeHCompact;
    const isSelected = state.focusNodeId === id;
    const isRoot = id === t.rootNodeId;
    const isDraft = m.role === "user" && m.kind === "message" && m.state === "draft";
    const isEditing = m.role === "user" && m.kind === "message" && m.state !== "draft" && state.ui.editingNodeId === id;
    if (isRoot && !isSelected) return GRAPH.nodeHCompact;

    const node = state.nodeCache?.[id] || null;
    const attCount = node?.attachments?.length || 0;

    if (isSelected && (isDraft || isEditing)) {
      // Editor-focused: keep enough room for textarea + buttons, but don't waste space for short drafts.
      const base = 280;
      const extraAtt = Math.min(2, attCount) * 54;
      return clampNum(base + extraAtt, 260, GRAPH.nodeHEdit);
    }

    if (isSelected) {
      // Content-focused: scale with the first ~N lines to reduce empty space for short nodes.
      const plain = node?.content?.text ? previewFromMarkdown(node.content.text, 1400) : m.preview || "";
      const lines = estimateWrappedLines(plain, { charsPerLine: 52, maxLines: 18 });
      const base = 170;
      const lineH = 20;
      const extraAtt = Math.min(2, attCount) * 54;
      return clampNum(base + lines * lineH + extraAtt, 200, GRAPH.nodeHSelected);
    }

    if (expandedSet.has(id)) {
      // Keep layout stable: rely on the on-disk preview instead of async-loaded full text.
      const plain = m.preview || "";
      const lines = estimateWrappedLines(plain, { charsPerLine: 54, maxLines: 7 });
      const base = 74;
      const lineH = 18;
      return clampNum(base + lines * lineH, 110, GRAPH.nodeHExpanded);
    }

    return GRAPH.nodeHCompact;
  };

  const widthForNode = (id: Id): number => {
    const m = idx[id];
    if (!m) return GRAPH.nodeWCompact;
    const isSelected = state.focusNodeId === id;
    const isRoot = id === t.rootNodeId;
    const isDraft = m.role === "user" && m.kind === "message" && m.state === "draft";
    const isEditing = m.role === "user" && m.kind === "message" && m.state !== "draft" && state.ui.editingNodeId === id;
    if (isRoot && !isSelected) return GRAPH.nodeWCompact;
    if (isSelected && (isDraft || isEditing)) return GRAPH.nodeWEdit;
    if (isSelected) return GRAPH.nodeWExpanded;
    if (expandedSet.has(id)) return GRAPH.nodeWExpanded;
    return GRAPH.nodeWCompact;
  };

  // Use the *mainline* as the stable spine for layout so focusing a side branch doesn't
  // reshuffle the whole canvas (it was making the "main node" jump left/right).
  const spinePathForLayout = mainline.length && mainline[0] === t.rootNodeId ? mainline : [t.rootNodeId];
  const layout = layoutGraph(idx, roots, { heightForNode, spinePath: spinePathForLayout });

  const mainlineEdges = new Set<string>();
  for (let i = 1; i < mainline.length; i += 1) {
    const a = mainline[i - 1];
    const b = mainline[i];
    if (a && b) mainlineEdges.add(`${a}->${b}`);
  }

  const resolved = resolveContext({ selection: state.contextSelection, mainlinePath: mainline, rootNodeId: t.rootNodeId });
  const includedSet = new Set(resolved.includedNodeIds);
  const excludedSet = new Set(state.contextSelection?.excludedNodeIds || []);
  const pinnedSet = new Set(state.contextSelection?.pinnedNodeIds || []);
  const mainlineBase = mainline.filter((id) => id && id !== t.rootNodeId);
  const baseSet = new Set(mainlineBase);

  const svg = svgEl("svg", {
    class: "graphEdges",
    width: String(layout.width),
    height: String(layout.height),
    viewBox: `0 0 ${layout.width} ${layout.height}`,
    "aria-hidden": "true",
  });

  for (const [id, meta] of Object.entries(idx || {}) as Array<[Id, ThreadIndexEntry]>) {
    const parentId = meta?.parentId ?? null;
    if (!parentId) continue;
    const p = layout.pos[parentId];
    const c = layout.pos[id];
    if (!p || !c) continue;

    const x1 = p.x + GRAPH.cellW / 2;
    const y1 = p.y + heightForNode(parentId);
    const x2 = c.x + GRAPH.cellW / 2;
    const y2 = c.y;
    const midY = (y1 + y2) / 2;
    const d = `M ${x1} ${y1} C ${x1} ${midY} ${x2} ${midY} ${x2} ${y2}`;
    const isMain = mainlineEdges.has(`${parentId}->${id}`);
    const isActive = activeEdges.has(`${parentId}->${id}`);
    svg.append(
      svgEl("path", {
        d,
        fill: "none",
        class: `edge ${isMain ? "edgeMain" : ""} ${isActive ? "edgeActive" : ""}`.trim(),
      })
    );
  }

  const nodesLayer = el("div", {
    class: "graphNodes",
    style: { width: `${layout.width}px`, height: `${layout.height}px` },
  });

  for (const [id, meta] of Object.entries(idx || {}) as Array<[Id, ThreadIndexEntry]>) {
    const p = layout.pos[id];
    if (!p) continue;
    const isRoot = id === t.rootNodeId;
    const isSelected = state.focusNodeId === id;
    const isExpanded = expandedSet.has(id);
    const isHead = t.mainHeadId === id;
    const isMainline = mainlineSet.has(id);
    const rep = state.contextSelection?.representation?.[id] || { mode: "raw" as const };
    // Keep the canvas calm: mainline inclusion is the default and already visible via the mainline highlight.
    // We only add an extra "inContext" marker for pinned nodes and/or summary-representation nodes.
    const inContext = includedSet.has(id) && (!isMainline || pinnedSet.has(id) || rep.mode === "summary");
    const isPinned = pinnedSet.has(id) && !isMainline;
    const isExcluded = excludedSet.has(id) && isMainline && !isRoot;
    const hasError = Boolean(state.nodeErrors?.[id]);
    const isDraft = meta?.role === "user" && meta?.kind === "message" && meta?.state === "draft";
    const isEditing = meta?.role === "user" && meta?.kind === "message" && !isDraft && state.ui.editingNodeId === id;

    const node = state.nodeCache?.[id] || null;
    const bodyText = node?.content?.text ?? meta?.preview ?? "";

    // Answer version chips (multiple assistant children under one user node)
    let versionChip: HTMLElement | null = null;
    let answersChip: HTMLElement | null = null;
    if (meta?.role === "assistant" && meta?.kind === "message") {
      const parentId = meta.parentId ?? null;
      const parentMeta = parentId ? idx[parentId] : null;
      if (parentId && parentMeta?.role === "user") {
        const siblings = (childrenByParent.get(parentId) || []).filter(
          (cid) => idx?.[cid]?.role === "assistant" && idx?.[cid]?.kind === "message"
        );
        if (siblings.length > 1) {
          const i = Math.max(0, siblings.indexOf(id)) + 1;
          versionChip = el("span", { class: "graphChip" }, `v${i}/${siblings.length}`);
        }
      }
    }
    if (meta?.role === "user") {
      const kids = childrenByParent.get(id) || [];
      const answers = kids.filter((cid) => idx?.[cid]?.role === "assistant" && idx?.[cid]?.kind === "message");
      if (answers.length) answersChip = el("span", { class: "graphChip" }, `答案 ${answers.length}`);
    }

    const badge = el(
      "span",
      { class: `graphBadge ${meta?.role || "system"}`.trim() },
      roleBadgeText(meta, { isRoot })
    );
    const previewText = (() => {
      // For expanded nodes (working line), prefer a longer preview (when the node is loaded) so the user can read it
      // without expanding/clicking. Keep it plain text to avoid heavy DOM in the canvas.
      if (isExpanded && node?.content?.text) return previewFromMarkdown(node.content.text, 520);
      return meta?.preview || "";
    })();
    const preview = el("div", { class: "graphPreview" }, previewText);

    const topRow = el(
      "div",
      { class: "graphTop" },
      el("input", {
        type: "checkbox",
        class: "ctxToggle",
        dataset: { action: "node-context-toggle", node: id },
        checked: includedSet.has(id) ? "checked" : null,
        disabled: isRoot || isDraft ? "disabled" : null,
        title: isRoot
          ? "根节点不纳入上下文"
          : isDraft
            ? "草稿节点不纳入上下文"
          : baseSet.has(id)
            ? "是否纳入上下文（主线节点）"
            : "钉住到上下文（分支节点）",
      }),
      badge,
      isDraft ? el("span", { class: "graphChip" }, "草稿") : null,
      isEditing ? el("span", { class: "graphChip" }, "编辑中") : null,
      isHead ? el("span", { class: "graphChip" }, "主线头") : null,
      isPinned ? el("span", { class: "graphChip" }, "钉住") : null,
      answersChip,
      versionChip,
      el("span", { class: "spacer" }),
      !isRoot
        ? el(
            "button",
            {
              class: "nodeIconBtn nodeDelete",
              dataset: { action: "delete-node", node: id },
              title: "删除节点（删除子树，不可撤销）",
              "aria-label": "删除节点",
            },
            "×"
          )
        : null,
      meta?.createdAt ? el("span", { class: "graphTime" }, formatIso(meta.createdAt)) : null
    );

    const cls = [
      "graphNode",
      isRoot ? "root" : "",
      meta?.role === "user" ? "roleUser" : meta?.role === "assistant" ? "roleAssistant" : "roleSystem",
      isExpanded ? "expanded" : "compact",
      isSelected ? "selected" : "",
      isMainline ? "mainline" : "",
      inContext ? "inContext" : "",
      isExcluded ? "excluded" : "",
      hasError ? "error" : "",
    ]
      .filter(Boolean)
      .join(" ");

    const expanded =
      isSelected
        ? (() => {
            const isDraft =
              (meta?.role === "user" && meta?.kind === "message" && meta?.state === "draft") ||
              (node?.role === "user" && node?.kind === "message" && node?.state === "draft");

            const attachments =
              node?.attachments?.length && node.attachments.length
                ? el("div", { class: "attachments" }, ...node.attachments.map((a) => attachmentView(a, { nodeId: id })))
                : null;

            const parentId = meta?.parentId ?? null;
            const parentMeta = parentId ? idx[parentId] : null;
            const retryUserNodeId =
              meta?.role === "user"
                ? id
                : meta?.role === "assistant" && meta?.kind === "message" && parentId && parentMeta?.role === "user"
                  ? parentId
                  : null;

            const sendBlockedReason = (() => {
              const providerId = state.settings.provider;
              const apiKey = state.settings.apiKeys?.[providerId] || "";
              const model = state.settings.modelByProvider?.[providerId] || "";
              if (state.workspace.status !== "open") return "请先打开工作区文件夹。";
              if (!state.thread || !state.currentThreadId) return "请先新建或打开一个对话。";
              if (!apiKey) return "请先在右侧“设置”中填写 API Key。";
              if (!model) return "请先刷新模型并选择一个模型。";
              return "";
            })();

            const canSend = isDraft && !state.busy.sending && !sendBlockedReason;

            const actions = (() => {
              if (isDraft) {
                return el(
                  "div",
                  { class: "split", dataset: { dropzone: "node", node: id } },
                  el("label", { class: "small" }, "草稿（节点即编辑器）"),
                  el(
                    "textarea",
                    {
                      dataset: { action: "node-editor-text", node: id },
                      placeholder: "在这里写你的问题…",
                    },
                    node?.content?.text || ""
                  ),
                  el(
                    "div",
                    { class: "rowWrap" },
                    el(
                      "label",
                      {
                        class: "pill",
                        dataset: { action: "node-add-files", node: id },
                        style: { cursor: "pointer" },
                        title: "添加附件（暂不纳入上下文）",
                      },
                      el("span", { class: "dot", style: { background: "var(--accent2)" } }),
                      "添加附件",
                      el("input", {
                        type: "file",
                        multiple: "multiple",
                        dataset: { action: "node-add-files", node: id },
                        style: { display: "none" },
                      })
                    ),
                    el(
                      "button",
                      {
                        dataset: { action: "send-user-node", node: id },
                        class: "primary",
                        disabled: canSend ? null : "disabled",
                        title: sendBlockedReason || "",
                      },
                      state.busy.sending ? "发送中…" : "发送"
                    ),
                  ),
                  sendBlockedReason ? el("div", { class: "hint" }, `提示：${sendBlockedReason}`) : null,
                  attachments ? el("div", { class: "item", style: { cursor: "default" } }, attachments) : null
                );
              }

              const isUserPrompt = meta?.role === "user" && meta?.kind === "message";
              const isEditing = isUserPrompt && state.ui.editingNodeId === id;

              const body = isEditing
                ? el(
                    "div",
                    { class: "split", dataset: { dropzone: "node", node: id } },
                    el("label", { class: "small" }, "编辑提问（节点即编辑器）"),
                    el(
                      "textarea",
                      {
                        dataset: { action: "node-editor-text", node: id },
                        placeholder: "修改你的提问…",
                      },
                      node?.content?.text || ""
                    ),
                    el(
                      "div",
                      { class: "rowWrap" },
                      el(
                        "label",
                        {
                          class: "pill",
                          dataset: { action: "node-add-files", node: id },
                          style: { cursor: "pointer" },
                          title: "添加附件（暂不纳入上下文）",
                        },
                        el("span", { class: "dot", style: { background: "var(--accent2)" } }),
                        "添加附件",
                        el("input", {
                          type: "file",
                          multiple: "multiple",
                          dataset: { action: "node-add-files", node: id },
                          style: { display: "none" },
                        })
                      ),
                      el(
                        "button",
                        { dataset: { action: "toggle-edit", node: id }, class: "primary" },
                        "完成编辑"
                      )
                    )
                  )
                : el("div", { class: "nodeBody" }, renderMarkdownLite(bodyText));

              const createDraftBtn = el(
                "button",
                { dataset: { action: "create-draft", node: id }, class: "primary", disabled: state.busy.sending ? "disabled" : null },
                "分支"
              );

              const hasAssistantReply =
                isUserPrompt &&
                (childrenByParent.get(id) || []).some((cid) => idx?.[cid]?.role === "assistant" && idx?.[cid]?.kind === "message");
              const editLabel = hasAssistantReply ? "改写" : "编辑";
              const editTitle = hasAssistantReply ? "该提问已有回答：将创建一个新的可编辑版本" : "编辑该提问（仅当尚无回答时会原地修改）";

              const editBtn =
                isUserPrompt
                  ? el(
                      "button",
                      {
                        dataset: { action: "toggle-edit", node: id },
                        disabled: state.busy.sending ? "disabled" : null,
                        title: editTitle,
                      },
                      editLabel
                    )
                  : null;

              const retryBtn =
                retryUserNodeId
                  ? el(
                      "button",
                      {
                        dataset: { action: "retry-assistant", node: retryUserNodeId },
                        disabled: state.busy.sending ? "disabled" : null,
                        title: meta?.role === "assistant" ? "基于同一提问再生成一个回答版本" : "重新生成回答（新版本）",
                      },
                      meta?.role === "assistant" ? "再生成一个版本" : "重新访问模型"
                    )
                  : null;

              return el(
                "div",
                { class: "split" },
                el("div", { class: "item", style: { cursor: "default" } }, body),
                attachments ? el("div", { class: "item", style: { cursor: "default" } }, attachments) : null,
                el(
                  "div",
                  { class: "rowWrap" },
                  el(
                    "button",
                    { dataset: { action: "set-main-head", node: id }, disabled: isHead ? "disabled" : null },
                    isHead ? "当前主线" : "设为主线"
                  ),
                  isEditing ? null : createDraftBtn,
                  isEditing ? null : editBtn,
                  retryBtn
                )
              );
            })();

            return el(
              "div",
              { class: "nodeExpanded" },
              actions
            );
          })()
        : null;

    const nodeW = widthForNode(id);
    const nodeH = heightForNode(id);
    const nodeLeft = p.x + Math.max(0, Math.round((GRAPH.cellW - nodeW) / 2));

    const nodeEl = el(
      "div",
      {
        class: cls,
        dataset: { action: "select-node", node: id },
        style: { left: `${nodeLeft}px`, top: `${p.y}px`, width: `${nodeW}px`, height: `${nodeH}px` },
        title: hasError ? `节点加载失败：${state.nodeErrors?.[id] || ""}` : "",
      },
      state.multiSelect.enabled
        ? el("input", {
            type: "checkbox",
            class: "graphSelect",
            dataset: { action: "toggle-node-multiselect", node: id },
            checked: state.multiSelect.selectedNodeIds.includes(id) ? "checked" : null,
      })
        : null,
      topRow,
      isSelected ? null : preview,
      expanded
    );
    nodesLayer.append(nodeEl);
  }

  const inner = el(
    "div",
    { class: "graphInner", style: { width: `${layout.width}px`, height: `${layout.height}px`, margin: "0" } },
    svg,
    nodesLayer
  );
  const stage = el("div", {
    class: "graphStage",
    style: {
      // Keep the mainline (spine) visually centered at scrollLeft=0, while keeping node coordinates stable.
      paddingLeft: `clamp(0px, calc(50% - ${GRAPH.pad + GRAPH.cellW / 2}px), 9999px)`,
      paddingRight: "60px",
      alignItems: "flex-start",
      justifyContent: "flex-start",
    },
  }, inner);
  const viewport = el("div", { class: "graphViewport" }, stage);
  const multiToggle = el(
    "button",
    { dataset: { action: "toggle-multiselect" }, disabled: state.thread ? null : "disabled" },
    state.multiSelect.enabled ? "退出多选" : "多选合并"
  );
  const mergeBtn = el(
    "button",
    {
      dataset: { action: "synthesize-selected" },
      class: "primary",
      disabled:
        !state.multiSelect.enabled || state.multiSelect.selectedNodeIds.length < 2 || state.busy.synthesizing
          ? "disabled"
          : null,
    },
    state.busy.synthesizing ? "合并中…" : `合并（${state.multiSelect.selectedNodeIds.length}）`
  );

  return el(
    "div",
    { class: "graphFrame" },
    el(
      "div",
      { class: "rowWrap" },
      el(
        "span",
        { class: "hint" },
        "点击节点聚焦（默认放大当前工作线）；发送成功后自动生成下一条草稿；需要分支时点“分支”；编辑/改写提问；可重新访问模型；可删除节点；双击设为主线。"
      ),
      el("span", { class: "spacer" }),
      multiToggle,
      state.multiSelect.enabled ? mergeBtn : null
    ),
    viewport
  );
}

function attachmentView(att: NodeAttachment, { nodeId }: { nodeId: Id }): HTMLElement {
  const name = att?.originalName || "文件";
  const size = att?.blob?.size ?? 0;
  const mime = att?.blob?.mime || "application/octet-stream";
  const ext = name.includes(".") ? name.split(".").pop()?.slice(0, 6).toUpperCase() : "文件";

  const isImage = String(mime).startsWith("image/");
  if (isImage && att?.__objectUrl) {
    return el(
      "a",
      { href: "#", dataset: { action: "open-attachment", node: nodeId, att: att.id } },
      el("img", { class: "thumb", src: att.__objectUrl, alt: name })
    );
  }

  return el(
    "div",
    { class: "fileCard" },
    el("div", { class: "fileIcon" }, ext || "文件"),
    el(
      "div",
      { class: "fileInfo" },
      el("div", { class: "fileName" }, name),
      el("div", { class: "fileMeta" }, `${formatBytes(size)} • ${mime}`)
    ),
    el("button", { dataset: { action: "open-attachment", node: nodeId, att: att.id } }, "打开")
  );
}

function contextControlsForNode(state: AppState, nodeId: Id): HTMLElement | null {
  const t = state.thread;
  if (!t) return null;
  const idx = t.nodeIndex || {};
  const rootId = t.rootNodeId;
  if (!nodeId || nodeId === rootId) return null;

  const mainline = pathToRoot(idx, t.mainHeadId);
  const mainlineBase = mainline.filter((id) => id && id !== rootId);
  const baseSet = new Set(mainlineBase);

  const resolved = resolveContext({ selection: state.contextSelection, mainlinePath: mainline, rootNodeId: rootId });
  const includedSet = new Set(resolved.includedNodeIds);
  const included = includedSet.has(nodeId);

  const rep = state.contextSelection?.representation?.[nodeId] || { mode: "raw" as const };
  const repSelect = el(
    "select",
    {
      dataset: { action: "context-set-rep", node: nodeId },
      style: { width: "140px" },
      disabled: included ? null : "disabled",
    },
    el("option", { value: "raw", selected: rep.mode === "raw" ? "selected" : null }, "原文"),
    el("option", { value: "summary", selected: rep.mode === "summary" ? "selected" : null }, "摘要")
  );

  const ensureBtn =
    included && rep.mode === "summary" && !rep.summaryNodeId
      ? el("button", { dataset: { action: "ensure-summary", node: nodeId }, class: "primary" }, "生成摘要")
      : null;

  const includeControl = baseSet.has(nodeId)
    ? el(
        "label",
        { class: "pill", style: { cursor: "pointer" } },
        el("input", {
          type: "checkbox",
          checked: included ? "checked" : null,
          dataset: { action: "context-toggle-base", node: nodeId },
          style: { marginRight: "8px" },
        }),
        "纳入上下文（主线）"
      )
    : (() => {
        const pinned = (state.contextSelection?.pinnedNodeIds || []).includes(nodeId);
        if (pinned) return el("button", { dataset: { action: "context-remove", node: nodeId } }, "取消钉住（移出上下文）");
        return el("button", { dataset: { action: "add-to-context", node: nodeId }, class: "primary" }, "钉住到上下文");
      })();

  return el(
    "div",
    { class: "split" },
    el("div", { class: "rowWrap" }, includeControl, el("span", { class: "spacer" }), el("button", { dataset: { action: "context-reset" } }, "重置上下文=主线")),
    el("div", { class: "rowWrap" }, repSelect, ensureBtn)
  );
}

function labelsForNode(state: AppState, nodeId: Id, node: NodeFile | null): HTMLElement {
  const defs = state.labels?.labels || [];
  const list = el("div", { class: "list" });
  if (!defs.length) {
    list.append(el("div", { class: "hint" }, "暂无标签定义。"));
    return list;
  }
  if (!nodeId || !node) {
    list.append(el("div", { class: "hint" }, "选中一个节点后可编辑标签。"));
    return list;
  }

  for (const d of defs) {
    const key = d.key;
    const val = node?.labels?.[key];

    const control =
      d.type === "boolean"
        ? el("input", {
            type: "checkbox",
            checked: val ? "checked" : null,
            dataset: { action: "set-node-label", key, node: nodeId },
          })
        : d.type === "enum"
          ? el(
              "select",
              { dataset: { action: "set-node-label", key, node: nodeId } },
              el("option", { value: "" }, "(未设置)"),
              ...(d.options || []).map((o) =>
                el("option", { value: o, selected: val === o ? "selected" : null }, o)
              )
            )
          : el("input", {
              type: "text",
              value: typeof val === "string" ? val : "",
              dataset: { action: "set-node-label", key, node: nodeId },
            });

    list.append(
      el(
        "div",
        { class: "item", style: { cursor: "default" } },
        el("div", { class: "rowWrap" }, el("div", { class: "itemTitle" }, d.name || key), el("span", { class: "spacer" }), control),
        el("div", { class: "itemMeta" }, el("span", {}, key), el("span", {}, d.type))
      )
    );
  }

  list.append(
    el(
      "div",
      { class: "item", style: { cursor: "default" } },
      el("div", { class: "itemTitle" }, "新增标签定义"),
      el(
        "div",
        { class: "rowWrap", style: { marginTop: "10px" } },
        el("button", { dataset: { action: "prompt-add-label-def" }, class: "primary" }, "通过提示框新增")
      ),
      el("div", { class: "hint", style: { marginTop: "8px" } }, "建议 key 保持稳定；更改 key 会影响旧节点。")
    )
  );

  return list;
}

function nodeInspectorView(state: AppState): HTMLElement {
  const t = state.thread;
  if (!t) return el("div", { class: "hint" }, "打开对话后，在图上点击节点即可查看详情。");

  const idx = t.nodeIndex || {};
  const nodeId = state.focusNodeId || t.mainHeadId;
  const meta = idx[nodeId];
  const node = state.nodeCache[nodeId] || null;
  const err = state.nodeErrors?.[nodeId] || "";

  const isRoot = nodeId === t.rootNodeId;
  const badgeText = roleBadgeText(meta, { isRoot });
  const createdAt = meta?.createdAt || node?.createdAt || "";
  const kind = meta?.kind || node?.kind || "";
  const isMainHead = t.mainHeadId === nodeId;
  const isDraft =
    (meta?.role || node?.role) === "user" &&
    (meta?.kind || node?.kind) === "message" &&
    (meta?.state || node?.state) === "draft";

  // Detect whether this user node already has assistant replies (answer versions).
  let hasAssistantChild = false;
  for (const m of Object.values(idx)) {
    if (!m) continue;
    if (m.parentId !== nodeId) continue;
    if (m.role === "assistant" && m.kind === "message") {
      hasAssistantChild = true;
      break;
    }
  }

  const canRetry = (meta?.role || node?.role) === "user" && !isDraft && !state.busy.sending;

  const header = el(
    "div",
    { class: "split" },
    el(
      "div",
      { class: "rowWrap" },
      el(
        "span",
        {
          class: `badge ${
            (meta?.role || node?.role) === "user" ? "user" : (meta?.role || node?.role) === "assistant" ? "assistant" : ""
          }`.trim(),
        },
        badgeText
      ),
      isDraft ? el("span", { class: "pill" }, "草稿") : null,
      isMainHead ? el("span", { class: "pill" }, "主线头") : null,
      kind ? el("span", { class: "pill" }, kind) : null,
      createdAt ? el("span", { class: "pill" }, formatIso(createdAt)) : null
    ),
    err ? el("div", { class: "hint" }, `节点加载失败：${err}`) : null,
    el(
      "div",
      { class: "rowWrap" },
      el(
        "button",
        { dataset: { action: "set-main-head", node: nodeId }, class: "primary", disabled: isMainHead ? "disabled" : null },
        isMainHead ? "当前主线" : "设为主线"
      ),
      (meta?.role || node?.role) !== "system"
        ? el("button", { dataset: { action: "summarize-node", node: nodeId } }, "生成摘要")
        : null,
      canRetry
        ? el(
            "button",
            { dataset: { action: "retry-assistant", node: nodeId }, class: "primary" },
            hasAssistantChild ? "再生成一个版本" : "重新访问模型（重试回答）"
          )
        : null,
      el("span", { class: "spacer" }),
      !isRoot
        ? el(
            "button",
            {
              dataset: { action: "delete-node", node: nodeId },
              class: "danger",
              disabled: state.busy.sending || state.busy.summarizing || state.busy.synthesizing ? "disabled" : null,
              title: "删除该节点及其所有子节点（不可撤销）",
            },
            "删除"
          )
        : null
    )
  );

  const bodyText = node?.content?.text ?? meta?.preview ?? "";
  const body = el("div", { class: "bubbleText" }, renderMarkdownLite(bodyText));

  const attachments =
    node?.attachments?.length && node.attachments.length
      ? el("div", { class: "attachments" }, ...node.attachments.map((a) => attachmentView(a, { nodeId })))
      : null;

  const contextControls = contextControlsForNode(state, nodeId);
  const labels = labelsForNode(state, nodeId, node);

  return el(
    "div",
    { class: "split" },
    header,
    el("div", { class: "item", style: { cursor: "default" } }, body),
    attachments ? el("div", { class: "item", style: { cursor: "default" } }, el("div", { class: "itemTitle" }, "附件"), attachments) : null,
    contextControls ? el("div", { class: "item", style: { cursor: "default" } }, el("div", { class: "itemTitle" }, "上下文"), contextControls) : null,
    el("div", { class: "item", style: { cursor: "default" } }, el("div", { class: "itemTitle" }, "标签"), labels)
  );
}

function settingsView(state: AppState): HTMLElement {
  const providerId = state.settings.provider;
  const apiKey = state.settings.apiKeys?.[providerId] || "";
  const model = state.settings.modelByProvider?.[providerId] || "";
  const providers = listProviders();
  const catalog = state.llm?.modelCatalog?.[providerId];
  const providerName = providers.find((p) => p.id === providerId)?.displayName || providerId;

  const modelHintText = (() => {
    if (!apiKey) return `先填写 API Key，才能从 ${providerName} 拉取模型列表。`;
    if (!catalog || catalog.status === "idle") return `会从 ${providerName} 自动拉取模型；也可以点击“刷新模型列表”。`;
    if (catalog.status === "loading") return `正在从 ${providerName} 拉取模型…`;
    if (catalog.status === "error") return `模型列表加载失败：${catalog.error || "未知错误"}`;
    const count = catalog.items.length;
    const at = catalog.fetchedAt ? ` • 更新于 ${formatIso(catalog.fetchedAt)}` : "";
    return `${count} 个模型${at}`;
  })();

  const providerSelect = el(
    "select",
    { dataset: { action: "settings-provider" } },
    ...providers.map((p) =>
      el("option", { value: p.id, selected: p.id === providerId ? "selected" : null }, p.displayName)
    )
  );

  const modelControl =
    catalog?.status === "loaded" && catalog.items.length
      ? (() => {
          const hasCurrent = catalog.items.some((m) => m.id === model);
          const opts: HTMLElement[] = [];
          if (model && !hasCurrent) {
            opts.push(el("option", { value: model, selected: "selected" }, `当前（不在列表中）：${model}`));
          }
          for (const m of catalog.items) {
            const label = m.displayName && m.displayName !== m.id ? `${m.displayName} — ${m.id}` : m.id;
            opts.push(el("option", { value: m.id, selected: m.id === model ? "selected" : null }, label));
          }
          return el("select", { dataset: { action: "settings-model" } }, ...opts);
        })()
      : el("input", {
          type: "text",
          dataset: { action: "settings-model" },
          value: model,
          placeholder: providerId === "deepseek" ? "例如：deepseek-chat" : "例如：gemini-2.5-flash-lite",
        });

  return el(
    "div",
    { class: "split" },
    el("div", { class: "hint" }, "设置会自动保存到浏览器（不会写入工作区文件夹）。"),
    el("label", { class: "small" }, "服务商"),
    providerSelect,
    el("label", { class: "small" }, "API Key"),
    el("input", { type: "password", dataset: { action: "settings-api-key" }, value: apiKey, placeholder: "粘贴 API Key…" }),
    el("label", { class: "small" }, "模型"),
    modelControl,
    el("div", { class: "hint" }, modelHintText),
    el(
      "label",
      { class: "pill", style: { cursor: "pointer" }, title: "开启后：每次生成的新回答会自动成为主线头" },
      el("input", {
        type: "checkbox",
        checked: state.ui.promoteToMainline ? "checked" : null,
        dataset: { action: "ui-promote-toggle" },
        style: { marginRight: "8px" },
      }),
      "自动提升到主线"
    ),
    el(
      "div",
      { class: "rowWrap" },
      el("button", { dataset: { action: "settings-refresh-models" }, disabled: apiKey ? null : "disabled" }, catalog?.status === "loading" ? "加载中…" : "刷新模型列表"),
      el("button", { dataset: { action: "reconnect-model" } }, "重新连接模型"),
      el("button", { dataset: { action: "settings-clear" }, class: "danger" }, "清除 Key"),
      state.currentThreadId ? el("button", { dataset: { action: "rename-thread", thread: state.currentThreadId } }, "重命名对话") : null,
      el("span", { class: "spacer" }),
      el("button", { dataset: { action: "rebuild-index" }, disabled: state.thread ? null : "disabled" }, "重建索引")
    )
  );
}

export function renderApp(state: AppState): HTMLElement[] {
  const canvasBody = el(
    "div",
    { class: "canvasStack" },
    graphView(state)
  );

  const sideBody = el("div", { class: "split" }, nodeInspectorView(state), el("div", { class: "item", style: { cursor: "default" } }, el("div", { class: "itemTitle" }, "设置"), settingsView(state)));

  return [
    topBarView(state),
    panel("画布", canvasBody, { className: "canvas" }),
    panel("工具", sideBody, { className: "side" }),
  ];
}
