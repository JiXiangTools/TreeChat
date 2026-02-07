import { readJsonOrNull, writeJson } from "./fsAccess.js";
import { nowIso } from "../../domain/time.js";
import type { BlobRef, Id } from "../../domain/types.js";

const BLOBS_INDEX_FILE = "blobs.index.json";

export interface BlobsIndexEntry {
  relPath: string;
  mime: string;
  size: number;
  createdAt: string;
  sha256?: string;
}

export interface BlobsIndexFile {
  schemaVersion: 1;
  blobs: Record<Id, BlobsIndexEntry>;
}

export function emptyBlobsIndex(): BlobsIndexFile {
  return { schemaVersion: 1, blobs: {} };
}

export class BlobsIndexStoreFs {
  workspaceDir: FileSystemDirectoryHandle;

  constructor(workspaceDir: FileSystemDirectoryHandle) {
    this.workspaceDir = workspaceDir;
  }

  async load(): Promise<BlobsIndexFile> {
    try {
      const idx = await readJsonOrNull<BlobsIndexFile>(this.workspaceDir, BLOBS_INDEX_FILE);
      return idx || emptyBlobsIndex();
    } catch {
      // Optional helper index; treat corruption as "missing".
      return emptyBlobsIndex();
    }
  }

  async save(index: BlobsIndexFile): Promise<void> {
    await writeJson(this.workspaceDir, BLOBS_INDEX_FILE, index);
  }

  async upsert(blob: BlobRef, { createdAt }: { createdAt?: string } = {}): Promise<void> {
    const idx = await this.load();
    const prev = idx.blobs?.[blob.id];
    const sha256 = blob.sha256 ?? prev?.sha256;
    const next: BlobsIndexFile = {
      ...idx,
      blobs: {
        ...(idx.blobs || {}),
        [blob.id]: {
          ...(prev || {}),
          relPath: blob.relPath,
          mime: blob.mime,
          size: blob.size,
          createdAt: createdAt || prev?.createdAt || nowIso(),
          ...(sha256 !== undefined ? { sha256 } : {}),
        },
      },
    };
    await this.save(next);
  }
}
