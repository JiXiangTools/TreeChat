export async function ensureDir(
  parentDir: FileSystemDirectoryHandle,
  name: string
): Promise<FileSystemDirectoryHandle> {
  return parentDir.getDirectoryHandle(name, { create: true });
}

export async function ensureFile(
  parentDir: FileSystemDirectoryHandle,
  name: string
): Promise<FileSystemFileHandle> {
  return parentDir.getFileHandle(name, { create: true });
}

export async function getFileOrNull(
  parentDir: FileSystemDirectoryHandle,
  name: string
): Promise<FileSystemFileHandle | null> {
  try {
    return await parentDir.getFileHandle(name, { create: false });
  } catch {
    return null;
  }
}

export async function readFileText(fileHandle: FileSystemFileHandle): Promise<string> {
  const f = await fileHandle.getFile();
  return await f.text();
}

export async function writeFileText(fileHandle: FileSystemFileHandle, text: string): Promise<void> {
  const w = await fileHandle.createWritable();
  await w.write(text);
  await w.close();
}

export async function readJsonOrNull<T>(
  parentDir: FileSystemDirectoryHandle,
  name: string
): Promise<T | null> {
  const fh = await getFileOrNull(parentDir, name);
  if (!fh) return null;
  const text = await readFileText(fh);
  try {
    return JSON.parse(text) as T;
  } catch (err) {
    const e = new Error(`JSON 解析失败：${name}`);
    (e as Error & { cause?: unknown }).cause = err;
    throw e;
  }
}

export async function writeJson(
  parentDir: FileSystemDirectoryHandle,
  name: string,
  obj: unknown
): Promise<void> {
  const fh = await parentDir.getFileHandle(name, { create: true });
  const text = JSON.stringify(obj, null, 2);
  await writeFileText(fh, text + "\n");
}

export type DirEntry = {
  name: string;
  handle: FileSystemHandle;
  kind: FileSystemHandleKind;
};

export async function listDirEntries(dirHandle: FileSystemDirectoryHandle): Promise<DirEntry[]> {
  const out: DirEntry[] = [];
  for await (const [name, handle] of dirHandle.entries()) {
    out.push({ name, handle, kind: handle.kind });
  }
  out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return out;
}

export async function requestReadWritePermission(
  dirHandle: FileSystemDirectoryHandle
): Promise<PermissionState> {
  const q = await dirHandle.queryPermission?.({ mode: "readwrite" });
  if (q === "granted") return "granted";
  const r = await dirHandle.requestPermission?.({ mode: "readwrite" });
  return r || "denied";
}
