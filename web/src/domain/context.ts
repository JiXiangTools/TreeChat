import type { AssetPolicyMode, ContextSelection, ContextRefs, Id } from "./types.js";

export function makeInitialContextSelection(): ContextSelection {
  return {
    // Nodes explicitly added from anywhere in the tree.
    pinnedNodeIds: [],
    // Nodes excluded from the default mainline context.
    excludedNodeIds: [],
    // Per-node representation choice. Values look like:
    // { mode: "raw" } or { mode: "summary", summaryNodeId: "..." }
    representation: {},
    assetPolicy: { mode: "none" },
  };
}

export function setRepresentation(
  selection: ContextSelection,
  nodeId: Id,
  rep: ContextRefs["representation"][Id]
): ContextSelection {
  return {
    ...selection,
    representation: {
      ...(selection.representation || {}),
      [nodeId]: rep,
    },
  };
}

export function pinNode(selection: ContextSelection, nodeId: Id): ContextSelection {
  const pinned = new Set(selection.pinnedNodeIds || []);
  pinned.add(nodeId);
  const excluded = new Set(selection.excludedNodeIds || []);
  excluded.delete(nodeId);
  return {
    ...selection,
    pinnedNodeIds: [...pinned],
    excludedNodeIds: [...excluded],
  };
}

export function unpinNode(selection: ContextSelection, nodeId: Id): ContextSelection {
  return {
    ...selection,
    pinnedNodeIds: (selection.pinnedNodeIds || []).filter((x) => x !== nodeId),
  };
}

export function setExcluded(
  selection: ContextSelection,
  nodeId: Id,
  excluded: boolean
): ContextSelection {
  const set = new Set(selection.excludedNodeIds || []);
  if (excluded) set.add(nodeId);
  else set.delete(nodeId);
  return { ...selection, excludedNodeIds: [...set] };
}

export function resetContextSelection(): ContextSelection {
  return makeInitialContextSelection();
}

export function resolveContext({
  selection,
  mainlinePath,
  rootNodeId,
}: {
  selection: ContextSelection;
  mainlinePath: Id[];
  rootNodeId: Id;
}): ContextRefs {
  const sel = selection || makeInitialContextSelection();
  const base = (mainlinePath || []).filter((id) => id && id !== rootNodeId);

  const excluded = new Set(sel.excludedNodeIds || []);
  const pinned = (sel.pinnedNodeIds || []).filter((id) => id && !excluded.has(id));
  const baseIncluded = base.filter((id) => !excluded.has(id));

  const baseSet = new Set(baseIncluded);
  const pinnedExtra = pinned.filter((id) => !baseSet.has(id));

  const includedNodeIds = [...baseIncluded, ...pinnedExtra];

  const representation: ContextRefs["representation"] = {};
  for (const id of includedNodeIds) {
    const rep = sel.representation?.[id];
    representation[id] = rep || { mode: "raw" };
  }

  const mode: AssetPolicyMode = sel.assetPolicy?.mode || "none";
  return {
    includedNodeIds,
    representation,
    assetPolicy: { mode },
  };
}

export function contextSelectionFromRefs({
  refs,
  mainlinePath,
  rootNodeId,
}: {
  refs: ContextRefs;
  mainlinePath: Id[];
  rootNodeId: Id;
}): ContextSelection {
  const included = new Set((refs?.includedNodeIds || []).filter(Boolean));
  const base = (mainlinePath || []).filter((id) => id && id !== rootNodeId);
  const baseSet = new Set(base);

  // For a given mainline base, "excluded" means: nodes on the mainline that are NOT in the included set.
  const excludedNodeIds = base.filter((id) => !included.has(id));

  // "Pinned" are included nodes that are not part of the mainline base.
  const pinnedNodeIds = (refs?.includedNodeIds || []).filter((id) => id && !baseSet.has(id));

  return {
    pinnedNodeIds: [...new Set(pinnedNodeIds)],
    excludedNodeIds: [...new Set(excludedNodeIds)],
    representation: { ...(refs?.representation || {}) },
    assetPolicy: refs?.assetPolicy?.mode ? { mode: refs.assetPolicy.mode } : { mode: "none" },
  };
}
