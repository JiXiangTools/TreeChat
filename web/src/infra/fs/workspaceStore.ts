import { ensureDir, readJsonOrNull, writeJson } from "./fsAccess.js";
import { nowIso } from "../../domain/time.js";
import { newId } from "../../domain/ids.js";
import type { LabelsFile, ManifestFile } from "../../domain/types.js";
import { emptyBlobsIndex } from "./blobsIndexStore.js";

const MANIFEST = "manifest.json";
const LABELS = "labels.json";
const BLOBS_INDEX = "blobs.index.json";

export function defaultLabels(): LabelsFile {
  return {
    schemaVersion: 1,
    labels: [
      { key: "knowledge", name: "知识", type: "boolean", color: "#1b7f5a" },
      { key: "bridge", name: "过渡", type: "boolean", color: "#8a8f98" },
    ],
  };
}

export function emptyManifest(): ManifestFile {
  return {
    schemaVersion: 1,
    workspaceId: newId(),
    createdAt: nowIso(),
    threads: [],
  };
}

export class WorkspaceStoreFs {
  dir: FileSystemDirectoryHandle;
  threadsDir!: FileSystemDirectoryHandle;
  blobsDir!: FileSystemDirectoryHandle;
  artifactsDir!: FileSystemDirectoryHandle;

  constructor(dir: FileSystemDirectoryHandle) {
    this.dir = dir;
  }

  async ensureStructure(): Promise<void> {
    this.threadsDir = await ensureDir(this.dir, "threads");
    this.blobsDir = await ensureDir(this.dir, "blobs");
    this.artifactsDir = await ensureDir(this.dir, "artifacts");
  }

  async loadManifest(): Promise<ManifestFile> {
    const m = await readJsonOrNull<ManifestFile>(this.dir, MANIFEST);
    return m || emptyManifest();
  }

  async saveManifest(manifest: ManifestFile): Promise<void> {
    await writeJson(this.dir, MANIFEST, manifest);
  }

  async loadLabels(): Promise<LabelsFile> {
    const l = await readJsonOrNull<LabelsFile>(this.dir, LABELS);
    return l || defaultLabels();
  }

  async saveLabels(labels: LabelsFile): Promise<void> {
    await writeJson(this.dir, LABELS, labels);
  }

  async initWorkspace(): Promise<void> {
    await this.ensureStructure();
    const m = await readJsonOrNull<ManifestFile>(this.dir, MANIFEST);
    if (!m) await this.saveManifest(emptyManifest());
    const l = await readJsonOrNull<LabelsFile>(this.dir, LABELS);
    if (!l) await this.saveLabels(defaultLabels());
    try {
      const b = await readJsonOrNull<{ schemaVersion: 1 }>(this.dir, BLOBS_INDEX);
      if (!b) await writeJson(this.dir, BLOBS_INDEX, emptyBlobsIndex());
    } catch {
      // Index is an optional helper; don't brick the workspace if it's corrupt.
      await writeJson(this.dir, BLOBS_INDEX, emptyBlobsIndex());
    }
  }
}
