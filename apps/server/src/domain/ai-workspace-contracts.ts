import type {LibraryQuery,LibraryResult} from './library-contracts.js';
import type {ProjectStatus} from './types.js';
export interface AiWorkspaceStatus {configured:boolean;enabled:boolean;model:string;contentMode:'public_page';contentNotice:string;}
export interface AiChatPlan {
 query:LibraryQuery;explanation:string;unresolved:string[];action?:'prepare_tagging';
 taggingScope?:LibraryQuery;taggingCreatorIds?:string[];
}
export interface AiChatMessage {
 id:string;role:'user'|'assistant';text:string;createdAt:string;plan?:AiChatPlan;result?:LibraryResult;error?:string;
 replyKind?:'answer'|'clarification';
 searchScope?:LibraryQuery|null;
 taggingEnabled?:boolean;businessEnabled?:boolean;
 discussedCreators?:{id:string;name:string}[];
 localFacts?:{dataset:LibraryQuery['dataset'];fields:string[];creatorId?:string;sources?:{dataset:LibraryQuery['dataset'];fields:string[]}[]};
 clarification?:{scope:LibraryQuery;options:{label:string;query:LibraryQuery}[];defaultIndex?:number};
 modelCalls?:number;lastInputTokens?:number;
 model?:string;usage?:{inputTokens:number;outputTokens:number;cacheReadTokens?:number;cacheWriteTokens?:number;reasoningTokens?:number};historyMessageCount?:number;contextWindow?:number|null;
}
export interface AiConversation {
 id:string;title:string;createdAt:string;updatedAt:string;messages?:AiChatMessage[];hasMoreMessages?:boolean;
 projectId?:string;projectStatus?:ProjectStatus|'unavailable';profileId?:string;
}
export interface AiEvidence {id:string;creatorId:string;url:string;title:string;text:string;publishedAt:string|null;capturedAt:string;source:'manual'|'public_page';}
export type CriterionVerdict='match'|'not_match'|'unknown';
export interface AiCriterionResult {criterion:string;verdict:CriterionVerdict;reason:string;evidence:{id:string;quote:string;url:string}[];taxonomyVersion?:string;suggestedTagEvidence?:{tag:string;evidenceId:string;quote:string}[];}
export interface AiCreatorAnalysis {id:string;runId:string;creatorId:string;creatorName:string;status:'queued'|'running'|'ready'|'error'|'cancelled';error?:string;results:AiCriterionResult[];suggestedTags:string[];eligibleSuggestedTags?:string[];acceptedTags:string[];evidence:AiEvidence[];coverage:string;version:number;updatedAt:string;}
export interface AiAnalysisRun {id:string;name:string;projectId:string|null;criteria:string[];creatorIds:string[];status:'queued'|'running'|'completed'|'cancelled';createdAt:string;updatedAt:string;items?:AiCreatorAnalysis[];}
export interface CreateAnalysisInput {name:string;projectId?:string;creatorIds:string[];criteria:string[];consent:boolean;idempotencyKey:string;}
export interface SaveEvidenceInput {creatorId:string;url:string;title:string;text:string;publishedAt?:string;idempotencyKey:string;}
export interface ContentReadResult {items:Omit<AiEvidence,'id'|'creatorId'|'capturedAt'>[];coverage:string;}
export type AiJsonCaller=(system:string,input:unknown)=>Promise<Record<string,unknown>>;
