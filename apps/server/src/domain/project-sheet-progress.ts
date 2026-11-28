import {projectSheetCellUnavailable, type ProjectSheetMapping, type ProjectSheetRow, type ProjectSheetSource} from './project-sheet-contracts.js';

export const progressStageLabels = {
  brandApproved: '客户认可', unavailable: '达人不可接', confirmed: '二核确认合作', published: '已发布'
} as const;
export type ProgressStage = keyof typeof progressStageLabels;

export function projectDecisions(values: ProjectSheetRow['values'], mapping: ProjectSheetMapping) {
  const read = (field: 'brand' | 'accept' | 'confirmed') => {
    const raw = (values[mapping.fields[field] ?? ''] ?? '').trim();
    if (projectSheetCellUnavailable(raw) || raw.startsWith('#')) return '待同步';
    return raw;
  };
  const brand = read('brand'), accept = read('accept'), confirmed = read('confirmed');
  const brandApproved = /^(是|通过|已通过|同意|认可|已认可|客户认可|品牌认可|客户通过|品牌通过|已确认)$/.test(brand)
    || (brand === '1' && mapping.oneMeansYes?.brand === true);
  const brandDeclined = /^(否|未通过|不通过|不认可|拒绝|不合作)$/.test(brand);
  const unavailable = /^(否|不可接|达人不可接|不能接|不接|拒绝|不接单|暂不接|暂不接单|档期不合适)$/.test(accept);
  const available = /^(是|可接|达人可接|可以接|可接单|愿意接单|同意|已确认|确认合作|通过|已通过)$/.test(accept);
  const cooperationConfirmed = /^(是|已确认|确认|已确认合作|二核确认合作|确认合作|通过|已通过|同意)$/.test(confirmed)
    || (confirmed === '1' && mapping.oneMeansYes?.confirmed === true);
  const cooperationDeclined = /^(否|不合作|未通过|不通过|已取消)$/.test(confirmed);
  return {brand, accept, confirmed, brandApproved, brandDeclined, available, unavailable, cooperationConfirmed, cooperationDeclined};
}

export function projectProgress(
  row: Pick<ProjectSheetRow, 'values' | 'status' | 'publishedAt'>,
  source: Pick<ProjectSheetSource, 'mapping'>
) {
  const d = projectDecisions(row.values, source.mapping);
  const review = (row.values[source.mapping.fields.review ?? ''] ?? '').trim();
  // The snapshot has already validated dated cells and links, including formatted Feishu hyperlinks.
  const published = !!row.publishedAt || row.status.split(' · ').includes('已发布') || /^(已发布|已上线|发布完成)$/.test(review);
  const stages: ProgressStage[] = [];
  if (d.brandApproved) stages.push('brandApproved');
  if (d.unavailable) stages.push('unavailable');
  if (d.cooperationConfirmed) stages.push('confirmed');
  if (published) stages.push('published');
  const missing=(key:'brand'|'accept'|'confirmed'|'review')=>{
    const field=source.mapping.fields[key];
    return field && Object.hasOwn(row.values,field)?'未填写':'无对应列';
  };

  return {
    brand: d.brandApproved ? '客户认可' : d.brandDeclined ? '客户未认可' : d.brand || missing('brand'),
    accept: d.unavailable ? '达人不可接' : d.available ? '达人可接' : d.accept || missing('accept'),
    confirmed: d.cooperationConfirmed ? '二核确认合作' : d.cooperationDeclined ? '未达成合作' : d.confirmed || missing('confirmed'),
    execution: published ? '已发布' : projectSheetCellUnavailable(review) || review.startsWith('#') ? '待同步' : review || missing('review'),
    stages
  };
}
