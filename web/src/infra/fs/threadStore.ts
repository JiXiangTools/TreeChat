import { ensureDir, readJsonOrNull, writeJson, listDirEntries, getFileOrNull, readFileText } from "./fsAccess.js";
import { newId } from "../../domain/ids.js";
import { nowIso } from "../../domain/time.js";
import { previewFromMarkdown } from "../../domain/text.js";
import type { Id, NodeAttachment, NodeFile, ThreadDerivedIndex, ThreadFile, ThreadIndexEntry } from "../../domain/types.js";

function threadFileName(): string {
  return "thread.json";
}

function nodeFileName(nodeId: Id): string {
  return `${nodeId}.json`;
}

function nodeIndexEntry(node: NodeFile): ThreadIndexEntry {
  return {
    parentId: node.parentId ?? null,
    role: node.role,
    kind: node.kind,
    ...(node.state ? { state: node.state } : {}),
    createdAt: node.createdAt,
    preview: previewFromMarkdown(node?.content?.text || "", 120),
  };
}

function sanitizeAttachment(att: NodeAttachment): Omit<NodeAttachment, "__objectUrl"> {
  // Strip ephemeral UI-only fields.
  // (We keep this explicit, instead of "delete", to satisfy exactOptionalPropertyTypes.)
  const { __objectUrl, ...rest } = att;
  return rest;
}

function sanitizeNodeForDisk(node: NodeFile): NodeFile {
  return {
    ...node,
    attachments: Array.isArray(node.attachments) ? node.attachments.map(sanitizeAttachment) : [],
  };
}

export class ThreadStoreFs {
  threadsDir: FileSystemDirectoryHandle;

  constructor(threadsDir: FileSystemDirectoryHandle) {
    this.threadsDir = threadsDir;
  }

  async getThreadDir(threadId: Id): Promise<FileSystemDirectoryHandle> {
    return this.threadsDir.getDirectoryHandle(threadId, { create: true });
  }

  async getNodesDir(threadId: Id): Promise<FileSystemDirectoryHandle> {
    const threadDir = await this.getThreadDir(threadId);
    return ensureDir(threadDir, "nodes");
  }

  async loadThread(threadId: Id): Promise<ThreadFile> {
    const threadDir = await this.getThreadDir(threadId);
    let t: ThreadFile | null = null;
    try {
      t = await readJsonOrNull<ThreadFile>(threadDir, threadFileName());
    } catch {
      t = null;
    }
    if (!t) {
      const rebuilt = await this.rebuildThreadIndex(threadId);
      return rebuilt;
    }
    return t;
  }

  async saveThread(threadId: Id, threadJson: ThreadFile): Promise<void> {
    const threadDir = await this.getThreadDir(threadId);
    await writeJson(threadDir, threadFileName(), threadJson);
  }

  async createThread({ title }: { title: string }): Promise<ThreadFile> {
    const threadId = newId();
    const rootNodeId = newId();
    const createdAt = nowIso();

    const nodesDir = await this.getNodesDir(threadId);
    const rootNode: NodeFile = {
      schemaVersion: 1,
      id: rootNodeId,
      threadId,
      parentId: null,
      role: "system",
      kind: "message",
      createdAt,
      updatedAt: createdAt,
      content: { mime: "text/markdown", text: `# ${title}\n\n（对话根节点）` },
      attachments: [],
      labels: {},
      derivedFrom: null,
    };

    await writeJson(nodesDir, nodeFileName(rootNodeId), rootNode);

    const threadJson: ThreadFile = {
      schemaVersion: 1,
      threadId,
      title: title || "未命名对话",
      rootNodeId,
      mainHeadId: rootNodeId,
      updatedAt: createdAt,
      nodeIndex: {
        [rootNodeId]: nodeIndexEntry(rootNode),
      },
      derivedIndex: { summaryBySource: {}, synthesisByKey: {} },
    };

    const threadDir = await this.getThreadDir(threadId);
    await writeJson(threadDir, threadFileName(), threadJson);
    return threadJson;
  }

  async getNode(threadId: Id, nodeId: Id): Promise<NodeFile | null> {
    const nodesDir = await this.getNodesDir(threadId);
    const fh = await getFileOrNull(nodesDir, nodeFileName(nodeId));
    if (!fh) return null;
    const text = await readFileText(fh);
    return JSON.parse(text) as NodeFile;
  }

  async putNode(threadId: Id, node: NodeFile): Promise<ThreadFile> {
    const nodesDir = await this.getNodesDir(threadId);
    await writeJson(nodesDir, nodeFileName(node.id), sanitizeNodeForDisk(node));

    // Update thread index + timestamp
    const threadJson = await this.loadThread(threadId);
    const next: ThreadFile = {
      ...threadJson,
      updatedAt: nowIso(),
      nodeIndex: {
        ...(threadJson.nodeIndex || {}),
        [node.id]: nodeIndexEntry(node),
      },
    };
    await this.saveThread(threadId, next);
    return next;
  }

  async deleteNodes(threadId: Id, nodeIds: Id[]): Promise<void> {
    const nodesDir = await this.getNodesDir(threadId);
    const removeEntry = (nodesDir as unknown as { removeEntry?: (name: string, options?: { recursive?: boolean }) => Promise<void> })
      .removeEntry;
    if (!removeEntry) throw new Error("当前浏览器不支持删除文件（File System Access API removeEntry）。");
    const uniq = [...new Set((nodeIds || []).filter(Boolean))];
    for (const id of uniq) {
      try {
        await removeEntry.call(nodesDir, nodeFileName(id));
      } catch {
        // Missing/corrupt entries are fine; index rebuild will reconcile.
      }
    }
  }

  async rebuildThreadIndex(threadId: Id): Promise<ThreadFile> {
    const nodesDir = await this.getNodesDir(threadId);
    const entries = await listDirEntries(nodesDir);

    const nodeIndex: Record<Id, ThreadIndexEntry> = {};
    const roots: Array<{ id: Id; createdAt: string }> = [];
    const derivedIndex: ThreadDerivedIndex = { summaryBySource: {}, synthesisByKey: {} };
    const summaryAt: Record<Id, string> = {};
    const synthesisAt: Record<string, string> = {};

    const sortUnique = (ids: Id[]) => [...new Set((ids || []).filter(Boolean))].sort();
    const synthKey = (ids: Id[]) => sortUnique(ids).join(",");

    for (const e of entries) {
      if (e.kind !== "file") continue;
      if (!e.name.endsWith(".json")) continue;
      try {
        const text = await readFileText(e.handle as FileSystemFileHandle);
        const node = JSON.parse(text) as NodeFile;
        nodeIndex[node.id] = nodeIndexEntry(node);
        if (!node.parentId) roots.push({ id: node.id, createdAt: node.createdAt || "" });

        if (node.kind === "summary") {
          const src = node?.derivedFrom?.sourceNodeIds?.[0] as Id | undefined;
          const at = node.createdAt || "";
          if (src) {
            const prevAt = summaryAt[src] || "";
            if (!derivedIndex.summaryBySource[src] || at >= prevAt) {
              derivedIndex.summaryBySource[src] = node.id;
              summaryAt[src] = at;
            }
          }
        }

        if (node.kind === "synthesis") {
          const srcIds = (node?.derivedFrom?.sourceNodeIds || []) as Id[];
          const key = synthKey(srcIds);
          const at = node.createdAt || "";
          if (key) {
            const prevAt = synthesisAt[key] || "";
            if (!derivedIndex.synthesisByKey[key] || at >= prevAt) {
              derivedIndex.synthesisByKey[key] = node.id;
              synthesisAt[key] = at;
            }
          }
        }
      } catch {
        // Ignore corrupt node files; diagnostics are shown in the UI.
      }
    }

    roots.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
    const rootNodeId = roots[0]?.id || newId();

    const threadDir = await this.getThreadDir(threadId);
    const existing = await readJsonOrNull<ThreadFile>(threadDir, threadFileName());

    const mainHeadId: Id =
      ((existing?.mainHeadId && nodeIndex[existing.mainHeadId] ? existing.mainHeadId : null) ||
        rootNodeId) as Id;

    const threadJson: ThreadFile = {
      schemaVersion: 1,
      threadId,
      title: existing?.title || "已恢复的对话",
      rootNodeId,
      mainHeadId,
      updatedAt: nowIso(),
      nodeIndex,
      derivedIndex,
      recoveredAt: nowIso(),
    };

    await writeJson(threadDir, threadFileName(), threadJson);
    return threadJson;
  }
}
