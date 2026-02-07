export type Id = string;

export type NodeRole = "user" | "assistant" | "system";
export type NodeKind = "message" | "summary" | "synthesis";
export type UserMessageState = "draft" | "sent";

export type AssetPolicyMode = "none" | "metadata" | "artifacts" | "raw";

export type LabelValue = boolean | string | number | null;

export interface LabelDefinition {
  key: string;
  name: string;
  type: "boolean" | "enum";
  options?: string[];
  color?: string;
}

export interface LabelsFile {
  schemaVersion: 1;
  labels: LabelDefinition[];
}

export interface ManifestThread {
  id: Id;
  title: string;
  path: string;
  updatedAt: string;
}

export interface ManifestFile {
  schemaVersion: 1;
  workspaceId: Id;
  createdAt: string;
  threads: ManifestThread[];
}

export interface BlobRef {
  id: Id;
  relPath: string; // e.g. "blobs/blob_xxx.pdf"
  mime: string;
  size: number;
  sha256?: string;
}

export interface AttachmentIngestion {
  status: "none" | "pending" | "done" | "error";
  artifactIds: Id[];
  error?: string;
}

export interface NodeAttachment {
  id: Id; // att_...
  originalName: string;
  createdAt: string;
  blob: BlobRef;
  ingestion: AttachmentIngestion;
  // Ephemeral, UI-only (never persisted):
  __objectUrl?: string;
}

export interface NodeContent {
  mime: "text/markdown" | "text/plain";
  text: string;
}

export interface DerivedFrom {
  type: "node";
  sourceNodeIds: Id[];
  // Keep this as a closed union so on-disk provenance stays consistent.
  // Add new values only when we actually persist them.
  method: "llm_summary" | "llm_merge" | "llm_retry" | "user_extract" | "user_edit";
}

export interface ContextRefs {
  includedNodeIds: Id[];
  representation: Record<Id, { mode: "raw" } | { mode: "summary"; summaryNodeId?: Id }>;
  assetPolicy: { mode: AssetPolicyMode };
}

export interface NodeFile {
  schemaVersion: 1;
  id: Id;
  threadId: Id;
  parentId: Id | null;

  role: NodeRole;
  kind: NodeKind;
  // Only meaningful for user message nodes.
  // Draft nodes are for composition.
  // Sent prompts can be edited before they have assistant replies; once answered, prefer "rewrite" (new user node)
  // so existing answers remain unambiguous.
  // Re-generations create new assistant children (answer versions) under the same user node.
  state?: UserMessageState;

  createdAt: string;
  updatedAt: string;

  content: NodeContent;
  attachments: NodeAttachment[];
  labels: Record<string, LabelValue>;

  derivedFrom: DerivedFrom | null;
  contextRefs?: ContextRefs;
}

export interface ThreadIndexEntry {
  parentId: Id | null;
  role: NodeRole;
  kind: NodeKind;
  state?: UserMessageState;
  createdAt: string;
  preview: string;
}

export interface ThreadDerivedIndex {
  summaryBySource: Record<Id, Id>;
  synthesisByKey: Record<string, Id>;
}

export interface ThreadFile {
  schemaVersion: 1;
  threadId: Id;
  title: string;
  rootNodeId: Id;
  mainHeadId: Id;
  updatedAt: string;
  nodeIndex: Record<Id, ThreadIndexEntry>;
  derivedIndex: ThreadDerivedIndex;
  recoveredAt?: string;
}

export interface ArtifactFile {
  schemaVersion: 1;
  id: Id;
  createdAt: string;
  source: { type: "attachment"; attachmentId: Id; blobId: Id };
  kind: "extracted_text" | "ocr_text" | "transcript" | "embedding";
  content: { mime: "text/plain"; text: string } | { mime: "application/json"; json: unknown };
}

export interface ContextSelection {
  pinnedNodeIds: Id[];
  excludedNodeIds: Id[];
  representation: Record<Id, { mode: "raw" } | { mode: "summary"; summaryNodeId?: Id }>;
  assetPolicy: { mode: AssetPolicyMode };
}
