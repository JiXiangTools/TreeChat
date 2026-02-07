import type { ContextSelection, Id, LabelsFile, ManifestFile, NodeFile, ThreadFile } from "../domain/types.js";
import type { ModelCatalogState, ProviderId } from "../llm/providers.js";

export type WorkspaceStatus = "none" | "opening" | "open" | "denied";

export type Banner = { type: "error" | "info"; message: string } | null;

export interface AppState {
  workspace: { status: WorkspaceStatus };

  manifest: ManifestFile | null;
  labels: LabelsFile | null;

  currentThreadId: Id | null;
  thread: ThreadFile | null;
  focusNodeId: Id | null;

  nodeCache: Record<Id, NodeFile>;
  nodeErrors: Record<Id, string>;

  contextSelection: ContextSelection;

  multiSelect: {
    enabled: boolean;
    selectedNodeIds: Id[];
  };

  ui: {
    // When enabled, the newest assistant reply becomes the mainline head automatically.
    promoteToMainline: boolean;
    // When set, the focused user node renders in "edit mode" (textarea).
    // We keep this in UI state (not persisted) so editing remains an explicit action.
    editingNodeId: Id | null;
    // Collapse the right-side tool panel to give the canvas full width.
    sideCollapsed: boolean;
  };

  settings: {
    provider: ProviderId;
    apiKeys: Record<ProviderId, string>;
    modelByProvider: Record<ProviderId, string>;
  };

  llm: {
    modelCatalog: Record<ProviderId, ModelCatalogState>;
  };

  busy: {
    sending: boolean;
    summarizing: boolean;
    synthesizing: boolean;
  };

  banner: Banner;
}
