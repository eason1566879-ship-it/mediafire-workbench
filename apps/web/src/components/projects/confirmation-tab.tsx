/*
 * 合作确认页签（Q-04/S-01, B-03）。
 * - 正式确认显式提交；确认前预检（账号/范围/数量/选中报价/对客价与税口径/双方依据/档期）；
 * - 缺关键依据拒绝；允许部分范围确认（包价拆单项须另记单项新报价）；
 * - 锁定快照；更正须撤销（写原因）再新建；撤销后当前名单只含有效确认，历史保留；
 * - 客户版/内部版最终名单导出。
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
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
  listOpportunities,
  listCreators,
  listQuotes,
  listConfirmations,
  validateReady,
  confirmDeal,
  revokeDeal,
  yuanToCents,
  formatCents,
  platformLabel,
  contentTypeLabel,
  pricingModeLabel,
  taxBasisLabel,
  type OpportunityDTO,
  type CreatorDTO,
  type QuoteRevisionDTO,
  type ConfirmationDTO,
} from "@/lib/api/quotes";
import { ExportDialog } from "@/components/quotes/export-dialog";

interface Props {
  projectId: string;
}

interface ConfirmForm {
  selectedQuoteId: string;
  scope: Record<string, boolean>;
  clientPrice: string;
  pendingInquiry: boolean;
  clientBasis: string;
  creatorBasis: string;
  schedule: string;
  terms: string;
  errors: string[];
}

const emptyForm = (): ConfirmForm => ({
  selectedQuoteId: "",
  scope: {},
  clientPrice: "",
  pendingInquiry: false,
  clientBasis: "",
  creatorBasis: "",
  schedule: "",
  terms: "",
  errors: [],
});

export function ConfirmationTab({ projectId }: Props) {
  const [opps, setOpps] = useState<OpportunityDTO[]>([]);
  const [creators, setCreators] = useState<CreatorDTO[]>([]);
  const [quotesByOpp, setQuotesByOpp] = useState<Record<string, QuoteRevisionDTO[]>>({});
  const [confsByOpp, setConfsByOpp] = useState<Record<string, ConfirmationDTO[]>>({});
  const [forms, setForms] = useState<Record<string, ConfirmForm>>({});
  const [revokeReason, setRevokeReason] = useState<Record<string, string>>({});
  const [revoking, setRevoking] = useState<Record<string, boolean>>({});
  const [exportOpen, setExportOpen] = useState(false);
  const [loading, setLoading] = useState(true);

  const safeCreators = creators ?? [];
  const safeOpps = opps ?? [];
  const creatorMap = useMemo(() => new Map(safeCreators.map((c) => [c.id, c])), [safeCreators]);

  const refresh = useCallback(async () => {
    let oppList: OpportunityDTO[] = [];
    let creatorList: CreatorDTO[] = [];
    try { oppList = await listOpportunities(projectId); } catch (e) { toast.error(e instanceof Error ? e.message : "机会加载失败"); }
    try { creatorList = await listCreators(); } catch (e) { toast.error(e instanceof Error ? e.message : "达人加载失败"); }
    setOpps(Array.isArray(oppList) ? oppList : []);
    setCreators(Array.isArray(creatorList) ? creatorList : []);
    const q: Record<string, QuoteRevisionDTO[]> = {};
    const c: Record<string, ConfirmationDTO[]> = {};
    for (const o of Array.isArray(oppList) ? oppList : []) {
      try { q[o.id] = await listQuotes(o.id); } catch { q[o.id] = []; }
      try { c[o.id] = await listConfirmations(o.id); } catch { c[o.id] = []; }
    }
    setQuotesByOpp(q);
    setConfsByOpp(c);
    setLoading(false);
  }, [projectId]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const form = (oppId: string) => forms[oppId] ?? emptyForm();
  const setForm = (oppId: string, patch: Partial<ConfirmForm>) =>
    setForms((p) => ({ ...p, [oppId]: { ...form(oppId), ...patch } }));

  function pickQuote(opp: OpportunityDTO, quoteId: string) {
    const q = quotesByOpp[opp.id]?.find((x) => x.id === quoteId);
    const scope: Record<string, boolean> = {};
    q?.deliverableIds.forEach((d) => (scope[d] = true));
    setForm(opp.id, { selectedQuoteId: quoteId, scope, errors: [] });
  }

  async function submitConfirm(opp: OpportunityDTO) {
    const f = form(opp.id);
    const scope = Object.entries(f.scope).filter(([, v]) => v).map(([id]) => id);
    let clientCents: number | null = null;
    if (!f.pendingInquiry) {
      const parsed = yuanToCents(f.clientPrice);
      if (parsed === null) clientCents = null;
      else if (Number.isNaN(parsed)) return toast.error("对客价不能为负；留空即待询价");
      else clientCents = parsed;
    }
    const payload = {
      opportunityId: opp.id,
      deliverableIds: scope,
      selectedQuoteId: f.selectedQuoteId,
      clientPriceCents: clientCents,
      clientBasis: f.clientBasis.trim(),
      creatorBasis: f.creatorBasis.trim(),
      schedule: f.schedule.trim() || "双方同意待定",
      terms: f.terms.trim() || undefined,
    };
    const ready = await validateReady(payload).catch((e) => ({ ok: false, errors: [e instanceof Error ? e.message : "预检失败"] }));
    if (!ready.ok) {
      setForm(opp.id, { errors: ready.errors });
      return;
    }
    try {
      await confirmDeal(payload);
      toast.success("已正式确认（快照已锁定）");
      setForms((p) => ({ ...p, [opp.id]: emptyForm() }));
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "确认失败");
    }
  }

  async function onRevoke(cf: ConfirmationDTO) {
    const reason = (revokeReason[cf.id] ?? "").trim();
    if (!reason) return toast.error("撤销必须填写原因（更正须撤销后另记新确认）");
    setRevoking((p) => ({ ...p, [cf.id]: true }));
    try {
      await revokeDeal(cf.id, reason);
      toast.success("已撤销，历史保留；当前名单只含有效确认");
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "撤销失败");
    } finally {
      setRevoking((p) => ({ ...p, [cf.id]: false }));
    }
  }

  if (loading) return <div className="text-sm text-muted-foreground">加载中…</div>;

  return (
    <div className="space-y-6">
      <div className="flex justify-end">
        <Button variant="outline" size="sm" onClick={() => setExportOpen(true)}>导出最终合作名单</Button>
      </div>

      {safeOpps.map((opp) => {
        const creator = creatorMap.get(opp.creatorId);
        const quotes = (quotesByOpp[opp.id] ?? []).filter((q) => q.status === "valid");
        const confs = confsByOpp[opp.id] ?? [];
        const f = form(opp.id);
        const picked = quotes.find((q) => q.id === f.selectedQuoteId);
        const validConfs = confs.filter((c) => c.status === "confirmed");
        return (
          <Card key={opp.id}>
            <CardHeader>
              <CardTitle>{opp.name} · {creator?.displayName}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {/* 确认表单 */}
              <div className="rounded-md border p-3 space-y-3">
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label>选定有效报价轮次（显式选择，不用最新）</Label>
                    <Select value={f.selectedQuoteId} onValueChange={(v) => pickQuote(opp, v)}>
                      <SelectTrigger><SelectValue placeholder="选择有效报价" /></SelectTrigger>
                      <SelectContent>
                        {quotes.map((q) => (
                          <SelectItem key={q.id} value={q.id}>
                            第{q.revisionNo}轮 · {pricingModeLabel[q.pricingMode]} · {taxBasisLabel[q.taxBasis]} ·{" "}
                            {q.pricingMode === "package" ? formatCents(q.packageAmountCents) : q.lines.map((l) => formatCents(l.lineAmountCents)).join("/")}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label>对客价（元，留空=待询价；不自动套采购价、不算利润）</Label>
                    <Input
                      disabled={f.pendingInquiry}
                      value={f.clientPrice}
                      onChange={(e) => setForm(opp.id, { clientPrice: e.target.value })}
                      placeholder="如 6000.00"
                    />
                    <div className="flex items-center gap-2 text-xs">
                      <input
                        type="checkbox"
                        checked={f.pendingInquiry}
                        onChange={(e) => setForm(opp.id, { pendingInquiry: e.target.checked })}
                      />
                      未谈价（待询价）
                    </div>
                  </div>
                </div>

                {picked && (
                  <div className="space-y-1">
                    <Label>确认范围（包价不可拆单项；部分通过须另记单项新报价）</Label>
                    {picked.deliverableIds.map((did) => {
                      const d = opp.deliverables.find((x) => x.id === did);
                      if (!d) return null;
                      const acc = creator?.accounts.find((a) => a.id === d.accountId);
                      return (
                        <div key={did} className="flex items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            checked={Boolean(f.scope[did])}
                            onChange={() => setForm(opp.id, { scope: { ...f.scope, [did]: !f.scope[did] } })}
                          />
                          <span>{contentTypeLabel[d.contentType]}×{d.quantity}</span>
                          <span className="text-muted-foreground">
                            {d.accountId && acc ? `${platformLabel[acc.platform]}·${acc.nickname}` : "未绑定账号"}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label>客户确认依据（时间/渠道/摘要，必填）</Label>
                    <Textarea value={f.clientBasis} onChange={(e) => setForm(opp.id, { clientBasis: e.target.value })} placeholder="如：客户微信 10-18 确认通过" />
                  </div>
                  <div className="space-y-1.5">
                    <Label>达人侧依据（时间/渠道/摘要，必填）</Label>
                    <Textarea value={f.creatorBasis} onChange={(e) => setForm(opp.id, { creatorBasis: e.target.value })} placeholder="如：达人邮件 10-18 确认档期" />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label>档期（留空=双方同意待定）</Label>
                    <Input value={f.schedule} onChange={(e) => setForm(opp.id, { schedule: e.target.value })} placeholder="如 11月下旬 / 双方同意待定" />
                  </div>
                  <div className="space-y-1.5">
                    <Label>最终条件（可选）</Label>
                    <Input value={f.terms} onChange={(e) => setForm(opp.id, { terms: e.target.value })} placeholder="素材/授权/排他等" />
                  </div>
                </div>

                {f.errors.length > 0 && (
                  <ul className="text-xs text-destructive list-disc pl-5">
                    {f.errors.map((errText, i) => <li key={i}>{errText}</li>)}
                  </ul>
                )}
                <Button onClick={() => submitConfirm(opp)} disabled={!f.selectedQuoteId}>正式提交确认</Button>
              </div>

              {/* 确认记录 */}
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>状态</TableHead>
                    <TableHead>选定轮次</TableHead>
                    <TableHead>采购价</TableHead>
                    <TableHead>对客价</TableHead>
                    <TableHead>税口径</TableHead>
                    <TableHead>档期</TableHead>
                    <TableHead>确认日期</TableHead>
                    <TableHead>撤销/操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {confs.length === 0 && (
                    <TableRow><TableCell colSpan={8} className="text-muted-foreground">暂无确认记录</TableCell></TableRow>
                  )}
                  {confs.map((cf) => {
                    const q = quotesByOpp[opp.id]?.find((x) => x.id === cf.selectedQuoteId);
                    const revoked = cf.status === "revoked";
                    return (
                      <TableRow key={cf.id} className={revoked ? "opacity-60" : ""}>
                        <TableCell><Badge variant={revoked ? "outline" : "default"}>{revoked ? "已撤销" : "已确认"}</Badge></TableCell>
                        <TableCell className="text-xs">{q ? `第${q.revisionNo}轮·${pricingModeLabel[q.pricingMode]}` : cf.selectedQuoteId.slice(-6)}</TableCell>
                        <TableCell className="text-xs">
                          {q && q.pricingMode === "package" ? formatCents(q.packageAmountCents) : formatCents(cf.snapshot?.purchaseTotalCents ?? null)}
                        </TableCell>
                        <TableCell>{formatCents(cf.clientPriceCents)}</TableCell>
                        <TableCell className="text-xs">{q ? taxBasisLabel[q.taxBasis] : "—"}</TableCell>
                        <TableCell className="text-xs">{cf.schedule ?? "—"}</TableCell>
                        <TableCell className="text-xs">{cf.createdAt.slice(0, 10)}</TableCell>
                        <TableCell>
                          {!revoked ? (
                            <div className="flex items-center gap-1">
                              <Input
                                className="w-32 h-7 text-xs"
                                placeholder="撤销原因"
                                value={revokeReason[cf.id] ?? ""}
                                onChange={(e) => setRevokeReason((p) => ({ ...p, [cf.id]: e.target.value }))}
                              />
                              <Button size="sm" variant="ghost" disabled={revoking[cf.id]} onClick={() => onRevoke(cf)}>撤销</Button>
                            </div>
                          ) : (
                            <span className="text-xs text-muted-foreground">原因：{cf.revokeReason}</span>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              <div className="text-xs text-muted-foreground">
                当前有效确认 {validConfs.length} 条（已撤销不计入，历史仍在上表）
              </div>
            </CardContent>
          </Card>
        );
      })}

      <ExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        projectId={projectId}
        projectName=""
        batches={[]}
      />
    </div>
  );
}
