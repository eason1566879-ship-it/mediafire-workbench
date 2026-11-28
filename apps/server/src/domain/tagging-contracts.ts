import {reviewWindow} from './review-window.js';

export interface TagAccount {creatorId:string;creatorName:string;accountId:string;accountName:string;profileUrl:string|null;}
export interface TagBrowserStatus {available:boolean;running:boolean;message:string;}
export interface RecentNote {id:string;url:string;title:string;text:string;publishedAt:string;mediaType:'text_image'|'video';}
export interface TagReadSettings {mode:'interval'|'manual';intervalSeconds:number;}
export type TagReadScope='recent'|'sample';
export type TagActivity='recent'|'no_recent'|'sample_no_recent'|'unknown';
export interface TagActivitySummary {
 accountId:string;accountName:string;activity:TagActivity;scope:TagReadScope;
 windowStart:string;windowEnd:string;checkedAt:string;checkedPublishedAt?:string;
}
export function noPublicationLabel(observation:Pick<TagActivitySummary,'activity'|'scope'|'windowStart'|'windowEnd'>|null|undefined,now=new Date()):string|null{
 if(observation?.scope!=='recent'||observation.activity!=='no_recent')return null;
 const {windowStart,windowEnd}=observation;
 if(!/^\d{4}-\d{2}-\d{2}$/.test(windowEnd))return null;
 const end=new Date(windowEnd+'T00:00:00Z');
 if(!Number.isFinite(end.getTime())||end.toISOString().slice(0,10)!==windowEnd||reviewWindow(end).windowStart!==windowStart)return null;
 const today=reviewWindow(now).windowEnd;
 if(windowEnd>today)return null;
 return windowEnd===today?'近30天无发布':`截至 ${windowEnd} 的30天无发布`;
}
export interface TagReadControls {
 signal:AbortSignal;
 beforeDetail:()=>Promise<void>;
 detailLimit?:1;
 allowSample?:boolean;
 sampleSufficient?:(notes:RecentNote[])=>Promise<boolean>;
}
export interface TagNextNote {requestId:string;accountId:string;}
export interface RecentNotes {notes:RecentNote[];coverage:string;complete:boolean;scope?:TagReadScope;activity?:TagActivity;}
export interface TagNoteResult extends RecentNote {tags:string[];reason:string;quote:string;}
export interface TagVersion {id:string;creatorId:string;accountId:string;runId:string;tags:string[];createdAt:string;windowStart:string;windowEnd:string;coverage:string;notes:TagNoteResult[];scope?:TagReadScope;activity?:TagActivity;taxonomyVersion?:string;}
export interface TagItem extends TagAccount {status:'queued'|'reading'|'analyzing'|'ready'|'noted'|'error'|'cancelled';error:string|null;tags:string[];versionId:string|null;noteCount:number;analyzedCount?:number;coverage:string;scope?:TagReadScope;activity?:TagActivity;checkedAt?:string;attemptedCount?:number;checkedPublishedAt?:string;}
export interface TagRun {id:string;projectId:string|null;status:'queued'|'running'|'completed'|'cancelled'|'interrupted';createdAt:string;updatedAt:string;windowStart:string;windowEnd:string;items:TagItem[];readSettings?:TagReadSettings;nextNote?:TagNextNote;sampleConsent?:boolean;detailLimit?:1;}
export type ExpectedTagAccount=Pick<TagAccount,'accountId'|'creatorId'|'profileUrl'>;
export interface CreateTagRun {accountIds:string[];expectedAccounts?:ExpectedTagAccount[];projectId?:string;consent:boolean;sampleConsent?:boolean;readSettings?:TagReadSettings;detailLimit?:1;idempotencyKey:string;}
export interface TaggingStatus {modelReady:boolean;browser:TagBrowserStatus;}
export interface ImportCreatorSummary {total:number;newCount:number;existingCount:number;}
export interface RosterBatch {id:string;name:string;createdAt:string;total:number;newCount:number;existingCount:number;unknownCount:number;}
export interface RosterAccountTagResult {accountId:string;accountName:string;platformUserId?:string;tags:string[];lastTaggedAt:string|null;latestTagActivity?:TagActivitySummary;}
export interface ProjectRosterItem {creatorId:string;creatorName:string;tagAccountId?:string;aliases?:string[];accountNames?:string[];accountSearchIds?:string[];accountTagResults?:RosterAccountTagResult[];opportunityId:string;cooperationIds:string[];originalTags:string[];aiTags:string[];lastTaggedAt:string|null;latestTagActivity?:TagActivitySummary|null;firstImportedAt:string|null;intake:'new'|'existing'|'unknown';submitted:boolean;confirmed:boolean;batchIds:string[];}
export interface ProjectRoster {items:ProjectRosterItem[];batches:RosterBatch[];counts:{total:number;pending:number;submitted:number;confirmed:number;target:number|null;gap:number|null};}
export interface ProjectResourceCandidates {
 items:{creatorId:string;creatorName:string;matchedName?:string}[];
 total:number;
}
export interface ProjectTagPickerResult {
 options:{label:string;count:number}[];
 items:{creatorId:string;creatorName:string;inProject:boolean;accounts:{accountId:string;accountName:string;tags:string[]}[]}[];
 total:number;
 inProject:number;
 page:number;
 pageSize:number;
}
