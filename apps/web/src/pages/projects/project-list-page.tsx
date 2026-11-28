/*
 * 项目列表页（M4）：搜索/状态筛选/新建（仅名称强制）/进入/归档/恢复。
 * 筛选与滚动位置写入 sessionStorage，列表↔详情往返、浏览器后退均保留。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { FolderKanban, Plus, Search, Archive, Undo2, ChevronRight } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { projectsApi, type ProjectDTO, type ProjectStatus } from "@/lib/api/projects";
import { platformLabels, projectStatusLabels } from "@/lib/labels";
import { formatDate } from "@/lib/format";

const FILTER_KEY = "m4.projects.filter";
const SCROLL_KEY = "m4.projects.scroll";

type StatusFilter = "all" | ProjectStatus;

export default function ProjectListPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const scrollRef = useRef<HTMLDivElement>(null);

  const [query, setQuery] = useState(() => {
    try {
      return JSON.parse(sessionStorage.getItem(FILTER_KEY) ?? "{}").query ?? "";
    } catch {
      return "";
    }
  });
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(() => {
    try {
      return JSON.parse(sessionStorage.getItem(FILTER_KEY) ?? "{}").status ?? "all";
    } catch {
      return "all";
    }
  });
  const [createOpen, setCreateOpen] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<ProjectDTO | null>(null);

  useEffect(() => {
    sessionStorage.setItem(FILTER_KEY, JSON.stringify({ query, status: statusFilter }));
  }, [query, statusFilter]);

  // 恢复滚动
  useEffect(() => {
    const y = Number(sessionStorage.getItem(SCROLL_KEY) ?? 0);
    if (scrollRef.current && y > 0) scrollRef.current.scrollTop = y;
  }, []);

  const { data, isLoading, error } = useQuery({
    queryKey: ["projects"],
    queryFn: () => projectsApi.list(),
  });

  const filtered = useMemo(() => {
    const list = data ?? [];
    const q = query.trim().toLowerCase();
    return list.filter((p) => {
      if (statusFilter !== "all" && p.status !== statusFilter) return false;
      if (!q) return true;
      return p.name.toLowerCase().includes(q) || (p.client ?? "").toLowerCase().includes(q);
    });
  }, [data, query, statusFilter]);

  const archiveMutation = useMutation({
    mutationFn: (id: string) => projectsApi.archive(id),
    onSuccess: () => {
      toast.success("项目已归档（只读），可随时恢复");
      setArchiveTarget(null);
      qc.invalidateQueries({ queryKey: ["projects"] });
      qc.invalidateQueries({ queryKey: ["project-overview"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const restoreMutation = useMutation({
    mutationFn: (id: string) => projectsApi.restore(id),
    onSuccess: () => {
      toast.success("项目已恢复为进行中");
      qc.invalidateQueries({ queryKey: ["projects"] });
      qc.invalidateQueries({ queryKey: ["project-overview"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="flex h-full flex-col bg-[#f4f6fa]">
      <PageHeader
        title="项目"
        description="按客户目标组织建联、报价、提报与确认；归档项目只读，历史不抹。"
        actions={
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="h-4 w-4" /> 新建项目
          </Button>
        }
      />

      <div className="flex shrink-0 items-center gap-3 px-6 py-3">
        <div className="relative w-[280px]">
          <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8b94a8]" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索项目名称或客户"
            className="pl-8"
          />
        </div>
        <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as StatusFilter)}>
          <SelectTrigger className="w-[140px]">
            <SelectValue placeholder="状态" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部状态</SelectItem>
            <SelectItem value="active">进行中</SelectItem>
            <SelectItem value="closed">已收口</SelectItem>
            <SelectItem value="archived">已归档</SelectItem>
          </SelectContent>
        </Select>
        <span className="text-[12.5px] text-[#5c6678]">共 {filtered.length} 个项目</span>
      </div>

      <div
        ref={scrollRef}
        onScroll={(e) => sessionStorage.setItem(SCROLL_KEY, String(e.currentTarget.scrollTop))}
        className="min-h-0 flex-1 overflow-y-auto px-6 pb-8"
      >
        <div className="rounded-lg border border-[#e3e7ee] bg-white">
          <Table>
            <TableHeader>
              <TableRow className="bg-[#f7f9fc]">
                <TableHead className="w-[30%]">项目</TableHead>
                <TableHead>客户</TableHead>
                <TableHead>平台</TableHead>
                <TableHead>截止</TableHead>
                <TableHead>状态</TableHead>
                <TableHead className="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading &&
                Array.from({ length: 3 }).map((_, i) => (
                  <TableRow key={i}>
                    <TableCell colSpan={6}>
                      <Skeleton className="h-8 w-full" />
                    </TableCell>
                  </TableRow>
                ))}
              {error && (
                <TableRow>
                  <TableCell colSpan={6} className="py-10 text-center text-[#b3403a]">
                    加载项目失败：{(error as Error).message}
                  </TableCell>
                </TableRow>
              )}
              {!isLoading && !error && filtered.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} className="py-14 text-center text-[#5c6678]">
                    <FolderKanban className="mx-auto mb-2 h-8 w-8 text-[#c3cad6]" />
                    没有匹配的项目，可先新建一个。
                  </TableCell>
                </TableRow>
              )}
              {filtered.map((p) => (
                <TableRow
                  key={p.id}
                  onClick={() => navigate(`/projects/${p.id}`)}
                  className="cursor-pointer hover:bg-[#f7f9fc]"
                >
                  <TableCell className="font-medium">{p.name}</TableCell>
                  <TableCell className="text-[#5c6678]">{p.client ?? "—"}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1">
                      {p.platforms.length === 0
                        ? "—"
                        : p.platforms.map((pl) => (
                            <Badge key={pl} variant="secondary" className="text-[11px]">
                              {platformLabels[pl]}
                            </Badge>
                          ))}
                    </div>
                  </TableCell>
                  <TableCell>{formatDate(p.deadline)}</TableCell>
                  <TableCell>
                    <Badge variant={p.status === "archived" ? "outline" : "secondary"} className="text-[11px]">
                      {projectStatusLabels[p.status]}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
                      {p.status === "archived" ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => restoreMutation.mutate(p.id)}
                          disabled={restoreMutation.isPending}
                        >
                          <Undo2 className="h-3.5 w-3.5" /> 恢复
                        </Button>
                      ) : (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setArchiveTarget(p)}
                          disabled={archiveMutation.isPending}
                        >
                          <Archive className="h-3.5 w-3.5" /> 归档
                        </Button>
                      )}
                      <Button variant="ghost" size="sm" onClick={() => navigate(`/projects/${p.id}`)}>
                        进入 <ChevronRight className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </div>

      <CreateProjectDialog open={createOpen} onOpenChange={setCreateOpen} />
      <ArchiveDialog
        project={archiveTarget}
        onClose={() => setArchiveTarget(null)}
        onConfirm={() => archiveTarget && archiveMutation.mutate(archiveTarget.id)}
        busy={archiveMutation.isPending}
      />
    </div>
  );
}

function CreateProjectDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [client, setClient] = useState("");
  const [deadline, setDeadline] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setName("");
      setClient("");
      setDeadline("");
    }
  }, [open]);

  const submit = async () => {
    if (!name.trim()) {
      toast.error("项目名称必填");
      return;
    }
    setSubmitting(true);
    try {
      const created = await projectsApi.create({
        name: name.trim(),
        client: client.trim() || null,
        deadline: deadline || null,
      });
      toast.success("项目已创建");
      onOpenChange(false);
      navigate(`/projects/${created.id}`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>新建项目</DialogTitle>
          <DialogDescription>仅名称必填；客户、截止等可在项目资料中随时补充。</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 py-2">
          <div>
            <label className="mb-1 block text-[13px] font-medium">项目名称 *</label>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：百雀羚冬季水润种草" />
          </div>
          <div>
            <label className="mb-1 block text-[13px] font-medium">客户（可选）</label>
            <Input value={client} onChange={(e) => setClient(e.target.value)} placeholder="品牌/客户方" />
          </div>
          <div>
            <label className="mb-1 block text-[13px] font-medium">截止日期（可选）</label>
            <Input type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>取消</Button>
          <Button onClick={submit} disabled={submitting}>创建项目</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ArchiveDialog({
  project,
  onClose,
  onConfirm,
  busy,
}: {
  project: ProjectDTO | null;
  onClose: () => void;
  onConfirm: () => void;
  busy: boolean;
}) {
  const { data: preview, isLoading } = useQuery({
    queryKey: ["archive-preview", project?.id],
    queryFn: () => projectsApi.archivePreview(project!.id),
    enabled: Boolean(project),
  });

  return (
    <Dialog open={Boolean(project)} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>归档项目：{project?.name}</DialogTitle>
          <DialogDescription>
            归档后项目只读、禁止写入；沟通历史、报价与已确认记录保留，不自动关闭机会。
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2 py-2 text-[13.5px]">
          {isLoading && <Skeleton className="h-16 w-full" />}
          {preview && preview.openActions.length > 0 && (
            <div className="rounded-md border border-[#f0d9b5] bg-[#fdf6ea] p-3">
              <div className="mb-1.5 font-medium text-[#a85d10]">
                归档前请先统一处理 {preview.openActions.length} 条未完成动作：
              </div>
              <ul className="space-y-1 text-[13px] text-[#5c4a2f]">
                {preview.openActions.map((a) => (
                  <li key={a.actionId}>
                    · {a.creatorName}：{a.text}
                    {a.dueAt ? `（${a.dueAt}）` : "（待安排）"}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {preview && preview.openActions.length === 0 && (
            <p className="text-[#5c6678]">当前没有未完成动作，可以归档。</p>
          )}
          {preview && preview.validConfirmationCount > 0 && (
            <p className="text-[#5c6678]">
              本项目有 {preview.validConfirmationCount} 条有效合作确认，归档后仍只读保留。
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>先去处理</Button>
          <Button variant="destructive" onClick={onConfirm} disabled={busy}>仍然归档</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
