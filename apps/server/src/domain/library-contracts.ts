import type {TagActivitySummary} from './tagging-contracts.js';
/** Manual data workspace. Query scope never depends on visible columns or loaded pages. */
export type LibraryDataset = 'creators'|'suppliers'|'cooperation'|'submission'|'case'|'review'|'source'|'feishu';
export interface LibraryColumnPreferences {columns:string[];widths:Record<string,number>;allColumns:boolean;}
export type LibraryValue = string|number|boolean|null|string[];
export type LibraryColumnType = 'text'|'number'|'date'|'boolean'|'link';
export interface LibraryColumn { key:string; label:string; type:LibraryColumnType; origin:'standard'|'custom'|'original'; defaultVisible:boolean; }
export type LibraryOperator = 'contains'|'eq'|'neq'|'gt'|'gte'|'lt'|'lte'|'empty'|'not_empty';
export interface LibraryFilter { field:string; op:LibraryOperator; value?:string; }
export interface LibraryFilterValuesInput {query:LibraryQuery;field:string;search?:string;limit?:number;}
export interface LibraryFilterValues {values:{value:string;count:number}[];more:boolean;}
export interface LibraryQuery { dataset:LibraryDataset; sourceId?:string; feishuSheetId?:string; feishuRowKey?:string; creatorId?:string; creatorIds?:string[]; q?:string; filters?:LibraryFilter[]; match?:'all'|'any'; sort?:{field:string;direction:'asc'|'desc'}; page?:number; pageSize?:number; }
export interface LibrarySource {id:string;label:string;sheet:string;count:number;}
export interface LibraryRow {id:string;feishuSheetId?:string;feishuRowNo?:number;feishuRowKey?:string;creatorId?:string;tagAccountId?:string;organizationId?:string;factId?:string;latestTagActivity?:TagActivitySummary|null;styleTags?:string[];values:Record<string,LibraryValue>;}
export interface LibraryResult {columns:LibraryColumn[];feishuHeaders?:string[];items:LibraryRow[];total:number;totalBeforeFilter:number;page:number;pageSize:number;sources:LibrarySource[];grain:string;}
export interface LibraryExportInput extends LibraryQuery {columns:string[];}
export interface LibraryViewConfig {query:LibraryQuery;columns:string[];widths?:Record<string,number>;}
export interface LibrarySavedView {id:string;name:string;config:LibraryViewConfig;version:number;updatedAt:string;}
