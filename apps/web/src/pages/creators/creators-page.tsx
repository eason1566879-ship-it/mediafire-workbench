import { useEffect, useMemo, useState } from "react";
import {
  Search,
  UsersRound,
  UserPlus,
  Columns3,
  ChevronDown,
  GitMerge,
  AlertTriangle,
  MessageCircle,
} from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Avatar } from "@/components/shared/avatar";
import { PlatformTag } from "@/components/shared/platform-tag";
import { CreatorDetailSheet } from "@/components/creators/creator-detail-sheet";
import { MergeDialog } from "@/components/creators/merge-dialog";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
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
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";

import { creatorsApi, type CreatorDTO } from "@/lib/api/creators";
import { projectsApi, opportunitiesApi, type ProjectDTO } from "@/lib/api/projects";
import { formatFollowers, formatDate } from "@/lib/format";

const optionalColumns = [
  { key: "platform", label: "平台" },
  { key: "followers", label: "粉丝及日期" },
  { key: "tags", label: "标签" },
  { key: "contact", label: "联系信息" },
] as const;

type ColumnKey = (typeof optionalColumns)[number]["key"];

export default function CreatorsPage() {
  const qc = useQueryClient();
  const [query, setQuery] = useState("");
  const [platformFilter, setPlatformFilter] = useState("all");
  const [assetFilter, setAssetFilter] = useState("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [hiddenCols, setHiddenCols] = useState<Set<ColumnKey>>(new Set());
  const [detailId, setDetailId] = useState<string | null>(null);
  const [joinOpen, setJoinOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["creators"],
    queryFn: () => creatorsApi.list(),
  });

  const creators = data ?? [];

  const filtered = useMemo(() => {
    return creators.filter((c) => {
      if (assetFilter !== "all" && c.assetStatus !== assetFilter) return false;
      if (platformFilter !== "all" && !(c.accounts ?? []).some((a) => a.platform === platformFilter))
        return false;
      if (query.trim()) {
        const q = query.trim().toLowerCase();
        const hay = [c.displayName, ...(c.aliases ?? []), ...(c.accounts ?? []).map((a) => a.nickname)]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [creators, query, platformFilter, assetFilter]);

  const allChecked = filtered.length > 0 && filtered.every((c) => selected.has(c.id));
  const someChecked = filtered.some((c) => selected.has(c.id));

  const toggleAll = () => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allChecked) filtered.forEach((c) => next.delete(c.id));
      else filtered.forEach((c) => next.add(c.id));
      return next;
    });
  };

  const toggleOne = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const showCol = (key: ColumnKey) => !hiddenCols.has(key);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["creators"] });
    refetch();
  };

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="达人库"
        description="个人私有达人资产 · 主体与平台账号、联系人和历史报价"
        actions={
          <>
            <Button variant="outline" onClick={() => setMergeOpen(true)}>
              <GitMerge className="mr-1.5 h-4 w-4" />
              合并
            </Button>
            <Button onClick={() => setNewOpen(true)}>
              <UserPlus className="mr-1.5 h-4 w-4" />
              新建达人
            </Button>
          </>
        }
      />

      {/* 工具栏 */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[#e3e7ee] bg-white px-6 py-2.5">
        <div className="relative w-64">
          <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8b94a8]" />
          <Input
            className="h-9 pl-8"
            placeholder="搜索达人名 / 别名 / 账号昵称"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        <Select value={platformFilter} onValueChange={setPlatformFilter}>
          <SelectTrigger className="h-9 w-32">
            <SelectValue placeholder="平台" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部平台</SelectItem>
            <SelectItem value="xiaohongshu">小红书</SelectItem>
            <SelectItem value="douyin">抖音</SelectItem>
            <SelectItem value="weibo">微博</SelectItem>
            <SelectItem value="bilibili">B站</SelectItem>
            <SelectItem value="wechat">微信</SelectItem>
          </SelectContent>
        </Select>

        <Select value={assetFilter} onValueChange={setAssetFilter}>
          <SelectTrigger className="h-9 w-32">
            <SelectValue placeholder="资产" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部资产</SelectItem>
            <SelectItem value="library">达人库</SelectItem>
            <SelectItem value="temporary">临时达人</SelectItem>
          </SelectContent>
        </Select>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" className="h-9">
              <Columns3 className="mr-1.5 h-4 w-4" />
              列
              <ChevronDown className="ml-1 h-3.5 w-3.5 text-[#8b94a8]" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-44">
            <DropdownMenuLabel>显示列</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {optionalColumns.map((col) => (
              <DropdownMenuCheckboxItem
                key={col.key}
                checked={showCol(col.key)}
                onCheckedChange={(v) =>
                  setHiddenCols((prev) => {
                    const next = new Set(prev);
                    if (v) next.delete(col.key);
                    else next.add(col.key);
                    return next;
                  })
                }
                onSelect={(e) => e.preventDefault()}
              >
                {col.label}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* 批量操作条 */}
      {selected.size > 0 && (
        <div className="flex shrink-0 items-center gap-3 border-b border-[#c9d6ff] bg-[#eaf0ff] px-6 py-2">
          <UserPlus className="h-4 w-4 text-[#315cff]" />
          <span className="text-[13px] font-medium text-[#2a46b8]">已选 {selected.size} 个达人</span>
          <Button size="sm" className="h-8" onClick={() => setJoinOpen(true)}>
            批量加入项目
          </Button>
          <Button size="sm" variant="ghost" className="h-8" onClick={() => setSelected(new Set())}>
            取消选择
          </Button>
        </div>
      )}

      {/* 表格 / 状态区 */}
      {isLoading ? (
        <div className="flex min-h-0 flex-1 items-center justify-center px-6 py-10">
          <div className="w-full max-w-2xl space-y-1">
            {Array.from({ length: 9 }).map((_, i) => (
              <div key={i} className="flex items-center gap-3 rounded px-2 py-2.5">
                <Skeleton className="h-8 w-8 rounded-full" />
                <div className="flex-1 space-y-1.5">
                  <Skeleton className="h-3.5 w-28" />
                  <Skeleton className="h-3 w-20" />
                </div>
                <Skeleton className="h-4 w-16" />
              </div>
            ))}
          </div>
        </div>
      ) : isError ? (
        <div className="flex min-h-0 flex-1 items-center justify-center px-6 py-10">
          <div className="flex flex-col items-center gap-3 text-center">
            <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[#fdecec]">
              <AlertTriangle className="h-5 w-5 text-[#cf3a40]" />
            </span>
            <div>
              <p className="text-[14px] font-medium">达人列表加载失败</p>
              <p className="mt-0.5 text-[12.5px] text-[#8b94a8]">请确认本地服务已启动后重试</p>
            </div>
            <Button size="sm" variant="outline" onClick={refresh}>重新加载</Button>
          </div>
        </div>
      ) : filtered.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center px-6 py-10">
          {creators.length === 0 ? (
            <div className="flex flex-col items-center gap-3 text-center">
              <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[#f1f3f7]">
                <UsersRound className="h-5 w-5 text-[#5c6678]" />
              </span>
              <div>
                <p className="text-[14px] font-medium">达人库是空的</p>
                <p className="mt-0.5 text-[12.5px] text-[#8b94a8]">可从飞书资源表开始，也可手动新建达人</p>
              </div>
              <div className="flex gap-2">
                <Button size="sm" onClick={() => setNewOpen(true)}>新建达人</Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-3 text-center">
              <Search className="h-6 w-6 text-[#b3bac8]" />
              <p className="text-[14px] font-medium">没有符合当前筛选的达人</p>
              <Button size="sm" variant="outline" onClick={() => { setQuery(""); setPlatformFilter("all"); setAssetFilter("all"); }}>
                清空筛选
              </Button>
            </div>
          )}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          <Table className="table-fixed border-collapse">
            <TableHeader className="sticky top-0 z-10">
              <TableRow className="bg-[#f7f8fa] hover:bg-[#f7f8fa]">
                <TableHead className="h-10 w-10 px-3">
                  <Checkbox checked={allChecked || (someChecked && "indeterminate")} onCheckedChange={toggleAll} aria-label="全选" />
                </TableHead>
                <TableHead className="h-10 w-[210px]">达人 / 账号</TableHead>
                {showCol("platform") && <TableHead className="h-10 w-[120px]">平台</TableHead>}
                {showCol("followers") && <TableHead className="h-10 w-[150px]">粉丝及日期</TableHead>}
                {showCol("tags") && <TableHead className="h-10 w-[150px]">标签</TableHead>}
                {showCol("contact") && <TableHead className="h-10 w-[110px]">联系信息</TableHead>}
                <TableHead className="h-10 w-[76px] text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((c: CreatorDTO) => {
                const checked = selected.has(c.id);
                const accounts = c.accounts ?? [];
                const primary = accounts[0];
                return (
                  <TableRow key={c.id} data-state={checked ? "selected" : undefined} className={checked ? "bg-[#eaf0ff]/60" : undefined}>
                    <TableCell className="px-3 py-2.5">
                      <Checkbox checked={checked} onCheckedChange={() => toggleOne(c.id)} aria-label={`选择 ${c.displayName}`} />
                    </TableCell>
                    <TableCell className="py-2.5">
                      <div className="flex items-center gap-2.5">
                        <Avatar name={c.displayName} size={32} />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 text-[13.5px] font-medium">
                            {c.displayName}
                            {c.assetStatus === "temporary" && (
                              <span className="rounded bg-[#fdf0e0] px-1 py-px text-[10.5px] text-[#a85d10]">临时</span>
                            )}
                          </div>
                          <div className="truncate text-[12px] text-[#8b94a8]">
                            {primary?.nickname ?? "未填账号"}
                            {accounts.length > 1 && ` · +${accounts.length - 1} 个账号`}
                          </div>
                        </div>
                      </div>
                    </TableCell>
                    {showCol("platform") && (
                      <TableCell className="py-2.5">
                        <div className="flex flex-wrap gap-1">
                          {accounts.map((a) => (
                            <PlatformTag key={a.id} platform={a.platform} />
                          ))}
                        </div>
                      </TableCell>
                    )}
                    {showCol("followers") && (
                      <TableCell className="py-2.5">
                        <div className="space-y-0.5">
                          {accounts.map((a) => (
                            <div key={a.id} className="text-[12.5px] font-medium">
                              {formatFollowers(a.followers)}
                              <span className="ml-1 text-[11px] font-normal text-[#8b94a8]">
                                {formatDate(a.followersObservedAt)}
                              </span>
                            </div>
                          ))}
                        </div>
                      </TableCell>
                    )}
                    {showCol("tags") && (
                      <TableCell className="py-2.5">
                        <div className="flex flex-wrap gap-1">
                          {c.tags?.slice(0, 3).map((t) => (
                            <span key={t} className="rounded bg-[#f1f3f7] px-1.5 py-0.5 text-[11.5px] text-[#44506a]">{t}</span>
                          ))}
                        </div>
                      </TableCell>
                    )}
                    {showCol("contact") && (
                      <TableCell className="py-2.5">
                        <span className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[#15915f]">
                          <MessageCircle className="h-3.5 w-3.5" />
                          详情查看
                        </span>
                      </TableCell>
                    )}
                    <TableCell className="py-2.5 text-right">
                      <Button size="sm" variant="ghost" className="h-8 px-2 text-[#315cff]" onClick={() => setDetailId(c.id)}>
                        详情
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      <div className="flex shrink-0 items-center justify-between border-t border-[#e3e7ee] bg-white px-6 py-2 text-[12px] text-[#8b94a8]">
        <span>共 {filtered.length} 个达人（达人库总计 {creators.length} 个）</span>
        {selected.size > 0 && <span>已选 {selected.size} 个</span>}
      </div>

      <CreatorDetailSheet creatorId={detailId} open={detailId !== null} onOpenChange={(o) => { if (!o) setDetailId(null); }} onChanged={refresh} />
      <MergeDialog open={mergeOpen} onOpenChange={setMergeOpen} onMerged={refresh} />
      <NewCreatorDialog open={newOpen} onOpenChange={setNewOpen} onCreated={refresh} />
      <BatchJoinDialog
        open={joinOpen}
        onOpenChange={setJoinOpen}
        creatorIds={Array.from(selected)}
        onDone={() => {
          setSelected(new Set());
          refresh();
        }}
      />
    </div>
  );
}

/* 最小新建达人表单（真实 POST /creators） */
function NewCreatorDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (v: boolean) => void; onCreated: () => void }) {
  const [displayName, setDisplayName] = useState("");
  const [platform, setPlatform] = useState("xiaohongshu");
  const [platformUserId, setPlatformUserId] = useState("");
  const [nickname, setNickname] = useState("");
  const [profileUrl, setProfileUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await creatorsApi.create({
        displayName: displayName.trim(),
        accounts: [
          {
            platform: platform as CreatorDTO["accounts"][number]["platform"],
            platformUserId: platformUserId.trim() || null,
            nickname: nickname.trim() || displayName.trim(),
            profileUrl: profileUrl.trim() || null,
          },
        ],
      });
      setDisplayName(""); setPlatformUserId(""); setNickname(""); setProfileUrl("");
      onCreated();
      onOpenChange(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "创建失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>新建达人</DialogTitle>
          <DialogDescription>手动登记主体；平台稳定ID按文本保留前导零。</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <label className="flex flex-col gap-1">达人名称 *
            <Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="显示名" />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">平台
              <select className="h-9 rounded-md border border-input px-2" value={platform} onChange={(e) => setPlatform(e.target.value)}>
                <option value="xiaohongshu">小红书</option>
                <option value="douyin">抖音</option>
                <option value="weibo">微博</option>
                <option value="bilibili">B站</option>
                <option value="wechat">微信</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">平台稳定ID
              <Input value={platformUserId} onChange={(e) => setPlatformUserId(e.target.value)} placeholder="文本，保前导零" />
            </label>
          </div>
          <label className="flex flex-col gap-1">账号昵称
            <Input value={nickname} onChange={(e) => setNickname(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1">主页链接
            <Input value={profileUrl} onChange={(e) => setProfileUrl(e.target.value)} />
          </label>
          {error && <p className="text-sm text-red-600">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
          <Button onClick={submit} disabled={busy || !displayName.trim()}>创建</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* 批量加入项目：真实调用 opportunitiesApi.addCreators，项目×达人幂等，已存在按 created=false 跳过 */
function BatchJoinDialog({
  open,
  onOpenChange,
  creatorIds,
  onDone,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  creatorIds: string[];
  onDone: () => void;
}) {
  const [projectId, setProjectId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ created: number; skipped: number } | null>(null);

  const { data: projects, isLoading: projectsLoading } = useQuery({
    queryKey: ["projects"],
    queryFn: () => projectsApi.list(),
    enabled: open,
  });

  useEffect(() => {
    if (open) {
      setProjectId("");
      setError(null);
      setResult(null);
    }
  }, [open]);

  const submit = async () => {
    if (!projectId) {
      setError("请选择目标项目");
      return;
    }
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const rows = await opportunitiesApi.addCreators(projectId, creatorIds);
      const created = rows.filter((r) => r.created).length;
      const skipped = rows.length - created;
      setResult({ created, skipped });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "加入项目失败");
    } finally {
      setBusy(false);
    }
  };

  const list = projects ?? [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>批量加入项目</DialogTitle>
          <DialogDescription>
            已选 {creatorIds.length} 个达人，加入目标项目后各生成一个合作机会；已在项目中的达人会被幂等跳过。
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <label className="flex flex-col gap-1">目标项目
            <select
              className="h-9 rounded-md border border-input px-2"
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              disabled={projectsLoading}
            >
              <option value="">{projectsLoading ? "加载项目…" : "选择项目…"}</option>
              {list.map((p: ProjectDTO) => (
                <option key={p.id} value={p.id}>
                  {p.name}{p.client ? ` · ${p.client}` : ""}
                </option>
              ))}
            </select>
          </label>

          {result && (
            <div className="rounded-md bg-emerald-50 px-3 py-2 text-emerald-800">
              新建 {result.created} 个机会{result.skipped > 0 ? `，已存在跳过 ${result.skipped} 个` : ""}。
            </div>
          )}
          {error && <p className="text-sm text-red-600">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>关闭</Button>
          {!result && (
            <Button onClick={submit} disabled={busy || !projectId || creatorIds.length === 0}>
              {busy ? "提交中…" : "加入项目"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
