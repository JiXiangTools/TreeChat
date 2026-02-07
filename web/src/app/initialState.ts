import { makeInitialContextSelection } from "../domain/context.js";
import type { AppState } from "./state.js";
import { emptyModelCatalog } from "../llm/providers.js";

export function initialState(): AppState {
  return {
    workspace: {
      status: "none", // none | opening | open | denied
    },
    manifest: null,
    labels: null,

    currentThreadId: null,
    thread: null, // thread.json
    focusNodeId: null,

    nodeCache: {}, // nodeId -> NodeFile
    nodeErrors: {}, // nodeId -> error string

    contextSelection: makeInitialContextSelection(),

    multiSelect: {
      enabled: false,
      selectedNodeIds: [],
    },

    ui: {
      promoteToMainline: false,
      editingNodeId: null,
      sideCollapsed: false,
    },

    settings: {
      provider: "gemini",
      apiKeys: { gemini: "", deepseek: "" },
      modelByProvider: { gemini: "gemini-2.5-flash-lite", deepseek: "deepseek-chat" },
    },

    llm: {
      modelCatalog: { gemini: emptyModelCatalog(), deepseek: emptyModelCatalog() },
    },

    busy: {
      sending: false,
      summarizing: false,
      synthesizing: false,
    },

    banner: null, // {type:"error"|"info", message:string}
  };
}
