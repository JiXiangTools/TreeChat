import { ensureDir } from "./fsAccess.js";
import { newId } from "../../domain/ids.js";
import { nowIso } from "../../domain/time.js";
import type { BlobRef } from "../../domain/types.js";
import type { BlobsIndexStoreFs } from "./blobsIndexStore.js";

function extFromName(name: unknown): string {
  const base = String(name || "");
  const i = base.lastIndexOf(".");
  if (i <= 0 || i === base.length - 1) return "bin";
  const ext = base.slice(i + 1).toLowerCase();
  if (!/^[a-z0-9]{1,10}$/.test(ext)) return "bin";
  return ext;
}

export class AttachmentStoreFs {
  workspaceDir: FileSystemDirectoryHandle;
  blobsDir: FileSystemDirectoryHandle;
  blobsIndexStore: BlobsIndexStoreFs | null;

  constructor(
    workspaceDir: FileSystemDirectoryHandle,
    blobsDir: FileSystemDirectoryHandle,
    blobsIndexStore: BlobsIndexStoreFs | null
  ) {
    this.workspaceDir = workspaceDir;
    this.blobsDir = blobsDir;
    this.blobsIndexStore = blobsIndexStore;
  }

  async ensureStructure(): Promise<void> {
    this.blobsDir = await ensureDir(this.workspaceDir, "blobs");
  }

  async importFiles(files: File[]): Promise<BlobRef[]> {
    const blobRefs: BlobRef[] = [];
    const createdAt = nowIso();

    for (const f of files) {
      const blobId = `blob_${newId()}`;
      const ext = extFromName(f.name);
      const fileName = `${blobId}.${ext}`;
      const fh = await this.blobsDir.getFileHandle(fileName, { create: true });

      const w = await fh.createWritable();
      // Writing the File directly allows streaming in some browsers.
      await w.write(f);
      await w.close();

      const relPath = `blobs/${fileName}`;
      const ref: BlobRef = {
        id: blobId,
        relPath,
        mime: f.type || "application/octet-stream",
        size: f.size,
      };
      blobRefs.push(ref);
      if (this.blobsIndexStore) await this.blobsIndexStore.upsert(ref, { createdAt });
    }
    return blobRefs;
  }

  async openBlob(blobRef: { relPath: string }): Promise<File> {
    const name = String(blobRef.relPath || "").replace(/^blobs\//, "");
    const fh = await this.blobsDir.getFileHandle(name, { create: false });
    return await fh.getFile();
  }

  toObjectUrl(file: File): string {
    return URL.createObjectURL(file);
  }

  revokeObjectUrl(url: string): void {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
  }
}

