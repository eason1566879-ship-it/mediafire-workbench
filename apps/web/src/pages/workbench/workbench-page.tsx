/*
 * 工作台页（M4 所有，仅 M4 可改；其它 Agent 只读）。
 * 今天/逾期/待安排（无日期）聚合，可按项目筛选；进行中项目简要列表；仅应用内提醒。
 */
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlarmClock, CalendarClock, CalendarPlus, ArrowRight, FolderKanban } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { workbenchApi, actionsApi, type WorkbenchActionItem } from "@/lib/api/projects";
import { formatDate } from "@/lib/format";

export default function WorkbenchPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [projectFilter, setProjectFilter] = useState<string>("all");

  const { data, isLoading } = useQuery({
    queryKey: ["workbench", projectFilter],
    queryFn: () => workbenchApi.get(projectFilter === "all" ? null : projectFilter),
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["workbench"] });
    qc.invalidateQueries({ queryKey: ["project-overview"] });
  };

  const complete = useMutation({
    mutationFn: ({
      action,
      next,
    }: {
      action: WorkbenchActionItem;
      next?: { opportunityId: string; text: string; dueAt?: string | null };
    }) => actionsApi.complete(action.actionId, next),
    onSuccess: () => {
      toast.success("已完成");
      refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const reschedule = useMutation({
    mutationFn: ({ action, dueAt }: { action: WorkbenchActionItem; dueAt: string | null }) =>
      actionsApi.reschedule(action.actionId, { dueAt }),
    onSuccess: () => {
      toast.success("已改期");
      refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const sections: { key: WorkbenchActionItem["bucket"]; title: string; icon: React.ReactNode; tone: string }[] = [
    { key: "overdue", title: "逾期", icon: <AlarmClock className="h-4 w-4 text-red-500" />, tone: "border-red-200 bg-red-50/60" },
    { key: "today", title: "今天", icon: <CalendarClock className="h-4 w-4 text-[#315cff]" />, tone: "border-[#315cff]/20 bg-[#f5f8ff]" },
    { key: "unscheduled", title: "待安排（无日期）", icon: <CalendarPlus className="h-4 w-4 text-[#8b94a8]" />, tone: "border-[#e3e7ee] bg-white" },
    { key: "upcoming", title: "近期", icon: <CalendarClock className="h-4 w-4 text-[#8b94a8]" />, tone: "border-[#e3e7ee] bg-white" },
  ];

  return (
    <div className="flex h-full flex-col bg-[#f4f6fa]">
      <PageHeader
        title="工作台"
        description="聚合今天、逾期与待安排动作；仅应用内提醒，不发送消息。"
        actions={
          <Select value={projectFilter} onValueChange={setProjectFilter}>
            <SelectTrigger className="w-[200px]">
              <SelectValue placeholder="全部项目" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部项目</SelectItem>
              {data?.activeProjects.map((p) => (
                <SelectItem key={p.projectId} value={p.projectId}>{p.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
        {isLoading && <Skeleton className="h-48 w-full" />}
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          {sections.map((s) => {
            const items = (data?.[s.key] ?? []).filter(
              (i) => projectFilter === "all" || i.projectId === projectFilter,
            );
            if (items.length === 0) return null;
            return (
              <div key={s.key} className={`rounded-lg border p-4 ${s.tone}`}>
                <div className="mb-3 flex items-center gap-2">
                  {s.icon}
                  <h2 className="text-[15px] font-semibold">{s.title}</h2>
                  <Badge variant="secondary" className="text-[11px]">{items.length}</Badge>
                </div>
                <div className="space-y-2">
                  {items.map((item) => (
                    <WorkbenchRow
                      key={item.actionId}
                      item={item}
                      onOpen={() => navigate(`/projects/${item.projectId}?open=${item.opportunityId}`)}
                      onComplete={(next) => complete.mutate({ action: item, next })}
                      onReschedule={(dueAt) => reschedule.mutate({ action: item, dueAt })}
                      busy={complete.isPending || reschedule.isPending}
                    />
                  ))}
                </div>
              </div>
            );
          })}
        </div>

        <div className="mt-6 rounded-lg border border-[#e3e7ee] bg-white p-4">
          <h2 className="mb-3 flex items-center gap-2 text-[15px] font-semibold">
            <FolderKanban className="h-4 w-4" /> 进行中项目
          </h2>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
            {data?.activeProjects.map((p) => (
              <button
                key={p.projectId}
                onClick={() => navigate(`/projects/${p.projectId}`)}
                className="flex items-center justify-between rounded-md border border-[#e3e7ee] px-3 py-2.5 text-left hover:bg-[#f7f9fc]"
              >
                <div>
                  <div className="text-[13.5px] font-medium">{p.name}</div>
                  <div className="text-[11.5px] text-[#8b94a8]">
                    {p.client ?? "—"} · 候选 {p.opportunityCount} · 待跟进 {p.openActionCount}
                    {p.deadline ? ` · 截止 ${formatDate(p.deadline)}` : ""}
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 text-[#c3cad6]" />
              </button>
            ))}
            {!isLoading && data?.activeProjects.length === 0 && (
              <p className="col-span-full py-4 text-center text-[13px] text-[#8b94a8]">暂无进行中项目。</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function WorkbenchRow({
  item,
  onOpen,
  onComplete,
  onReschedule,
  busy,
}: {
  item: WorkbenchActionItem;
  onOpen: () => void;
  onComplete: (next?: { opportunityId: string; text: string; dueAt?: string | null }) => void;
  onReschedule: (dueAt: string | null) => void;

  busy: boolean;
}) {
  const [mode, setMode] = useState<"view" | "complete" | "reschedule">("view");
  const [nextText, setNextText] = useState("");
  const [nextDue, setNextDue] = useState("");
  const [due, setDue] = useState(item.dueAt ?? "");

  return (
    <div className="rounded-md bg-white px-3 py-2.5 shadow-xs">
      <div className="flex items-start justify-between gap-3">
        <button className="min-w-0 text-left" onClick={onOpen}>
          <div className="text-[13.5px] font-medium">{item.text}</div>
          <div className="mt-0.5 text-[11.5px] text-[#8b94a8]">
            {item.creatorName} · {item.projectName} ·{" "}
            {item.dueAt ? `到期 ${formatDate(item.dueAt)}` : "待安排"}
          </div>
        </button>
        {mode === "view" && (
          <div className="flex shrink-0 gap-1">
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setMode("complete")}>完成</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setDue(item.dueAt ?? ""); setMode("reschedule"); }}>改期</Button>
            <Button size="sm" variant="ghost" onClick={onOpen}>进入</Button>
          </div>
        )}
      </div>

      {mode === "complete" && (
        <div className="mt-2 space-y-2 border-t border-dashed pt-2">
          <Input
            value={nextText}
            onChange={(e) => setNextText(e.target.value)}
            placeholder="顺手设下一个待办（可选）"
          />
          <Input type="date" value={nextDue} onChange={(e) => setNextDue(e.target.value)} />
          <div className="flex gap-2">
            <Button size="sm" disabled={busy} onClick={() => {
              onComplete(
                nextText.trim()
                  ? { opportunityId: item.opportunityId, text: nextText, dueAt: nextDue || null }
                  : undefined,
              );
              setMode("view");
            }}>确认完成</Button>
            <Button size="sm" variant="ghost" onClick={() => setMode("view")}>取消</Button>
          </div>
        </div>
      )}

      {mode === "reschedule" && (
        <div className="mt-2 space-y-2 border-t border-dashed pt-2">
          <Input type="date" value={due} onChange={(e) => setDue(e.target.value)} placeholder="清空=待安排" />
          <div className="flex gap-2">
            <Button size="sm" disabled={busy} onClick={() => { onReschedule(due || null); setMode("view"); }}>保存改期</Button>
            <Button size="sm" variant="ghost" onClick={() => setMode("view")}>取消</Button>
          </div>
        </div>
      )}
    </div>
  );
}
