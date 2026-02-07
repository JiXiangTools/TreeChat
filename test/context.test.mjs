import test from "node:test";
import assert from "node:assert/strict";

import {
  makeInitialContextSelection,
  contextSelectionFromRefs,
  pinNode,
  setExcluded,
  setRepresentation,
  resolveContext,
} from "../web/dist/src/domain/context.js";

test("resolveContext defaults to mainline path (excluding root)", () => {
  const sel = makeInitialContextSelection();
  const mainlinePath = ["ROOT", "A", "B"];
  const out = resolveContext({ selection: sel, mainlinePath, rootNodeId: "ROOT" });
  assert.deepEqual(out.includedNodeIds, ["A", "B"]);
  assert.equal(out.representation["A"].mode, "raw");
});

test("excludedNodeIds removes nodes from mainline context", () => {
  let sel = makeInitialContextSelection();
  sel = setExcluded(sel, "B", true);
  const out = resolveContext({ selection: sel, mainlinePath: ["ROOT", "A", "B"], rootNodeId: "ROOT" });
  assert.deepEqual(out.includedNodeIds, ["A"]);
});

test("pinnedNodeIds adds extra nodes after mainline nodes", () => {
  let sel = makeInitialContextSelection();
  sel = pinNode(sel, "X");
  const out = resolveContext({ selection: sel, mainlinePath: ["ROOT", "A"], rootNodeId: "ROOT" });
  assert.deepEqual(out.includedNodeIds, ["A", "X"]);
});

test("representation is resolved only for included nodes", () => {
  let sel = makeInitialContextSelection();
  sel = setRepresentation(sel, "A", { mode: "summary", summaryNodeId: "S1" });
  sel = setRepresentation(sel, "X", { mode: "summary", summaryNodeId: "S2" });
  sel = pinNode(sel, "X");
  const out = resolveContext({ selection: sel, mainlinePath: ["ROOT", "A"], rootNodeId: "ROOT" });
  assert.deepEqual(out.representation["A"], { mode: "summary", summaryNodeId: "S1" });
  assert.deepEqual(out.representation["X"], { mode: "summary", summaryNodeId: "S2" });
});

test("contextSelectionFromRefs roundtrips resolveContext (same mainline)", () => {
  let sel = makeInitialContextSelection();
  sel = setRepresentation(sel, "A", { mode: "summary", summaryNodeId: "S1" });
  sel = setExcluded(sel, "B", true);
  sel = pinNode(sel, "X");
  sel = setRepresentation(sel, "X", { mode: "summary", summaryNodeId: "S2" });

  const mainlinePath = ["ROOT", "A", "B", "C"];
  const refs = resolveContext({ selection: sel, mainlinePath, rootNodeId: "ROOT" });
  const sel2 = contextSelectionFromRefs({ refs, mainlinePath, rootNodeId: "ROOT" });
  const refs2 = resolveContext({ selection: sel2, mainlinePath, rootNodeId: "ROOT" });

  assert.deepEqual(refs2.includedNodeIds, refs.includedNodeIds);
  assert.deepEqual(refs2.representation, refs.representation);
});
