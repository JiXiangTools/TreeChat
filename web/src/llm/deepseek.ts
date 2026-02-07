import type { NodeRole } from "../domain/types.js";

const DEEPSEEK_BASE_URL = "https://api.deepseek.com";

type DeepseekMessage = {
  role: "system" | "user" | "assistant";
  content: string;
  name?: string;
};

function normalizeRole(role: NodeRole): DeepseekMessage["role"] {
  if (role === "assistant") return "assistant";
  if (role === "user") return "user";
  return "system";
}

export function toDeepseekMessages(
  textBlocks: Array<{ role: NodeRole; text: string }>,
  { systemInstructionText }: { systemInstructionText?: string } = {}
): DeepseekMessage[] {
  const messages: DeepseekMessage[] = [];

  const sys = String(systemInstructionText || "").trim();
  if (sys) messages.push({ role: "system", content: sys });

  for (const b of Array.isArray(textBlocks) ? textBlocks : []) {
    const content = String(b?.text ?? "");
    if (!content.trim()) continue;
    messages.push({ role: normalizeRole(b.role), content });
  }

  return messages;
}

export async function deepseekGenerateText({
  apiKey,
  model,
  messages,
  generationConfig,
  signal,
}: {
  apiKey: string;
  model: string;
  messages: DeepseekMessage[];
  generationConfig?: Record<string, unknown>;
  signal?: AbortSignal;
}): Promise<string> {
  if (!apiKey) throw new Error("缺少 DeepSeek API Key");
  if (!model) throw new Error("缺少模型名称");

  const temperature =
    generationConfig && typeof generationConfig.temperature === "number" ? generationConfig.temperature : undefined;

  const body: Record<string, unknown> = {
    model,
    messages,
    stream: false,
    ...(typeof temperature === "number" ? { temperature } : {}),
  };

  const init: RequestInit = {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  };

  const res = await fetch(`${DEEPSEEK_BASE_URL}/chat/completions`, init);
  const text = await res.text();
  if (!res.ok) {
    const msg = (() => {
      try {
        const j = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
        if (typeof j?.error === "string") return j.error;
        return (j as { error?: { message?: string } })?.error?.message || j?.message || text;
      } catch {
        return text;
      }
    })();
    throw new Error(`DeepSeek API 调用失败（${res.status}）：${msg}`);
  }

  const j = JSON.parse(text) as {
    choices?: Array<{ message?: { content?: string; reasoning_content?: string } }>;
  };
  const out = String(j?.choices?.[0]?.message?.content || "").trim();
  return out;
}

type DeepseekModel = {
  id?: string;
  object?: string;
  owned_by?: string;
};

export async function deepseekListModels({
  apiKey,
  signal,
}: {
  apiKey: string;
  signal?: AbortSignal;
}): Promise<Array<{ id: string; displayName: string }>> {
  if (!apiKey) throw new Error("缺少 DeepSeek API Key");

  const init: RequestInit = {
    method: "GET",
    headers: { Authorization: `Bearer ${apiKey}` },
    ...(signal ? { signal } : {}),
  };
  const res = await fetch(`${DEEPSEEK_BASE_URL}/models`, init);
  const text = await res.text();
  if (!res.ok) {
    const msg = (() => {
      try {
        const j = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
        if (typeof j?.error === "string") return j.error;
        return (j as { error?: { message?: string } })?.error?.message || j?.message || text;
      } catch {
        return text;
      }
    })();
    throw new Error(`DeepSeek API 调用失败（${res.status}）：${msg}`);
  }

  const j = JSON.parse(text) as { object?: string; data?: DeepseekModel[] };
  const data = Array.isArray(j.data) ? j.data : [];
  const out = data
    .map((m) => {
      const id = String(m?.id || "").trim();
      if (!id) return null;
      return { id, displayName: id };
    })
    .filter(Boolean) as Array<{ id: string; displayName: string }>;

  out.sort((a, b) => (a.displayName < b.displayName ? -1 : a.displayName > b.displayName ? 1 : a.id < b.id ? -1 : 1));
  return out;
}

