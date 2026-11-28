/** Preserve separate historical relationship periods, including both sides of manual merges. */
export const MIGRATION_006_NAME='006_rd1_integrity';
export const MIGRATION_006_SQL=`
DROP INDEX ux_relationship_unique;
CREATE INDEX ix_relationship_party ON relationships(creator_id,contact_id,organization_id,role);
CREATE INDEX IF NOT EXISTS ix_reference_creator ON reference_quotes(creator_id);
CREATE INDEX IF NOT EXISTS ix_account_creator ON platform_accounts(creator_id);
CREATE INDEX ix_actions_cooperation ON next_actions(cooperation_id,status);
`;
