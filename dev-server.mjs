import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const WEB_ROOT = join(__dirname, "web", "dist");

const PORT = Number(process.env.PORT || 5179);

const MIME_BY_EXT = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".ico", "image/x-icon"],
  [".json", "application/json; charset=utf-8"],
  [".txt", "text/plain; charset=utf-8"],
]);

function safeJoin(root, urlPath) {
  const path = normalize(urlPath.replaceAll("\\", "/"));
  if (path.includes("..")) return null;
  return join(root, path);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = url.pathname === "/" ? "/index.html" : url.pathname;
    const fullPath = safeJoin(WEB_ROOT, pathname);
    if (!fullPath) {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad path");
      return;
    }

    const data = await readFile(fullPath);
    const ext = extname(fullPath).toLowerCase();

    res.writeHead(200, {
      "Content-Type": MIME_BY_EXT.get(ext) || "application/octet-stream",
      "Cache-Control": "no-store",
    });
    res.end(data);
  } catch (err) {
    // SPA-ish fallback: serve index for unknown routes (helpful for future router usage)
    try {
      const data = await readFile(join(WEB_ROOT, "index.html"));
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(data);
    } catch {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
    }
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`TreeChat dev server running at http://localhost:${PORT}`);
});
