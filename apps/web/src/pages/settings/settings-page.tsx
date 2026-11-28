/*
 * 设置页壳（主控所有，仅主控可改；分区组件归属见各文件）。
 * 分区：数据与备份（M6）、自定义字段（M3）、可选 AI（M7）。
 */
import { PageHeader } from "@/components/layout/page-header";
import { BackupSection } from "@/components/settings/backup-section";
import { FieldsSection } from "@/components/settings/fields-section";
import { AiSection } from "@/components/settings/ai-section";

export default function SettingsPage() {
  return (
    <div className="flex h-full flex-col overflow-auto">
      <PageHeader title="设置" description="数据安全、自定义字段与可选 AI 配置。" />
      <div className="flex flex-1 flex-col gap-4 p-6">
        <BackupSection />
        <FieldsSection />
        <AiSection />
      </div>
    </div>
  );
}
