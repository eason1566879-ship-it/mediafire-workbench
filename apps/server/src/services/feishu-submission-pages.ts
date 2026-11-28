import type {LibraryColumn, LibraryFilter, LibraryQuery, LibraryRow, LibraryValue} from '../domain/library-contracts.js';
import {err} from '../domain/errors.js';

type Cell = LibraryValue | undefined;
type Test = (filter: LibraryFilter, column: LibraryColumn) => (cell: Cell) => boolean;
type IndexedColumn = {definition: LibraryColumn; cells: Cell[]};

export function canReadFeishuSubmissionPage(query: LibraryQuery): boolean {
  const original = (key: string) => key.startsWith('original:');
  return query.dataset === 'submission' && !query.q?.trim() &&
    query.creatorId === undefined && query.creatorIds === undefined && query.sourceId === undefined &&
    query.feishuSheetId === undefined && query.feishuRowKey === undefined &&
    (!!query.sort || !!query.filters?.length) &&
    (!query.sort || original(query.sort.field)) && (query.filters ?? []).every(filter => original(filter.field));
}

const empty = (v: Cell) => v == null || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && !v.length);
const cellText = (v: Cell) => Array.isArray(v) ? v.join('、') : String(v);
const chineseOrder = new Intl.Collator('zh-CN').compare;
const idOrder = new Intl.Collator().compare;

/** Original cells retain their units and spelling. Numeric columns use the type inferred across the whole table. */
export class FeishuSubmissionPages {
  private readonly ids: string[];
  private readonly columns = new Map<string, IndexedColumn>();
  private readonly originalOrder: number[];
  private recentSort?: {field: string; direction: string; order: number[]};

  constructor(rows: readonly LibraryRow[], definitions: readonly LibraryColumn[]) {
    this.ids = rows.map(row => row.id);
    this.originalOrder = rows.map((_, i) => i);
    for (const definition of definitions) {
      if (definition.origin === 'original') {
        this.columns.set(definition.key, {definition, cells: rows.map(row => row.values[definition.key])});
      }
    }
  }

  private sorted(sort: LibraryQuery['sort']) {
    if (!sort) return this.originalOrder;
    const indexed = this.columns.get(sort.field);
    if (!indexed) throw err.validation('排序字段不存在：' + sort.field);
    if (this.recentSort?.field === sort.field && this.recentSort.direction === sort.direction) return this.recentSort.order;
    const numeric = indexed.definition.type === 'number' || indexed.definition.type === 'boolean';
    const direction = sort.direction === 'asc' ? 1 : -1;
    const order = [...this.originalOrder].sort((a, b) => {
      const x = indexed.cells[a], y = indexed.cells[b];
      const xEmpty = empty(x), yEmpty = empty(y);
      if (xEmpty !== yEmpty) return xEmpty ? 1 : -1;
      if (!xEmpty) {
        const difference = numeric ? Number(x) - Number(y) : chineseOrder(cellText(x), cellText(y));
        if (difference) return direction * difference;
      }
      return idOrder(this.ids[a], this.ids[b]);
    });
    this.recentSort = {...sort, order};
    return order;
  }

  page(query: LibraryQuery, compile: Test) {
    const checks = (query.filters ?? []).map(filter => {
      const column = this.columns.get(filter.field);
      if (!column) throw err.validation('筛选字段不存在：' + filter.field);
      const matches = compile(filter, column.definition);
      return (rowIndex: number) => matches(column.cells[rowIndex]);
    });
    const order = this.sorted(query.sort);
    const size = query.pageSize ?? 30;
    const start = ((query.page ?? 1) - 1) * size;
    const totalBeforeFilter = order.length;
    if (!checks.length) {
      return {ids: order.slice(start, start + size).map(i => this.ids[i]), total: totalBeforeFilter, totalBeforeFilter};
    }
    let total = 0;
    const ids: string[] = [];
    for (const i of order) {
      const matches = query.match === 'any' ? checks.some(test => test(i)) : checks.every(test => test(i));
      if (!matches) continue;
      if (total >= start && ids.length < size) ids.push(this.ids[i]);
      total++;
    }
    return {ids, total, totalBeforeFilter};
  }
}
