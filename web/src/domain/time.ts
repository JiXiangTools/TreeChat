export function nowIso(): string {
  return new Date().toISOString();
}

export function formatIso(iso: string): string {
  try {
    const d = new Date(iso);
    // Keep it compact, local time, no seconds.
    return d.toLocaleString(undefined, {
      year: "numeric",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

