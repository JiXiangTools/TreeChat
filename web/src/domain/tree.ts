import type { Id, ThreadIndexEntry } from "./types.js";

export function buildChildrenByParent(
  nodeIndex: Record<Id, ThreadIndexEntry>
): Map<Id | null, Id[]> {
  const childrenByParent = new Map<Id | null, Id[]>();
  for (const [id, meta] of Object.entries(nodeIndex || {})) {
    const parentId = meta?.parentId ?? null;
    const list = childrenByParent.get(parentId) || [];
    list.push(id);
    childrenByParent.set(parentId, list);
  }

  // Stable ordering: createdAt then id
  for (const [parentId, list] of childrenByParent.entries()) {
    list.sort((a, b) => {
      const ca = nodeIndex?.[a]?.createdAt || "";
      const cb = nodeIndex?.[b]?.createdAt || "";
      if (ca < cb) return -1;
      if (ca > cb) return 1;
      return a < b ? -1 : a > b ? 1 : 0;
    });
    childrenByParent.set(parentId, list);
  }

  return childrenByParent;
}

export function pathToRoot(nodeIndex: Record<Id, ThreadIndexEntry>, nodeId: Id): Id[] {
  const path: Id[] = [];
  const seen = new Set<Id>();
  let cur: Id | null = nodeId;
  while (cur) {
    if (seen.has(cur)) break; // corrupt cycle protection
    seen.add(cur);
    path.push(cur);
    cur = nodeIndex?.[cur]?.parentId ?? null;
  }
  path.reverse();
  return path;
}

export function isDescendant(
  nodeIndex: Record<Id, ThreadIndexEntry>,
  maybeChildId: Id | null,
  ancestorId: Id | null
): boolean {
  if (!maybeChildId || !ancestorId) return false;
  let cur: Id | null = maybeChildId;
  const seen = new Set<Id>();
  while (cur) {
    if (cur === ancestorId) return true;
    if (seen.has(cur)) break;
    seen.add(cur);
    cur = nodeIndex?.[cur]?.parentId ?? null;
  }
  return false;
}

export function subtreeIds(nodeIndex: Record<Id, ThreadIndexEntry>, rootId: Id): Id[] {
  if (!rootId) return [];
  const childrenByParent = buildChildrenByParent(nodeIndex);
  const out: Id[] = [];
  const stack: Id[] = [rootId];
  const seen = new Set<Id>();

  while (stack.length) {
    const cur = stack.pop();
    if (!cur) continue;
    if (seen.has(cur)) continue;
    seen.add(cur);
    out.push(cur);

    const kids = childrenByParent.get(cur) || [];
    // Push in reverse so the natural order (createdAt asc) is preserved in the output.
    for (let i = kids.length - 1; i >= 0; i -= 1) {
      const kid = kids[i];
      if (kid) stack.push(kid);
    }
  }

  return out;
}
