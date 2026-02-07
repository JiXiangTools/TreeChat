import type { NodeRole } from "../domain/types.js";

function normalizeModelRole(role: NodeRole): "user" | "model" {
  if (role === "assistant") return "model";
  if (role === "user") return "user";
  // system is handled by caller as an instruction block.
  return "user";
}

export type GeminiTextBlock = { role: NodeRole; text: string };

export type GeminiContent = {
  role: "user" | "model";
  parts: Array<{ text: string }>;
};

export function toGeminiContents(
  textBlocks: GeminiTextBlock[],
  { systemInstructionText }: { systemInstructionText?: string } = {}
): GeminiContent[] {
  const contents: GeminiContent[] = [];

  const blocks = Array.isArray(textBlocks) ? textBlocks : [];
  for (const b of blocks) {
    const role = normalizeModelRole(b.role);
    const text = String(b.text ?? "");
    if (!text.trim()) continue;
    contents.push({ role, parts: [{ text }] });
  }

  // Single, deterministic strategy: prepend system instruction to the first user content.
  if (systemInstructionText && contents.length > 0) {
    const firstUserIdx = contents.findIndex((c) => c.role === "user");
    const idx = firstUserIdx >= 0 ? firstUserIdx : 0;
    const existing = contents[idx];
    if (existing) {
      contents[idx] = {
        ...existing,
        parts: [
          {
            text:
              `系统指令：\n${systemInstructionText.trim()}\n\n---\n\n` +
              String(existing.parts?.[0]?.text || ""),
          },
        ],
      };
    }
  }

  return contents;
}

export async function geminiGenerateText({
  apiKey,
  model,
  contents,
  generationConfig,
  signal,
}: {
  apiKey: string;
  model: string;
  contents: GeminiContent[];
  generationConfig?: Record<string, unknown>;
  signal?: AbortSignal;
}): Promise<string> {
  if (!apiKey) throw new Error("缺少 Gemini API Key");
  if (!model) throw new Error("缺少模型名称");

  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/` +
    encodeURIComponent(model) +
    `:generateContent`;

  const init: RequestInit = {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      contents,
      generationConfig: generationConfig || { temperature: 0.2 },
    }),
    ...(signal ? { signal } : {}),
  };

  const res = await fetch(url, init);

  const text = await res.text();
  if (!res.ok) {
    const msg = (() => {
      try {
        const j = JSON.parse(text) as { error?: { message?: string } };
        return j?.error?.message || text;
      } catch {
        return text;
      }
    })();
    throw new Error(`Gemini API 调用失败（${res.status}）：${msg}`);
  }

  const j = JSON.parse(text) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const parts = j?.candidates?.[0]?.content?.parts || [];
  const out = parts.map((p) => (typeof p?.text === "string" ? p.text : "")).join("").trim();
  return out;
}

type GeminiModelResponse = {
  name?: string; // e.g. "models/gemini-1.5-pro-latest"
  displayName?: string;
  description?: string;
  inputTokenLimit?: number;
  outputTokenLimit?: number;
  supportedGenerationMethods?: string[];
};

function normalizeModelId(name: string): string {
  const n = String(name || "");
  return n.startsWith("models/") ? n.slice("models/".length) : n;
}

export async function geminiListModels({
  apiKey,
  signal,
}: {
  apiKey: string;
  signal?: AbortSignal;
}): Promise<
  Array<{
    id: string;
    displayName: string;
    description?: string;
    inputTokenLimit?: number;
    outputTokenLimit?: number;
  }>
> {
  if (!apiKey) throw new Error("缺少 Gemini API Key");

  const all: GeminiModelResponse[] = [];
  let pageToken: string | null = null;

  // Page through model listing (bounded to avoid infinite loops on bad responses).
  for (let page = 0; page < 8; page += 1) {
    const url = new URL("https://generativelanguage.googleapis.com/v1beta/models");
    url.searchParams.set("pageSize", "200");
    if (pageToken) url.searchParams.set("pageToken", pageToken);

    const init: RequestInit = {
      method: "GET",
      headers: { "x-goog-api-key": apiKey },
      ...(signal ? { signal } : {}),
    };
    const res = await fetch(url.toString(), init);
    const text = await res.text();
    if (!res.ok) {
      const msg = (() => {
        try {
          const j = JSON.parse(text) as { error?: { message?: string } };
          return j?.error?.message || text;
        } catch {
          return text;
        }
      })();
      throw new Error(`Gemini API 调用失败（${res.status}）：${msg}`);
    }

    const j = JSON.parse(text) as { models?: GeminiModelResponse[]; nextPageToken?: string };
    const models = Array.isArray(j.models) ? j.models : [];
    all.push(...models);

    pageToken = j.nextPageToken || null;
    if (!pageToken) break;
  }

  // Only keep models that can do generateContent.
  const filtered = all.filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"));

  const out = filtered
    .map((m) => {
      const rawName = String(m.name || "");
      const id = normalizeModelId(rawName);
      return {
        id,
        displayName: String(m.displayName || id),
        ...(m.description !== undefined ? { description: m.description } : {}),
        ...(m.inputTokenLimit !== undefined ? { inputTokenLimit: m.inputTokenLimit } : {}),
        ...(m.outputTokenLimit !== undefined ? { outputTokenLimit: m.outputTokenLimit } : {}),
      };
    })
    .filter((m) => m.id);

  // Stable ordering: by displayName then id.
  out.sort((a, b) => {
    const da = a.displayName.toLowerCase();
    const db = b.displayName.toLowerCase();
    if (da < db) return -1;
    if (da > db) return 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  return out;
}
