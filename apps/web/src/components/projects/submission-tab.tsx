/*
 * 提报页签（B-01/B-02, Q-01/Q-02/Q-03）。
 * 真实读写：报价轮次、草稿批次、锁定快照、手动标已提报、逐项反馈、旧批复制新草稿、导出客户名单。
 * 采购价（报价）与对客价（提报展示价）分开；系统不加价；未谈价显示“待询价”不显示 0。
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  getProject,
  listOpportunities,
  listCreators,
  listQuotes,
  listBatches,
  createBatch,
  lockBatch,
  markBatchSubmitted,
  recordItemFeedback,
  cloneBatch,
  setQuoteStatus,
  yuanToCents,
  formatCents,
  platformLabel,
  contentTypeLabel,
  pricingModeLabel,
  taxBasisLabel,
  quoteStatusLabel,
  batchStatusLabel,
  feedbackLabel,
  type ProjectDTO,
  type OpportunityDTO,
  type CreatorDTO,
  type QuoteRevisionDTO,
  type SubmissionBatchDTO,
  type FeedbackStatus,
} from "@/lib/api/quotes";
import { QuoteEditorDialog } from "@/components/quotes/quote-editor-dialog";
import { ExportDialog } from "@/components/quotes/export-dialog";

interface Props {
  projectId: string;
}

export function SubmissionTab({ projectId }: Props) {
  const [project, setProject] = useState<ProjectDTO | null>(null);
  const [opps, setOpps] = useState<OpportunityDTO[]>([]);
  const [creators, setCreators] = useState<CreatorDTO[]>([]);
  const [quotesByOpp, setQuotesByOpp] = useState<Record<string, QuoteRevisionDTO[]>>({});
  const [batches, setBatches] = useState<SubmissionBatchDTO[]>([]);
  const [loading, setLoading] = useState(true);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editorOpp, setEditorOpp] = useState<OpportunityDTO | null>(null);
  const [exportOpen, setExportOpen] = useState(false);

  // 草稿批次表单
  const [draftOpp, setDraftOpp] = useState("");
  const [draftDeliverables, setDraftDeliverables] = useState<Record<string, boolean>>({});
  const [draftPrice, setDraftPrice] = useState("");
  const [pendingInquiry, setPendingInquiry] = useState(false);

  // 反馈表单（按 itemId 缓存）
  const [feedbackForm, setFeedbackForm] = useState<
    Record<string, { feedback: FeedbackStatus; note: string; per: Record<string, FeedbackStatus> }>
  >({});

  const safeCreators = creators ?? [];
  const safeOpps = opps ?? [];
  const safeBatches = batches ?? [];
  const creatorMap = useMemo(() => new Map(safeCreators.map((c) => [c.id, c])), [safeCreators]);

  const accountName = (creatorId: string, accountId: string | null) => {
    const c = creatorMap.get(creatorId);
    const a = c?.accounts.find((x) => x.id === accountId);
    return a ? `${platformLabel[a.platform]}·${a.nickname ?? "未命名"}` : "未绑定账号";
  };

  const refresh = useCallback(async () => {
    let p: ProjectDTO | null = null;
    let oppList: OpportunityDTO[] = [];
    let creatorList: CreatorDTO[] = [];
    let batchList: SubmissionBatchDTO[] = [];
    try { p = await getProject(projectId); } catch (e) { toast.error(e instanceof Error ? e.message : "项目加载失败"); }
    try { oppList = await listOpportunities(projectId); } catch (e) { toast.error(e instanceof Error ? e.message : "机会加载失败"); }
    try { creatorList = await listCreators(); } catch (e) { toast.error(e instanceof Error ? e.message : "达人加载失败"); }
    try { batchList = await listBatches(projectId); } catch (e) { toast.error(e instanceof Error ? e.message : "批次加载失败"); }

    setProject(p);
    setOpps(Array.isArray(oppList) ? oppList : []);
    setCreators(Array.isArray(creatorList) ? creatorList : []);
    setBatches(Array.isArray(batchList) ? batchList : []);

    const q: Record<string, QuoteRevisionDTO[]> = {};
    for (const o of Array.isArray(oppList) ? oppList : []) {
      try { q[o.id] = await listQuotes(o.id); } catch { q[o.id] = []; }
    }
    setQuotesByOpp(q);
    setLoading(false);
  }, [projectId]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const openEditor = (opp: OpportunityDTO) => {
    setEditorOpp(opp);
    setEditorOpen(true);
  };

  async function submitDraft() {
    if (!draftOpp) return toast.error("请选择机会");
    const deliverableIds =
      (safeOpps.find((o) => o.id === draftOpp)?.deliverables ?? [])
        .filter((d) => draftDeliverables[d.id])
        .map((d) => d.id);
    if (!deliverableIds.length) return toast.error("请勾选交付项");
    let cents: number | null = null;
    if (!pendingInquiry) {
      const parsed = yuanToCents(draftPrice);
      if (parsed === null) cents = null;
      else if (Number.isNaN(parsed)) return toast.error("对客价不能为负数或非法数字；留空即待询价");
      else cents = parsed;
    }
    try {
      await createBatch(projectId, {
        items: [{ opportunityId: draftOpp, deliverableIds, clientPriceCents: cents }],
      });
      toast.success("草稿批次已创建，锁定后才生成不可变快照");
      setDraftOpp("");
      setDraftDeliverables({});
      setDraftPrice("");
      setPendingInquiry(false);
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "创建失败");
    }
  }

  async function onLock(batchId: string) {
    try {
      await lockBatch(batchId);
      toast.success("已锁定快照（达人/账号/范围/对客展示价不可再改）");
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "锁定失败");
    }
  }

  async function onSubmit(batchId: string) {
    try {
      await markBatchSubmitted(batchId);
      toast.success("已手动标记为已提报（导出文件不等于已发送）");
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "标记失败");
    }
  }

  async function onClone(batchId: string) {
    try {
      await cloneBatch(batchId);
      toast.success("已从旧批复制新草稿（旧批反馈与状态不变）");
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "复制失败");
    }
  }

  async function onFeedback(itemId: string) {
    const form = feedbackForm[itemId];
    if (!form) return;
    try {
      await recordItemFeedback(itemId, {
        feedback: form.feedback,
        feedbackNote: form.note || undefined,
        perDeliverable: Object.fromEntries(
          Object.entries(form.per).map(([deliverableId, feedback]) => [deliverableId, { feedback, note: undefined }]),
        ),
      });
      toast.success("反馈已记录（逐项归属本批本条目录）");
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "反馈失败");
    }
  }

  async function onSetQuoteStatus(quote: QuoteRevisionDTO, status: "withdrawn" | "expired") {
    try {
      await setQuoteStatus(quote.id, status);
      toast.success(status === "withdrawn" ? "报价已撤回" : "报价已标记过期");
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "操作失败");
    }
  }

  if (loading) return <div className="text-sm text-muted-foreground">加载中…</div>;

  return (
    <div className="space-y-6">
      {/* 报价轮次 */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle>报价轮次（采购价；多轮保留，显式选用，不自动覆盖）</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {safeOpps.map((opp) => {
            const creator = creatorMap.get(opp.creatorId);
            const quotes = quotesByOpp[opp.id] ?? [];
            return (
              <div key={opp.id} className="space-y-2">
                <div className="flex items-center gap-2">
                  <span className="font-medium">{opp.name}</span>
                  <span className="text-sm text-muted-foreground">{creator?.displayName}</span>
                  <Button size="sm" variant="outline" onClick={() => openEditor(opp)}>新建报价轮次</Button>
                </div>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>轮次</TableHead>
                      <TableHead>方式</TableHead>
                      <TableHead>范围</TableHead>
                      <TableHead>采购价</TableHead>
                      <TableHead>税口径</TableHead>
                      <TableHead>有效期</TableHead>
                      <TableHead>状态</TableHead>
                      <TableHead>操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {quotes.length === 0 && (
                      <TableRow><TableCell colSpan={8} className="text-muted-foreground">暂无报价</TableCell></TableRow>
                    )}
                    {quotes.map((q) => (
                      <TableRow key={q.id}>
                        <TableCell>第{q.revisionNo}轮</TableCell>
                        <TableCell>{pricingModeLabel[q.pricingMode]}</TableCell>
                        <TableCell className="text-xs">
                          {q.pricingMode === "package"
                            ? `打包 ${q.deliverableIds.length} 项`
                            : q.lines
                                .map((l) => `${contentTypeLabel[opp.deliverables.find((d) => d.id === l.deliverableId)?.contentType ?? "other"]}×${l.quantity}`)
                                .join("；")}
                        </TableCell>
                        <TableCell>
                          {q.pricingMode === "package"
                            ? formatCents(q.packageAmountCents)
                            : q.lines.map((l) => formatCents(l.lineAmountCents)).join("；")}
                        </TableCell>
                        <TableCell>{taxBasisLabel[q.taxBasis]}</TableCell>
                        <TableCell className="text-xs">{q.validUntil ?? "—"}</TableCell>
                        <TableCell><Badge variant="outline">{quoteStatusLabel[q.status]}</Badge></TableCell>
                        <TableCell>
                          {q.status === "valid" && (
                            <div className="flex gap-1">
                              <Button size="sm" variant="ghost" onClick={() => onSetQuoteStatus(q, "withdrawn")}>撤回</Button>
                              <Button size="sm" variant="ghost" onClick={() => onSetQuoteStatus(q, "expired")}>过期</Button>
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            );
          })}
        </CardContent>
      </Card>

      {/* 新建草稿批次 */}
      <Card>
        <CardHeader><CardTitle>新建提报草稿（对客展示价另填，系统不加价）</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <Label>机会</Label>
              <Select value={draftOpp} onValueChange={(v) => { setDraftOpp(v); setDraftDeliverables({}); }}>
                <SelectTrigger><SelectValue placeholder="选择机会" /></SelectTrigger>
                <SelectContent>
                  {safeOpps.map((o) => (
                    <SelectItem key={o.id} value={o.id}>{o.name}（{creatorMap.get(o.creatorId)?.displayName}）</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>对客价（元，留空=待询价）</Label>
              <Input
                disabled={pendingInquiry}
                value={draftPrice}
                onChange={(e) => setDraftPrice(e.target.value)}
                placeholder="如 6000.00"
              />
            </div>
            <div className="flex items-end gap-2 pb-1">
              <input
                type="checkbox"
                id="pending-inquiry"
                checked={pendingInquiry}
                onChange={(e) => setPendingInquiry(e.target.checked)}
              />
              <Label htmlFor="pending-inquiry" className="text-sm">未谈价（待询价，不显示 0）</Label>
            </div>
          </div>
          {draftOpp && (
            <div className="space-y-1">
              <Label>交付项</Label>
              {safeOpps.find((o) => o.id === draftOpp)?.deliverables.map((d) => (
                <div key={d.id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={Boolean(draftDeliverables[d.id])}
                    onChange={() => setDraftDeliverables((p) => ({ ...p, [d.id]: !p[d.id] }))}
                  />
                  <span>{contentTypeLabel[d.contentType]}×{d.quantity}</span>
                  <span className="text-muted-foreground">
                    {accountName(safeOpps.find((o) => o.id === draftOpp)?.creatorId ?? "", d.accountId)}
                  </span>
                </div>
              ))}
            </div>
          )}
          <Button onClick={submitDraft}>创建草稿</Button>
        </CardContent>
      </Card>

      {/* 批次列表 */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle>提报批次（{safeBatches.length}）</CardTitle>
          <Button variant="outline" size="sm" onClick={() => setExportOpen(true)}>导出客户名单</Button>
        </CardHeader>
        <CardContent className="space-y-3">
          {safeBatches.length === 0 && <div className="text-sm text-muted-foreground">暂无批次</div>}
          {safeBatches.map((b) => (
            <div key={b.id} className="rounded-md border p-3 space-y-2">
              <div className="flex items-center gap-2">
                <span className="font-medium">{b.name}</span>
                <Badge variant="secondary">{batchStatusLabel[b.status]}</Badge>
                <span className="text-xs text-muted-foreground">
                  创建于 {b.createdAt.slice(0, 10)}{b.submittedAt ? ` · 已提报 ${b.submittedAt.slice(0, 10)}` : ""}
                </span>
                <div className="ml-auto flex gap-1">
                  {b.status === "draft" && <Button size="sm" onClick={() => onLock(b.id)}>锁定快照</Button>}
                  {(b.status === "locked" || b.status === "feedback") && (
                    <Button size="sm" variant="outline" onClick={() => onSubmit(b.id)}>手动标已提报</Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => onClone(b.id)}>复制新草稿</Button>
                </div>
              </div>
              {b.items.map((item) => {
                const opp = safeOpps.find((o) => o.id === item.opportunityId);
                const creator = opp ? creatorMap.get(opp.creatorId) : undefined;
                const form = feedbackForm[item.id] ?? {
                  feedback: item.feedback,
                  note: item.feedbackNote ?? "",
                  per: {},
                };
                return (
                  <div key={item.id} className="pl-2 space-y-2">
                    <div className="text-sm">
                      <Badge variant="outline">{feedbackLabel[item.feedback]}</Badge>
                      <span className="ml-2">{creator?.displayName} · {formatCents(item.clientPriceCents)}</span>
                      {item.snapshot && (
                        <span className="ml-2 text-xs text-muted-foreground">
                          快照：{item.snapshot.creatorDisplayName}（{item.snapshot.accountNicknames.join("、")}）
                        </span>
                      )}
                    </div>
                    {b.status !== "draft" && (
                      <div className="grid grid-cols-[120px_1fr_auto] gap-2 items-center">
                        <Select
                          value={form.feedback}
                          onValueChange={(v) =>
                            setFeedbackForm((p) => ({ ...p, [item.id]: { ...form, feedback: v as FeedbackStatus } }))
                          }
                        >
                          <SelectTrigger><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="approved">通过</SelectItem>
                            <SelectItem value="rejected">不通过</SelectItem>
                            <SelectItem value="adjustment">需调整</SelectItem>
                            <SelectItem value="pending">待反馈</SelectItem>
                          </SelectContent>
                        </Select>
                        <Input
                          placeholder="反馈备注（内部）"
                          value={form.note}
                          onChange={(e) => setFeedbackForm((p) => ({ ...p, [item.id]: { ...form, note: e.target.value } }))}
                        />
                        <Button size="sm" variant="outline" onClick={() => onFeedback(item.id)}>保存反馈</Button>
                      </div>
                    )}
                    {opp?.deliverables.filter((d) => item.deliverableIds.includes(d.id)).map((d) => (
                      <div key={d.id} className="grid grid-cols-[200px_160px] gap-2 items-center pl-4 text-xs">
                        <span>{contentTypeLabel[d.contentType]}×{d.quantity}（{accountName(opp.creatorId, d.accountId)}）</span>
                        <Select
                          value={item.deliverableFeedback[d.id]?.feedback ?? "pending"}
                          onValueChange={(v) =>
                            setFeedbackForm((p) => ({
                              ...p,
                              [item.id]: { ...form, per: { ...form.per, [d.id]: v as FeedbackStatus } },
                            }))
                          }
                        >
                          <SelectTrigger><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="approved">通过</SelectItem>
                            <SelectItem value="rejected">不通过</SelectItem>
                            <SelectItem value="adjustment">需调整</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          ))}
        </CardContent>
      </Card>

      {editorOpp && (
        <QuoteEditorDialog
          open={editorOpen}
          onOpenChange={setEditorOpen}
          opportunity={editorOpp}
          creator={creatorMap.get(editorOpp.creatorId)}
          onSaved={refresh}
        />
      )}
      <ExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        projectId={projectId}
        projectName={project?.name ?? ""}
        batches={batches}
      />
    </div>
  );
}
