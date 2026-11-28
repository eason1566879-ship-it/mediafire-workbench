/** Local unfinished work. Credentials and external-send consent are never persisted here. */
export interface AiWorkspaceDraft {
  chatText: string;
  criteria: string;
  runName: string;
  creatorIds: string[];
  projectId: string;
  sourceQuestion: string;
  sourceUnresolved: string[];
  conversationId: string;
  tab: 'chat' | 'tagging';
}
export interface UiDraft {
  key: 'ai-workspace';
  value: AiWorkspaceDraft | null;
  version: number;
  updatedAt: string | null;
}
export interface SaveUiDraftInput { value: AiWorkspaceDraft; version: number; }
