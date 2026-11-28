export const MIGRATION_007_NAME='007_profile_identity';
export const MIGRATION_007_SQL=`
ALTER TABLE platform_accounts ADD COLUMN profile_namespace TEXT;
ALTER TABLE platform_accounts ADD COLUMN profile_user_id TEXT;
CREATE INDEX ix_account_profile_identity ON platform_accounts(platform,profile_namespace,profile_user_id);
CREATE INDEX IF NOT EXISTS ix_creator_exact_name ON creators(display_name);
CREATE INDEX IF NOT EXISTS ix_organization_exact_name ON organizations(name);
`;
