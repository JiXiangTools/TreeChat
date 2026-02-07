import { ensureDir, getFileOrNull, readFileText, writeJson } from "./fsAccess.js";
import type { ArtifactFile, Id } from "../../domain/types.js";

export class ArtifactStoreFs {
  workspaceDir: FileSystemDirectoryHandle;
  artifactsDir: FileSystemDirectoryHandle | null;

  constructor(workspaceDir: FileSystemDirectoryHandle) {
    this.workspaceDir = workspaceDir;
    this.artifactsDir = null;
  }

  async ensureStructure(): Promise<void> {
    this.artifactsDir = await ensureDir(this.workspaceDir, "artifacts");
  }

  async getArtifact(artifactId: Id): Promise<ArtifactFile | null> {
    if (!this.artifactsDir) await this.ensureStructure();
    if (!this.artifactsDir) return null;
    const fh = await getFileOrNull(this.artifactsDir, `${artifactId}.json`);
    if (!fh) return null;
    const text = await readFileText(fh);
    return JSON.parse(text) as ArtifactFile;
  }

  async putArtifact(artifact: ArtifactFile): Promise<void> {
    if (!this.artifactsDir) await this.ensureStructure();
    if (!this.artifactsDir) return;
    await writeJson(this.artifactsDir, `${artifact.id}.json`, artifact);
  }
}

