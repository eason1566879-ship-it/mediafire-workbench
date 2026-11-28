/** Account-bound, per-note review. Browser collection is an explicit capability, never inferred from a URL. */
export interface ReviewAccountChoice { creatorId:string; creatorName:string; accountId:string; accountName:string; profileUrl:string|null; }
export interface ReviewCapabilities { browser:{available:boolean;login:'unavailable'|'required'|'ready';message:string}; modelReady:boolean; }
export interface ReviewRule { id:string; version:string; criteria:string[]; }
export interface NoteVerdict { criterion:string; verdict:'match'|'not_match'|'unknown'; reason:string; quote:string; }
export interface ReviewNote {
 id:string; accountId:string; url:string; publishedAt:string; title:string; text:string;
 mediaType:'text_image'|'video'; evidenceKind:'text'|'transcript'; source:'manual';
 status:'pending'|'running'|'ready'|'error'; results:NoteVerdict[]; error:string|null; addedAt:string; analyzedAt:string|null;
}
export interface ReviewAccount extends ReviewAccountChoice { coverage:'unverified'; }
export interface ReviewTask {
 id:string; name:string; projectId:string|null; windowStart:string; windowEnd:string;
 rule:ReviewRule; accounts:ReviewAccount[]; notes:ReviewNote[];
 status:'collecting'|'analyzing'|'reviewed'|'cancelled'|'interrupted'; version:number; createdAt:string; updatedAt:string;
}
export type ReviewTaskSummary=Omit<ReviewTask,'notes'|'accounts'> & {accountCount:number;noteCount:number;readyCount:number;errorCount:number};
export interface CreateReviewTask {name:string; projectId?:string; accountIds:string[]; criteria:string[]; idempotencyKey:string;}
export interface AddReviewNote {version:number;accountId:string;url:string;publishedAt:string;title:string;text:string;mediaType:'text_image'|'video';evidenceKind:'text'|'transcript';}
/** Future trusted local executor; not exposed as an arbitrary callback/write API. No cookies or secrets in task records. */
export interface BrowserReviewConnector {
 status():Promise<ReviewCapabilities['browser']>;
 /** Only starts an interactive login; QR/verification must be completed by the user. */
 openLogin():Promise<{opened:boolean;message:string}>;
 collect(input:{account:ReviewAccount;windowStart:string;windowEnd:string;signal:AbortSignal}):Promise<{
  notes:Array<Omit<ReviewNote,'id'|'status'|'results'|'error'|'addedAt'|'analyzedAt'|'source'>>;
  coverage:'complete'|'partial';reason:string;
 }>;
}
