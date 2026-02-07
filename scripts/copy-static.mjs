import { mkdir, readdir, copyFile } from "node:fs/promises";
import { join } from "node:path";

const SRC = join(process.cwd(), "web", "public");
const DEST = join(process.cwd(), "web", "dist");

async function copyDir(srcDir, destDir) {
  await mkdir(destDir, { recursive: true });
  const entries = await readdir(srcDir, { withFileTypes: true });
  for (const ent of entries) {
    const src = join(srcDir, ent.name);
    const dest = join(destDir, ent.name);
    if (ent.isDirectory()) {
      await copyDir(src, dest);
    } else if (ent.isFile()) {
      await mkdir(destDir, { recursive: true });
      await copyFile(src, dest);
    }
  }
}

await mkdir(DEST, { recursive: true });
await copyDir(SRC, DEST);
console.log(`Copied static files: ${SRC} -> ${DEST}`);
