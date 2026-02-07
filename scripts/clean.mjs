import { rm } from "node:fs/promises";
import { join } from "node:path";

const distDir = join(process.cwd(), "web", "dist");
await rm(distDir, { recursive: true, force: true });
console.log(`Removed ${distDir}`);

