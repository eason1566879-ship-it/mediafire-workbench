/*
 * 迁移 004_perf_indexes：T-26 规模压测暴露的外键列缺失索引。
 * 仅新增索引，不改任何表/列/约束；不改写 001–003 已发布对象。
 * 覆盖“按父 id 列出子记录”的高频读取，避免 N+1 全表扫描。
 */

export const MIGRATION_004_NAME = "004_perf_indexes";

export const MIGRATION_004_SQL = `
/* ---------- 平台账号按达人（达人列表/详情批量读账号） ---------- */
CREATE INDEX ix_account_creator ON platform_accounts(creator_id);

/* ---------- 联系人/关系（机构下联系人、达人关系） ---------- */
CREATE INDEX ix_contacts_organization ON contacts(organization_id);
CREATE INDEX ix_relationships_creator ON relationships(creator_id);
CREATE INDEX ix_relationships_contact ON relationships(contact_id);
CREATE INDEX ix_relationships_organization ON relationships(organization_id);

/* ---------- 机会：跨项目历史按达人（opportunities 已有 (project_id,creator_id) 唯一索引） ---------- */
CREATE INDEX ix_opportunities_creator ON opportunities(creator_id);

/* ---------- 交付项/报价行/报价交付（按机会、按报价） ---------- */
CREATE INDEX ix_deliverables_opportunity ON deliverables(opportunity_id);
CREATE INDEX ix_deliverables_account ON deliverables(account_id);
CREATE INDEX ix_quote_lines_quote ON quote_lines(quote_id);
CREATE INDEX ix_quote_deliverables_quote ON quote_deliverables(quote_id);
CREATE INDEX ix_quote_deliverables_deliverable ON quote_deliverables(deliverable_id);

/* ---------- 沟通记录/下一步（按机会、按达人） ---------- */
CREATE INDEX ix_interactions_opportunity ON interactions(opportunity_id);
CREATE INDEX ix_interactions_creator ON interactions(creator_id);
CREATE INDEX ix_next_actions_opportunity ON next_actions(opportunity_id);

/* ---------- 确认与确认范围（按机会、按确认、按交付） ---------- */
CREATE INDEX ix_confirmations_opportunity ON confirmations(opportunity_id);
CREATE INDEX ix_confirmation_deliverables_confirmation ON confirmation_deliverables(confirmation_id);
CREATE INDEX ix_confirmation_deliverables_deliverable ON confirmation_deliverables(deliverable_id);

/* ---------- 提报项与范围/反馈（按批次、按项、按交付） ---------- */
CREATE INDEX ix_submission_items_batch ON submission_items(batch_id);
CREATE INDEX ix_submission_item_feedback_item ON submission_item_feedback(item_id);
CREATE INDEX ix_submission_item_deliverables_item ON submission_item_deliverables(item_id);
CREATE INDEX ix_submission_item_deliverables_deliverable ON submission_item_deliverables(deliverable_id);

/* ---------- 参考价（003，按达人） ---------- */
CREATE INDEX ix_reference_quotes_creator ON reference_quotes(creator_id);

/* ---------- 自定义字段值/导入原始行（按字段、按批次、按实体） ---------- */
CREATE INDEX ix_custom_field_values_field ON custom_field_values(field_id);
CREATE INDEX ix_custom_field_values_entity ON custom_field_values(entity_id);
CREATE INDEX ix_import_source_rows_batch ON import_source_rows(batch_id);
CREATE INDEX ix_import_source_rows_entity ON import_source_rows(entity_id);
`;
