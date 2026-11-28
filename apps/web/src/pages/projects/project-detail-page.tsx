/*
 * 项目详情页壳（M4 所有，仅 M4 可改；其它 Agent 只读）。
 * 项目头部：名称/客户/截止/可解释计数 + 归档/恢复；4 页签中客户提报/合作确认属 M5，不编辑。
 */
import { useState } from "react";
import { useParams, useSearchParams, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Archive, Undo2, ArrowLeft } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ProjectPipelineTab } from "@/components/projects/project-pipeline-tab";
import { ProjectBriefTab } from "@/components/projects/project-brief-tab";
import { SubmissionTab } from "@/components/projects/submission-tab";
import { ConfirmationTab } from "@/components/projects/confirmation-tab";
import { projectsApi, type ProjectOverview, type ArchivePreview } from "@/lib/api/projects";
import { projectStatusLabels } from "@/lib/labels";
import { formatDate } from "@/lib/format";

export default function ProjectDetailPage() {
  const { projectId = "" } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [tab, setTab] = useState("pipeline");
  const [preview, setPreview] = useState<ArchivePreview | null>(null);

  const { data, isLoading, error } = useQuery<ProjectOverview>({
    queryKey: ["project-overview", projectId],
    queryFn: () => projectsApi.overview(projectId),
  });

  const openArchive = async () => {
    try {
      setPreview(await projectsApi.archivePreview(projectId));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const archiveMutation = useMutation({
    mutationFn: () => projectsApi.archive(projectId),
    onSuccess: () => {
      toast.success("项目已归档（只读）");
      setPreview(null);
      qc.invalidateQueries({ queryKey: ["project-overview", projectId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const restoreMutation = useMutation({
    mutationFn: () => projectsApi.restore(projectId),
    onSuccess: () => {
      toast.success("项目已恢复为进行中");
      qc.invalidateQueries({ queryKey: ["project-overview", projectId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const project = data?.project;
  const archived = project?.status === "archived";
  const openOpportunityId = searchParams.get("open");

  return (
    <div className="flex h-full flex-col bg-[#f4f6fa]">
      <div className="flex shrink-0 items-center justify-between gap-4 border-b border-[#e3e7ee] bg-white px-6 py-3.5">
        <div className="flex min-w-0 items-center gap-3">
          <Button variant="ghost" size="sm" onClick={() => navigate("/projects")}>
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-[18px] font-semibold tracking-tight">
                {isLoading ? "加载中…" : project?.name ?? "项目"}
              </h1>
              {project && (
                <Badge variant={archived ? "outline" : "secondary"} className="text-[11px]">
                  {projectStatusLabels[project.status]}
                </Badge>
              )}
            </div>
            <p className="mt-0.5 truncate text-[12.5px] text-[#5c6678]">
              {project?.client ? `客户：${project.client} · ` : ""}
              {project?.deadline ? `截止 ${formatDate(project.deadline)}` : "未设截止"}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          {data && (
            <div className="flex items-center gap-4 text-[12.5px] text-[#5c6678]">
              <span>候选达人 <b className="text-foreground">{data.counts.candidate}</b></span>
              <span>待跟进 <b className="text-foreground">{data.counts.followUp}</b></span>
              <span>有效报价 <b className="text-foreground">{data.counts.validQuote}</b></span>
              <span>已确认达人 <b className="text-foreground">{data.counts.confirmedCreator}</b></span>
              {data.counts.partial > 0 && (
                <span>部分确认 <b className="text-amber-600">{data.counts.partial}</b></span>
              )}
            </div>
          )}
          {archived ? (
            <Button variant="ghost" size="sm" onClick={() => restoreMutation.mutate()} disabled={restoreMutation.isPending}>
              <Undo2 className="h-3.5 w-3.5" /> 恢复项目
            </Button>
          ) : (
            <Button variant="ghost" size="sm" onClick={openArchive} disabled={archiveMutation.isPending}>
              <Archive className="h-3.5 w-3.5" /> 归档
            </Button>
          )}
        </div>
      </div>

      {archived && (
        <div className="shrink-0 border-b border-[#e3e7ee] bg-[#fdf6ea] px-6 py-1.5 text-[12.5px] text-[#a85d10]">
          项目已归档，当前为只读；历史、报价与确认记录保留，恢复后可继续写入。
        </div>
      )}

      <Dialog open={preview !== null} onOpenChange={(v) => !v && setPreview(null)}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>归档前检查（归档只读，不自动关闭机会）</DialogTitle>
          </DialogHeader>
          {preview && (
            <div className="space-y-3 text-[13px]">
              <p className="text-[#5c6678]">
                归档后项目只读、历史保留；未完成动作不会被自动关闭，请先统一处理。
              </p>
              {preview.openActions.length === 0 ? (
                <p className="text-[#3a8f5b]">没有未完成下一步。</p>
              ) : (
                <ul className="space-y-1.5">
                  {preview.openActions.map((a) => (
                    <li key={a.actionId} className="rounded-md bg-[#fdf6ea] px-3 py-2">
                      <div>{a.text}</div>
                      <div className="text-[11.5px] text-[#8b94a8]">
                        {a.creatorName}{a.dueAt ? ` · 到期 ${formatDate(a.dueAt)}` : " · 待安排"}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              <p className="text-[12.5px] text-[#5c6678]">
                有效确认 {preview.validConfirmationCount} 条 · 机会 {preview.opportunityCount} 个；确认记录随历史保留。
              </p>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={() => setPreview(null)}>取消</Button>
                <Button
                  size="sm"
                  disabled={archiveMutation.isPending}
                  onClick={() => archiveMutation.mutate()}
                >
                  确认归档（只读）
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
      {error && (
        <div className="shrink-0 px-6 py-3 text-[#b3403a]">加载失败：{(error as Error).message}</div>
      )}

      <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col">
        <div className="shrink-0 border-b border-[#e3e7ee] bg-white px-6">
          <TabsList className="h-10 bg-transparent">
            <TabsTrigger value="pipeline" className="h-10 rounded-none border-b-2 border-transparent data-[state=active]:border-[#315cff] data-[state=active]:bg-transparent">
              建联工作台
            </TabsTrigger>
            <TabsTrigger value="submission" className="h-10 rounded-none border-b-2 border-transparent data-[state=active]:border-[#315cff] data-[state=active]:bg-transparent">
              客户提报
            </TabsTrigger>
            <TabsTrigger value="confirmation" className="h-10 rounded-none border-b-2 border-transparent data-[state=active]:border-[#315cff] data-[state=active]:bg-transparent">
              合作确认
            </TabsTrigger>
            <TabsTrigger value="brief" className="h-10 rounded-none border-b-2 border-transparent data-[state=active]:border-[#315cff] data-[state=active]:bg-transparent">
              项目资料
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="pipeline" className="m-0 flex min-h-0 flex-1 flex-col">
          {isLoading ? (
            <div className="p-6"><Skeleton className="h-64 w-full" /></div>
          ) : data ? (
            <ProjectPipelineTab
              projectId={projectId}
              overview={data}
              archived={archived}
              initialOpenId={openOpportunityId}
            />
          ) : null}
        </TabsContent>
        <TabsContent value="submission" className="m-0 min-h-0 flex-1">
          <SubmissionTab projectId={projectId} />
        </TabsContent>
        <TabsContent value="confirmation" className="m-0 min-h-0 flex-1">
          <ConfirmationTab projectId={projectId} />
        </TabsContent>
        <TabsContent value="brief" className="m-0 min-h-0 flex-1">
          {data && <ProjectBriefTab project={data.project} archived={archived} />}
        </TabsContent>
      </Tabs>
    </div>
  );
}
