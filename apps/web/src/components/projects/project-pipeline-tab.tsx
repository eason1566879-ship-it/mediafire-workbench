/*
 * 项目内「建联工作台」页签（M4 所有，仅 M4 可改；其它 Agent 只读）。
 * 库内/外部达人加入（重复定位不新建）、沟通状态、交付/报价/确认摘要、下一步入口。
 */
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { UserPlus, UserRoundPlus, Search, Clock, CheckCheck } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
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
import { Checkbox } from "@/components/ui/checkbox";
import {
  opportunitiesApi,
  creatorsApi,
  type ProjectOverview,
  type CommunicationStatus,
  type CreatorSummary,
} from "@/lib/api/projects";
import {
  communicationStatusLabels,
  contentTypeLabels,
  platformLabels,
} from "@/lib/labels";
import { formatDate, formatMoney, isOverdue } from "@/lib/format";
import { OpportunityDetailDialog } from "./opportunity-detail-dialog";

const STATUS_FILTERS: { key: CommunicationStatus | "all"; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "to_contact", label: "待联系" },
  { key: "in_progress", label: "沟通中" },
  { key: "awaiting_reply", label: "等待回复" },
  { key: "paused", label: "暂停" },
  { key: "closed", label: "已关闭" },
];

export function ProjectPipelineTab({
  projectId,
  overview,
  archived,
  initialOpenId,
}: {
  projectId: string;
  overview: ProjectOverview;
  archived: boolean;
  initialOpenId?: string | null;
}) {
  const qc = useQueryClient();
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [openId, setOpenId] = useState<string | null>(initialOpenId ?? null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [externalOpen, setExternalOpen] = useState(false);

  const { data: creators } = useQuery({
    queryKey: ["creators"],
    queryFn: () => creatorsApi.list(),
  });
  const creatorMap = useMemo(
    () => new Map((creators ?? []).map((c) => [c.id, c])),
    [creators],
  );
  const addedCreatorIds = useMemo(
    () => new Set(overview.opportunities.map((o) => o.creatorId)),
    [overview],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return overview.opportunities.filter((o) => {
      if (statusFilter !== "all" && o.communicationStatus !== statusFilter) return false;
      if (!q) return true;
      return (
        o.creatorName.toLowerCase().includes(q) ||
        (o.note ?? "").toLowerCase().includes(q)
      );
    });
  }, [overview, query, statusFilter]);

  const refresh = () => qc.invalidateQueries({ queryKey: ["project-overview", projectId] });

  const setStatus = useMutation({
    mutationFn: ({ id, status }: { id: string; status: CommunicationStatus }) =>
      opportunitiesApi.setStatus(id, status),
    onSuccess: refresh,
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-3 px-6 py-3">
        <div className="relative w-[240px]">
          <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8b94a8]" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索达人或备注"
            className="pl-8"
          />
        </div>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-[130px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {STATUS_FILTERS.map((s) => (
              <SelectItem key={s.key} value={s.key}>{s.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="ml-auto flex gap-2">
          <Button variant="outline" size="sm" disabled={archived} onClick={() => setExternalOpen(true)}>
            <UserRoundPlus className="h-4 w-4" /> 添加外部达人
          </Button>
          <Button size="sm" disabled={archived} onClick={() => setPickerOpen(true)}>
            <UserPlus className="h-4 w-4" /> 从达人库加入
          </Button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-6 pb-6">
        <div className="rounded-lg border border-[#e3e7ee] bg-white">
          <Table>
            <TableHeader>
              <TableRow className="bg-[#f7f9fc]">
                <TableHead className="w-[22%]">达人</TableHead>
                <TableHead>沟通状态</TableHead>
                <TableHead>交付项</TableHead>
                <TableHead>报价摘要</TableHead>
                <TableHead>确认摘要</TableHead>
                <TableHead>下一步</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} className="py-14 text-center text-[#5c6678]">
                    暂无候选达人，可从达人库或外部加入。
                  </TableCell>
                </TableRow>
              )}
              {filtered.map((o) => {
                const creator = creatorMap.get(o.creatorId);
                const overdue = o.openAction && isOverdue(o.openAction.dueAt);
                return (
                  <TableRow
                    key={o.opportunityId}
                    className="cursor-pointer hover:bg-[#f7f9fc]"
                    onClick={() => setOpenId(o.opportunityId)}
                  >
                    <TableCell>
                      <div className="font-medium">{o.creatorName}</div>
                      <div className="mt-0.5 flex flex-wrap gap-1 text-[11.5px] text-[#5c6678]">
                        {creator?.assetStatus === "temporary" && (
                          <Badge variant="outline" className="text-[10px] text-amber-600">临时</Badge>
                        )}
                        {creator?.accounts.slice(0, 2).map((a) => (
                          <span key={a.id}>
                            {platformLabels[a.platform]}·{a.nickname}
                          </span>
                        ))}
                      </div>
                    </TableCell>
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      {o.communicationStatus === "closed" ? (
                        <Badge variant="outline" className="text-[11px]">已关闭</Badge>
                      ) : (
                        <Select
                          value={o.communicationStatus}
                          disabled={archived}
                          onValueChange={(v) =>
                            setStatus.mutate({ id: o.opportunityId, status: v as CommunicationStatus })
                          }
                        >
                          <SelectTrigger size="sm" className="h-8 w-[118px] text-[12.5px]">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {(["to_contact", "in_progress", "awaiting_reply", "paused"] as CommunicationStatus[]).map(
                              (s) => (
                                <SelectItem key={s} value={s}>
                                  {communicationStatusLabels[s]}
                                </SelectItem>
                              ),
                            )}
                          </SelectContent>
                        </Select>
                      )}
                    </TableCell>
                    <TableCell>
                      {o.deliverables.length === 0 ? (
                        <span className="text-[#8b94a8]">—</span>
                      ) : (
                        <div className="space-y-0.5 text-[12.5px]">
                          {o.deliverables.map((d) => (
                            <div key={d.id}>
                              {contentTypeLabels[d.contentType]} ×{d.quantity}
                              {d.locked && <Badge variant="secondary" className="ml-1 text-[10px]">已锁定</Badge>}
                            </div>
                          ))}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-[12.5px] text-[#5c6678]">
                      {o.validQuoteCount === 0 ? (
                        <span className="text-[#8b94a8]">待报价</span>
                      ) : (
                        <div>
                          {o.latestValidQuotePackage ? "打包" : "单项"} ·{" "}
                          {o.latestValidQuoteCents != null
                            ? formatMoney(o.latestValidQuoteCents / 100)
                            : "未知"}
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      <ConfirmationBadge summary={o.confirmationSummary} />
                    </TableCell>
                    <TableCell>
                      {o.openAction ? (
                        <button
                          className="flex items-center gap-1.5 text-left text-[12.5px]"
                          onClick={(e) => {
                            e.stopPropagation();
                            setOpenId(o.opportunityId);
                          }}
                        >
                          {overdue ? (
                            <Clock className="h-3.5 w-3.5 text-red-500" />
                          ) : (
                            <CheckCheck className="h-3.5 w-3.5 text-[#8b94a8]" />
                          )}
                          <span className={overdue ? "text-red-600" : "text-[#333c4d]"}>
                            {o.openAction.text}
                          </span>
                          <span className="text-[11.5px] text-[#8b94a8]">
                            {o.openAction.dueAt ? formatDate(o.openAction.dueAt) : "待安排"}
                          </span>
                        </button>
                      ) : (
                        <span className="text-[12.5px] text-[#8b94a8]">无待办</span>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </div>

      <AddCreatorDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        projectId={projectId}
        existing={addedCreatorIds}
        onDone={refresh}
      />
      <ExternalCreatorDialog open={externalOpen} onOpenChange={setExternalOpen} projectId={projectId} onDone={refresh} />

      {openId && (
        <OpportunityDetailDialog
          opportunityId={openId}
          archived={archived}
          onClose={() => setOpenId(null)}
          onChanged={refresh}
        />
      )}
    </div>
  );
}

function ConfirmationBadge({ summary }: { summary: ProjectOverview["opportunities"][number]["confirmationSummary"] }) {
  if (summary === "confirmed")
    return <Badge variant="secondary" className="text-[11px] bg-emerald-50 text-emerald-700">已确认</Badge>;
  if (summary === "partial")
    return <Badge variant="outline" className="text-[11px] text-amber-600 border-amber-300">部分确认</Badge>;
  return <span className="text-[12.5px] text-[#8b94a8]">未确认</span>;
}

function AddCreatorDialog({
  open,
  onOpenChange,
  projectId,
  existing,
  onDone,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  projectId: string;
  existing: Set<string>;
  onDone: () => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const { data: creators, isLoading } = useQuery({
    queryKey: ["creators"],
    queryFn: () => creatorsApi.list(),
    enabled: open,
  });

  useEffect(() => {
    if (open) setSelected(new Set());
  }, [open]);

  const candidate = (creators ?? []).filter((c) => !existing.has(c.id));

  const mutation = useMutation({
    mutationFn: () => opportunitiesApi.addCreators(projectId, [...selected]),
    onSuccess: (res) => {
      const added = res.filter((r) => r.created).length;
      toast.success(added > 0 ? `已加入 ${added} 位达人` : "达人已在本项目中，未重复创建");
      onOpenChange(false);
      onDone();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>从达人库加入</DialogTitle>
          <DialogDescription>重复加入会定位已有机会，不会新建达人或重复建档。</DialogDescription>
        </DialogHeader>
        <div className="max-h-[360px] space-y-1 overflow-y-auto py-2">
          {isLoading && <Skeleton className="h-24 w-full" />}
          {candidate.map((c: CreatorSummary) => (
            <label
              key={c.id}
              className="flex items-center gap-2.5 rounded-md px-2 py-2 hover:bg-[#f7f9fc]"
            >
              <Checkbox
                checked={selected.has(c.id)}
                onCheckedChange={(v) => {
                  const next = new Set(selected);
                  if (v) next.add(c.id);
                  else next.delete(c.id);
                  setSelected(next);
                }}
              />
              <div className="min-w-0">
                <div className="text-[13.5px] font-medium">{c.displayName}</div>
                <div className="truncate text-[11.5px] text-[#8b94a8]">
                  {c.accounts.map((a) => `${platformLabels[a.platform]}·${a.nickname}`).join(" / ") || c.source || ""}
                </div>
              </div>
            </label>
          ))}
          {!isLoading && candidate.length === 0 && (
            <p className="py-6 text-center text-[13px] text-[#8b94a8]">达人库暂无可选达人。</p>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>取消</Button>
          <Button disabled={selected.size === 0 || mutation.isPending} onClick={() => mutation.mutate()}>
            加入项目
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ExternalCreatorDialog({
  open,
  onOpenChange,
  projectId,
  onDone,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  projectId: string;
  onDone: () => void;
}) {
  const [displayName, setDisplayName] = useState("");
  const [platform, setPlatform] = useState<string>("xiaohongshu");
  const [profileUrl, setProfileUrl] = useState("");
  const [nickname, setNickname] = useState("");

  useEffect(() => {
    if (open) {
      setDisplayName("");
      setProfileUrl("");
      setNickname("");
    }
  }, [open]);

  const mutation = useMutation({
    mutationFn: () =>
      opportunitiesApi.addExternal(projectId, {
        displayName,
        platform: platform as CreatorSummary["accounts"][number]["platform"],
        profileUrl: profileUrl.trim() || null,
        nickname: nickname.trim() || null,
        source: "客户点名",
      }),
    onSuccess: (res) => {
      toast.success(res.created ? "已创建临时达人并加入项目" : "已定位到已有达人，未重复创建");
      onOpenChange(false);
      onDone();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[460px]">
        <DialogHeader>
          <DialogTitle>添加外部达人（客户点名/临时）</DialogTitle>
          <DialogDescription>
            先以临时标记加入推进；同平台主页链接已存在时定位已有主体，不新建。
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 py-2">
          <div>
            <label className="mb-1 block text-[13px] font-medium">达人名称 *</label>
            <Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="客户给的称呼/昵称" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[13px] font-medium">平台</label>
              <Select value={platform} onValueChange={setPlatform}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(["xiaohongshu", "douyin", "weibo", "bilibili", "wechat"] as const).map((p) => (
                    <SelectItem key={p} value={p}>{platformLabels[p]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <label className="mb-1 block text-[13px] font-medium">昵称（可选）</label>
              <Input value={nickname} onChange={(e) => setNickname(e.target.value)} />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-[13px] font-medium">主页链接（可选，用于去重）</label>
            <Input value={profileUrl} onChange={(e) => setProfileUrl(e.target.value)} placeholder="https://…" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>取消</Button>
          <Button
            disabled={!displayName.trim() || mutation.isPending}
            onClick={() => mutation.mutate()}
          >
            加入项目
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

