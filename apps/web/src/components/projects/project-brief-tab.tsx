/*
 * 项目内「项目资料」页签（M4 所有，仅 M4 可改；其它 Agent 只读）。
 * Brief/条件/总预算与单达人参考区间/目标达人主体数/截止；归档只读。
 */
import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Save } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { projectsApi, type ProjectDTO, type Platform } from "@/lib/api/projects";
import { platformLabels } from "@/lib/labels";
import { BriefExtractionPanel } from "@/components/ai/brief-extraction-panel";

const ALL_PLATFORMS: Platform[] = ["xiaohongshu", "douyin", "weibo", "bilibili", "wechat"];

export function ProjectBriefTab({ project, archived }: { project: ProjectDTO; archived: boolean }) {
  const qc = useQueryClient();
  const [client, setClient] = useState(project.client ?? "");
  const [brief, setBrief] = useState(project.brief ?? "");
  const [platforms, setPlatforms] = useState<Platform[]>(project.platforms);
  const [totalBudget, setTotalBudget] = useState(project.totalBudgetCents != null ? String(project.totalBudgetCents / 100) : "");
  const [minBudget, setMinBudget] = useState(project.perCreatorBudgetMinCents != null ? String(project.perCreatorBudgetMinCents / 100) : "");
  const [maxBudget, setMaxBudget] = useState(project.perCreatorBudgetMaxCents != null ? String(project.perCreatorBudgetMaxCents / 100) : "");
  const [targetCount, setTargetCount] = useState(project.targetCreatorCount != null ? String(project.targetCreatorCount) : "");
  const [deadline, setDeadline] = useState(project.deadline ?? "");

  useEffect(() => {
    setClient(project.client ?? "");
    setBrief(project.brief ?? "");
    setPlatforms(project.platforms);
    setTotalBudget(project.totalBudgetCents != null ? String(project.totalBudgetCents / 100) : "");
    setMinBudget(project.perCreatorBudgetMinCents != null ? String(project.perCreatorBudgetMinCents / 100) : "");
    setMaxBudget(project.perCreatorBudgetMaxCents != null ? String(project.perCreatorBudgetMaxCents / 100) : "");
    setTargetCount(project.targetCreatorCount != null ? String(project.targetCreatorCount) : "");
    setDeadline(project.deadline ?? "");
  }, [project]);

  const save = useMutation({
    mutationFn: () =>
      projectsApi.updateProfile(project.id, {
        client: client.trim() || null,
        brief: brief.trim() || null,
        platforms,
        totalBudgetYuan: totalBudget === "" ? null : Number(totalBudget),
        perCreatorBudgetMinYuan: minBudget === "" ? null : Number(minBudget),
        perCreatorBudgetMaxYuan: maxBudget === "" ? null : Number(maxBudget),
        targetCreatorCount: targetCount === "" ? null : Number(targetCount),
        deadline: deadline || null,
      }),
    onSuccess: () => {
      toast.success("项目资料已保存");
      qc.invalidateQueries({ queryKey: ["project-overview", project.id] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const togglePlatform = (p: Platform) =>
    setPlatforms((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]));

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-[720px] space-y-5 rounded-lg border border-[#e3e7ee] bg-white p-6">
        <div>
          <label className="mb-1 block text-[13px] font-medium">客户</label>
          <Input value={client} onChange={(e) => setClient(e.target.value)} disabled={archived} placeholder="品牌/客户方" />
        </div>

        <div>
          <label className="mb-1.5 block text-[13px] font-medium">投放平台</label>
          <div className="flex flex-wrap gap-4">
            {ALL_PLATFORMS.map((p) => (
              <label key={p} className="flex items-center gap-1.5 text-[13.5px]">
                <Checkbox checked={platforms.includes(p)} onCheckedChange={() => togglePlatform(p)} disabled={archived} />
                {platformLabels[p]}
              </label>
            ))}
          </div>
        </div>

        <div>
          <label className="mb-1 block text-[13px] font-medium">Brief / 合作条件</label>
          <Textarea
            value={brief}
            onChange={(e) => setBrief(e.target.value)}
            disabled={archived}
            rows={5}
            placeholder="品牌诉求、内容方向、排除条件、数据要求等"
          />
        </div>

        <details className="group rounded-md border border-dashed border-[#d6dbe6] px-3 py-2.5">
          <summary className="cursor-pointer select-none text-[13px] font-medium text-[#5c6678]">
            AI 辅助（可选）· 默认关闭，结果仅草稿，不自动保存/发送
          </summary>
          <div className="mt-3">
            <BriefExtractionPanel initialBrief={brief} />
          </div>
        </details>

        <div className="grid grid-cols-3 gap-4">
          <div>
            <label className="mb-1 block text-[13px] font-medium">总预算（元，可空=未知）</label>
            <Input type="number" value={totalBudget} onChange={(e) => setTotalBudget(e.target.value)} disabled={archived} />
          </div>
          <div>
            <label className="mb-1 block text-[13px] font-medium">单达人参考下限（元）</label>
            <Input type="number" value={minBudget} onChange={(e) => setMinBudget(e.target.value)} disabled={archived} />
          </div>
          <div>
            <label className="mb-1 block text-[13px] font-medium">单达人参考上限（元）</label>
            <Input type="number" value={maxBudget} onChange={(e) => setMaxBudget(e.target.value)} disabled={archived} />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="mb-1 block text-[13px] font-medium">目标达人主体数（可空）</label>
            <Input type="number" min={0} value={targetCount} onChange={(e) => setTargetCount(e.target.value)} disabled={archived} />
          </div>
          <div>
            <label className="mb-1 block text-[13px] font-medium">截止日期（可空）</label>
            <Input type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} disabled={archived} />
          </div>
        </div>

        {!archived && (
          <Button onClick={() => save.mutate()} disabled={save.isPending}>
            <Save className="h-4 w-4" /> 保存资料
          </Button>
        )}
        {archived && (
          <p className="text-[12.5px] text-[#a85d10]">项目已归档，资料只读。</p>
        )}
      </div>
    </div>
  );
}
