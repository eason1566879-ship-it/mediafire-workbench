import Database from 'better-sqlite3';
import type { LibraryFilter, LibraryQuery } from '../domain/library-contracts.js';

export interface SubmissionIndexRow {
  id: string;
  displayName?: string | null;
  projectName: string | null;
  dateValue: string | null;
  price: number | null;
}

const fields = {
  displayName: { value: 'creator_name', sort: 'creator_rank', folded: 'creator_folded' },
  projectName: { value: 'project', sort: 'project_rank', folded: 'project_folded' },
  dateValue: { value: 'observed', sort: 'date_rank', folded: 'date_folded' },
  price: { value: 'price', sort: 'price', folded: '' },
} as const;
type Field = keyof typeof fields;
const isField = (key: string): key is Field => Object.hasOwn(fields, key);
const operators = { eq: '=', neq: '!=', lt: '<', lte: '<=', gt: '>', gte: '>=' } as const;

// Only accelerate canonical months/days. Timestamps and invalid dates retain the full query's validation.
function canonicalDate(value: string): boolean {
  if (!/^\d{4}-\d{2}(?:-\d{2})?$/.test(value)) return false;
  const day = value.length === 7 ? value + '-01' : value;
  const date = new Date(day + 'T00:00:00Z');
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === day;
}

function supportedFilter(filter: LibraryFilter): boolean {
  if (!isField(filter.field)) return false;
  if (filter.op === 'empty' || filter.op === 'not_empty') return true;
  const value = filter.value?.trim();
  if (!value) return false;
  if (filter.field === 'price')
    return Object.hasOwn(operators, filter.op) && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) && Number.isFinite(Number(value));
  if (filter.op === 'contains') return true;
  if (filter.field !== 'dateValue') return filter.op === 'eq' || filter.op === 'neq';
  return Object.hasOwn(operators, filter.op) && canonicalDate(value);
}

/** The entry point validates query shape first. Unsupported comparisons use its full schema/validation path. */
export function supportsSubmissionPage(query: LibraryQuery): boolean {
  return query.dataset === 'submission' && !query.q?.trim() &&
    query.sourceId === undefined && query.creatorId === undefined && query.creatorIds === undefined &&
    query.feishuSheetId === undefined && query.feishuRowKey === undefined &&
    (!query.sort || isField(query.sort.field)) && (query.filters ?? []).every(supportedFilter);
}

// ICU can consider distinct strings equivalent. Equal ranks must fall through to the ID tiebreaker.
function collationRanks(values: (string | null)[], locale?: string) {
  const compare = new Intl.Collator(locale).compare;
  const sorted = [...new Set(values.filter((value): value is string => value !== null))].sort(compare);
  const ranks = new Map<string, number>();
  let rank = 0;
  sorted.forEach((value, index) => {
    if (index && compare(value, sorted[index - 1]) !== 0) rank++;
    ranks.set(value, rank);
  });
  return ranks;
}

// SQLite parameters are Unicode text. Use UTF-16 bytes for exact equality and substring membership,
// including non-BMP characters, NUL and lone surrogate code units just as JavaScript compares them.
function codeUnits(value: string): string {
  // Four hex digits plus a separator keep instr() aligned on UTF-16 code-unit boundaries.
  let encoded = '';
  for (let i = 0; i < value.length; i++) encoded += ':' + value.charCodeAt(i).toString(16).padStart(4, '0');
  return encoded;
}

function indexedText(value: string | null, ranks: Map<string, number>) {
  return value === null ? [null, null, null] : [codeUnits(value), codeUnits(value.toLocaleLowerCase()), ranks.get(value)!];
}

function filterSql(filter: LibraryFilter, bindings: (string | number)[]) {
  const col = fields[filter.field as Field];
  if (filter.op === 'empty') return col.value + ' IS NULL';
  if (filter.op === 'not_empty') return col.value + ' IS NOT NULL';
  const value = filter.value!.trim();
  if (filter.op === 'contains') {
    bindings.push(codeUnits(value.toLocaleLowerCase()));
    return 'instr(' + col.folded + ', ?) > 0';
  }
  bindings.push(filter.field === 'price' ? Number(value) : codeUnits(value));
  return col.value + ' ' + operators[filter.op] + ' ?';
}

/** Disposable reader owned by one revision of the resource list. Rows arrive in the legacy default order. */
export class SubmissionPageIndex {
  private readonly db = new Database(':memory:');
  private readonly total: number;

  constructor(rows: readonly SubmissionIndexRow[]) {
    this.total = rows.length;
    try {
      const names = rows.map(row => row.projectName?.trim() ? row.projectName : null);
      const creators = rows.map(row => row.displayName?.trim() ? row.displayName : null);
      const dates = rows.map(row => row.dateValue?.trim() ? row.dateValue : null);
      const projectRanks = collationRanks(names, 'zh-CN');
      const creatorRanks = collationRanks(creators, 'zh-CN');
      const dateRanks = collationRanks(dates, 'zh-CN');
      const idRanks = collationRanks(rows.map(row => row.id));
      this.db.exec(`CREATE TABLE entries (
        ordinal INTEGER PRIMARY KEY, id TEXT NOT NULL, id_rank INTEGER NOT NULL,
        project TEXT, project_folded TEXT, project_rank INTEGER,
        creator_name TEXT, creator_folded TEXT, creator_rank INTEGER,
        observed TEXT, date_folded TEXT, date_rank INTEGER, price REAL
      )`);
      const insert = this.db.prepare('INSERT INTO entries VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
      this.db.transaction(() => {
        rows.forEach((row, ordinal) => {
          insert.run(ordinal, row.id, idRanks.get(row.id),
            ...indexedText(names[ordinal], projectRanks), ...indexedText(creators[ordinal], creatorRanks),
            ...indexedText(dates[ordinal], dateRanks), row.price);
        });
        for (const { value, sort } of Object.values(fields)) {
          this.db.exec(`CREATE INDEX by_${value} ON entries (${value})`);
          for (const direction of ['ASC', 'DESC'])
            this.db.exec(`CREATE INDEX by_${sort}_${direction} ON entries ((${sort} IS NULL), ${sort} ${direction}, id_rank, ordinal)`);
        }
      })();
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  page(query: LibraryQuery): { ids: string[]; total: number; totalBeforeFilter: number } {
    if (!supportsSubmissionPage(query)) throw new Error('查询超出提报分页索引支持的范围');
    const bindings: (string | number)[] = [];
    const clauses = (query.filters ?? []).map(filter => filterSql(filter, bindings));
    const where = clauses.length ? ' WHERE ' + clauses.join(query.match === 'any' ? ' OR ' : ' AND ') : '';
    let order = 'ordinal';
    if (query.sort) {
      const col = fields[query.sort.field as Field].sort;
      order = `(${col} IS NULL), ${col} ${query.sort.direction === 'desc' ? 'DESC' : 'ASC'}, id_rank, ordinal`;
    }
    const size = query.pageSize ?? 30;
    const ids = this.db.prepare('SELECT id FROM entries' + where + ' ORDER BY ' + order + ' LIMIT ? OFFSET ?')
      .pluck().all(...bindings, size, ((query.page ?? 1) - 1) * size) as string[];
    const total = where ? this.db.prepare('SELECT count(*) FROM entries' + where).pluck().get(...bindings) as number : this.total;
    return { ids, total, totalBeforeFilter: this.total };
  }

  close(): void { this.db.close(); }
}
