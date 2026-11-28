/** RD1 shared wire contracts. Money is integer CNY cents; null never means zero. */
import type { CommunicationStatus, ContentType, TaxBasis, Platform, ProjectDTO } from './types.js';
export type { CommunicationStatus, ContentType, TaxBasis, Platform, ProjectDTO };
export interface Page<T> { items: T[]; total: number; page: number; pageSize: number }
export interface SourceRef { fileHash?: string; sheet?: string; row?: number; columnGroup?: string; observedAt?: string | null; note?: string }
export interface Account {
  id: string; creatorId: string; platform: Platform; namespace: string; platformUserId: string | null;
  profileUrl: string | null; nickname: string; followers: number | null; followersObservedAt: string | null;
}
export interface Resource {
  id: string; displayName: string; tags: string[]; note: string | null; assetStatus: 'library'|'temporary';
  archived: boolean; version: number; accounts: Account[];
}
export interface Supplier { id: string; name: string; type: string | null; note: string | null; version: number; profile: Record<string, unknown> }
export type FactKind = 'cooperation'|'submission'|'case'|'review';
export interface Fact {
  id: string; kind: FactKind; creatorId: string | null; accountId: string | null; organizationId: string | null;
  title: string; projectName: string | null; dateValue: string | null; datePrecision: 'date'|'month'|'unknown';
  priceCents: number | null; rebate: number | null; workUrl: string | null; reason: string | null;
  tags: string[]; payload: Record<string, unknown>; sources: SourceRef[]; version: number; retractedAt: string | null;
}
export interface Cooperation {
  id: string; opportunityId: string; projectId: string; creatorId: string; creatorName: string;
  sequence: number; title: string; communicationStatus: CommunicationStatus; primaryContactId: string | null;
  archived: boolean; version: number; deliverables: Delivery[]; nextAction: Action | null;
}
export interface Delivery { id: string; cooperationId: string; accountId: string | null; contentType: ContentType; quantity: number; intendedSchedule: string | null; conditions: string | null; locked: boolean; cancelled: boolean }
export interface Action { id: string; cooperationId: string; text: string; dueAt: string | null; status: 'todo'|'done'|'cancelled' }
export interface FollowupInput {
  summary: string; contactId?: string | null; occurredAt?: string; channel?: string;
  actionDecision: 'keep'|'replace'|'complete'|'cancel'; nextAction?: { text: string; dueAt?: string | null };
  version: number; idempotencyKey: string;
  quoteDraft?: Omit<QuoteInput,'cooperationId'|'version'|'idempotencyKey'>;
}
export interface QuoteGroup { quoteId: string; deliverableIds: string[]; clientPriceCents: number; clientTaxBasis: TaxBasis; clientBasis: string; creatorBasis: string }
export interface ConfirmationInput { cooperationId: string; quoteGroups: QuoteGroup[]; schedule: string; terms?: string; version: number; idempotencyKey: string }
export interface QuoteInput {
  cooperationId: string; providerName: string; providerOrgId?: string | null; providerContactId?: string | null;
  pricingMode: 'itemized'|'package'; deliverableIds: string[]; lines?: {deliverableId: string; quantity: number; unitPriceCents: number}[];
  packageAmountCents?: number | null; taxBasis: TaxBasis; validUntil?: string | null; conditions?: string; rebate?:number|null;
  zeroPriceReason?: string; status?: 'draft'|'valid'; version: number; idempotencyKey: string;
}
export type ImportPurpose = 'creator'|'supplier'|'cooperation'|'submission'|'review'|'case'|'candidate';
export interface SheetConfig {
  sheet: string; purpose: ImportPurpose; headerRow: number; mapping: Record<string,string>;
  platform?: Platform; namespace?: string; units?: Record<string,string>; projectId?: string;
  unknownColumns?: 'preserve'|'ignore'; columnGroups?: Record<string,string>[];
}
export interface ImportDecision { rowKey: string; action: 'link'|'new'|'skip'; creatorId?: string; organizationId?: string; overwrite?: string[]; ignoreGroups?: number[] }
