import type { NodeRole } from "../domain/types.js";
import { nowIso } from "../domain/time.js";
import { geminiGenerateText, geminiListModels, toGeminiContents } from "./gemini.js";
import { deepseekGenerateText, deepseekListModels, toDeepseekMessages } from "./deepseek.js";

export type ProviderId = "gemini" | "deepseek";

export interface LlmTextBlock {
  role: NodeRole;
  text: string;
}

export interface LlmModelInfo {
  // Model id string to send back to the provider (e.g. "gemini-2.5-flash-lite", "deepseek-chat").
  id: string;
  displayName: string;
  description?: string;
  inputTokenLimit?: number;
  outputTokenLimit?: number;
}

export type ModelCatalogStatus = "idle" | "loading" | "loaded" | "error";

export interface ModelCatalogState {
  status: ModelCatalogStatus;
  items: LlmModelInfo[];
  fetchedAt: string | null;
  error: string | null;
}

export interface LlmProvider {
  id: ProviderId;
  displayName: string;
  listModels(args: { apiKey: string; signal?: AbortSignal }): Promise<LlmModelInfo[]>;
  generateText(args: {
    apiKey: string;
    model: string;
    textBlocks: LlmTextBlock[];
    systemInstructionText?: string;
    generationConfig?: Record<string, unknown>;
    signal?: AbortSignal;
  }): Promise<string>;
}

const geminiProvider: LlmProvider = {
  id: "gemini",
  displayName: "Gemini（Google AI Studio）",
  async listModels({ apiKey, signal }) {
    return geminiListModels(signal ? { apiKey, signal } : { apiKey });
  },
  async generateText({ apiKey, model, textBlocks, systemInstructionText, generationConfig, signal }) {
    const contents = toGeminiContents(textBlocks, systemInstructionText ? { systemInstructionText } : {});
    const args = {
      apiKey,
      model,
      contents,
      ...(generationConfig ? { generationConfig } : {}),
      ...(signal ? { signal } : {}),
    };
    return geminiGenerateText(args);
  },
};

const deepseekProvider: LlmProvider = {
  id: "deepseek",
  displayName: "DeepSeek",
  async listModels({ apiKey, signal }) {
    return deepseekListModels(signal ? { apiKey, signal } : { apiKey });
  },
  async generateText({ apiKey, model, textBlocks, systemInstructionText, generationConfig, signal }) {
    const messages = toDeepseekMessages(textBlocks, systemInstructionText ? { systemInstructionText } : {});
    return deepseekGenerateText({
      apiKey,
      model,
      messages,
      ...(generationConfig ? { generationConfig } : {}),
      ...(signal ? { signal } : {}),
    });
  },
};

const PROVIDERS: Record<ProviderId, LlmProvider> = {
  gemini: geminiProvider,
  deepseek: deepseekProvider,
};

export function listProviders(): LlmProvider[] {
  return Object.values(PROVIDERS);
}

export function getProvider(id: ProviderId): LlmProvider {
  return PROVIDERS[id] || PROVIDERS.gemini;
}

export function emptyModelCatalog(): ModelCatalogState {
  return { status: "idle", items: [], fetchedAt: null, error: null };
}

export function loadedCatalog(items: LlmModelInfo[]): ModelCatalogState {
  return { status: "loaded", items, fetchedAt: nowIso(), error: null };
}

export function loadingCatalog(prev: ModelCatalogState | null): ModelCatalogState {
  return { status: "loading", items: prev?.items || [], fetchedAt: prev?.fetchedAt || null, error: null };
}

export function errorCatalog(prev: ModelCatalogState | null, error: string): ModelCatalogState {
  return { status: "error", items: prev?.items || [], fetchedAt: prev?.fetchedAt || null, error };
}
