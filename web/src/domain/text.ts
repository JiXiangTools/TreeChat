export function clampText(s: unknown, maxLen: number): string {
  const str = String(s ?? "");
  if (str.length <= maxLen) return str;
  return str.slice(0, Math.max(0, maxLen - 1)).trimEnd() + "\u2026";
}

export function previewFromMarkdown(md: unknown, maxLen = 120): string {
  // Cheap preview: strip code fences and markdown syntax lightly.
  const s = String(md ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "[image]")
    .replace(/\[[^\]]+\]\([^)]+\)/g, "[link]")
    .replace(/[*_>#-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return clampText(s, maxLen);
}

export function formatBytes(n: unknown): string {
  const num = Number(n);
  if (!Number.isFinite(num) || num < 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"] as const;
  let i = 0;
  let v = num;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  const digits = i === 0 ? 0 : v >= 10 ? 1 : 2;
  return `${v.toFixed(digits)} ${units[i]}`;
}

