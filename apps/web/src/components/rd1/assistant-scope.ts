import type {LibraryDataset, LibraryFilter, LibraryQuery} from '../../../../server/src/domain/library-contracts';

export const scopeNames = {
  creators: '全部达人', cooperation: '合作记录', submission: '提报记录', case: '优质案例',
  review: '红黑榜', suppliers: '供应商', feishu: '飞书原表',
};
export const operatorNames = {
  contains:'包含', eq:'等于', neq:'不等于', gt:'大于', gte:'至少', lt:'小于', lte:'至多', empty:'未填写', not_empty:'已填写',
};

export function scopeName(dataset: LibraryDataset) {
  return dataset === 'source' ? '已停用的历史来源' : scopeNames[dataset];
}

export function readDeskScope(params: URLSearchParams): LibraryQuery | undefined {
  const raw = params.get('query') ?? params.get('queryContext');
  const dataset = params.get('dataset'), sheet = params.get('feishuSheetId');
  if (raw === null && dataset === null && sheet === null) return;
  const invalid = () => new Error('带入的查找范围无效。请返回来源页面，或明确选择新的查找范围。');
  let q: LibraryQuery;
  try { q = raw === null ? {dataset: (dataset ?? (sheet ? 'feishu' : 'creators')) as LibraryDataset} : JSON.parse(raw); }
  catch { throw invalid(); }
  if (!q || typeof q !== 'object' || !Object.hasOwn(scopeNames, q.dataset) || q.sourceId !== undefined ||
      dataset !== null && dataset !== q.dataset || sheet !== null && q.feishuSheetId !== undefined && sheet !== q.feishuSheetId) throw invalid();
  const supported=['dataset','feishuSheetId','feishuRowKey','creatorId','creatorIds','q','filters','match','sort','page','pageSize'];
  if(Object.keys(q).some(key=>!supported.includes(key))) throw invalid();
  q = {...q};
  if (sheet !== null) q.feishuSheetId = sheet;
  for (const field of ['creatorId','feishuSheetId','feishuRowKey'] as const) {
    if (q[field] !== undefined && (typeof q[field] !== 'string' || !q[field]!.trim())) throw invalid();
  }
  if (q.dataset !== 'feishu' && (q.feishuSheetId !== undefined || q.feishuRowKey !== undefined) ||
      q.feishuRowKey !== undefined && !q.feishuSheetId ||
      q.creatorIds !== undefined && (!Array.isArray(q.creatorIds) || q.creatorIds.length > 100 || q.creatorIds.some(id=>typeof id !== 'string' || !id.trim())) ||
      q.q !== undefined && typeof q.q !== 'string' ||
      q.match !== undefined && !['all','any'].includes(q.match) ||
      q.filters !== undefined && (!Array.isArray(q.filters) || q.filters.some((f:LibraryFilter)=>!f || typeof f.field !== 'string' || !f.field.trim() || !Object.hasOwn(operatorNames, f.op) || f.value !== undefined && typeof f.value !== 'string')) ||
      q.sort !== undefined && (!q.sort || typeof q.sort.field !== 'string' || !['asc','desc'].includes(q.sort.direction))) throw invalid();
  return q;
}

export function scopeRestrictions(q: LibraryQuery): string[] {
  const conditions: string[] = [];
  if (q.feishuRowKey) conditions.push('指定原表行');
  if (q.creatorId) conditions.push('指定达人');
  if (q.creatorIds !== undefined) conditions.push('指定 ' + q.creatorIds.length + ' 位达人');
  if (q.q) conditions.push('搜索「' + q.q + '」');
  if (q.filters?.length) conditions.push(q.filters.length + ' 个筛选条件');
  return conditions;
}
