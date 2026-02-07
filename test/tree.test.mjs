import test from "node:test";
import assert from "node:assert/strict";

import { buildChildrenByParent, pathToRoot, isDescendant, subtreeIds } from "../web/dist/src/domain/tree.js";

test("pathToRoot builds a root-to-leaf path", () => {
  const idx = {
    A: { parentId: null, createdAt: "2026-01-01T00:00:00.000Z" },
    B: { parentId: "A", createdAt: "2026-01-01T00:00:01.000Z" },
    C: { parentId: "B", createdAt: "2026-01-01T00:00:02.000Z" },
  };
  assert.deepEqual(pathToRoot(idx, "C"), ["A", "B", "C"]);
});

test("buildChildrenByParent groups children by parent and sorts by createdAt", () => {
  const idx = {
    A: { parentId: null, createdAt: "2026-01-01T00:00:00.000Z" },
    C: { parentId: "A", createdAt: "2026-01-01T00:00:02.000Z" },
    B: { parentId: "A", createdAt: "2026-01-01T00:00:01.000Z" },
  };
  const m = buildChildrenByParent(idx);
  assert.deepEqual(m.get("A"), ["B", "C"]);
  assert.deepEqual(m.get(null), ["A"]);
});

test("isDescendant returns true only when ancestor is in parent chain", () => {
  const idx = {
    A: { parentId: null },
    B: { parentId: "A" },
    C: { parentId: "B" },
    X: { parentId: null },
  };
  assert.equal(isDescendant(idx, "C", "A"), true);
  assert.equal(isDescendant(idx, "C", "B"), true);
  assert.equal(isDescendant(idx, "B", "C"), false);
  assert.equal(isDescendant(idx, "C", "X"), false);
});

test("subtreeIds returns root plus all descendants (stable order)", () => {
  const idx = {
    A: { parentId: null, createdAt: "2026-01-01T00:00:00.000Z" },
    B: { parentId: "A", createdAt: "2026-01-01T00:00:01.000Z" },
    C: { parentId: "A", createdAt: "2026-01-01T00:00:02.000Z" },
    D: { parentId: "B", createdAt: "2026-01-01T00:00:03.000Z" },
  };
  assert.deepEqual(subtreeIds(idx, "A"), ["A", "B", "D", "C"]);
  assert.deepEqual(subtreeIds(idx, "B"), ["B", "D"]);
});
