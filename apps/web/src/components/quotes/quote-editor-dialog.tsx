/*
 * 报价轮次编辑器（Q-01/Q-02/Q-03）。
 * - 每次保存都是新轮次，不覆盖旧轮；显式选择轮次在确认页完成；
 * - 单项/打包二选一，一轮一种计价；包价只计一次、不可拆单项；
 * - 这里填的是采购价（对外谈的成本），对客价在提报/确认时另填，系统不自动加价；
 * - 税口径 unknown 只能存草稿，不能标有效。
 */
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  saveQuote,
  yuanToCents,
  platformLabel,
  contentTypeLabel,
  type OpportunityDTO,
  type CreatorDTO,
  type PricingMode,
  type TaxBasis,
  type QuoteStatus,
} from "@/lib/api/quotes";

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  opportunity: OpportunityDTO;
  creator?: CreatorDTO;
  onSaved: () => void;
}

export function QuoteEditorDialog({ open, onOpenChange, opportunity, creator, onSaved }: Props) {
  const [providerName, setProviderName] = useState("");
  const [mode, setMode] = useState<PricingMode>("itemized");
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [unitPrices, setUnitPrices] = useState<Record<string, string>>({});
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [packageAmount, setPackageAmount] = useState("");
  const [taxBasis, setTaxBasis] = useState<TaxBasis>("inclusive");
  const [validUntil, setValidUntil] = useState("");
  const [conditions, setConditions] = useState("");
  const [status, setStatus] = useState<QuoteStatus>("valid");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setProviderName("");
      setMode("itemized");
      setSelected({});
      setUnitPrices({});
      setQuantities({});
      setPackageAmount("");
      setTaxBasis("inclusive");
      setValidUntil("");
      setConditions("");
      setStatus("valid");
    }
  }, [open]);

  const selectedIds = useMemo(
    () => opportunity.deliverables.filter((d) => selected[d.id]).map((d) => d.id),
    [selected, opportunity],
  );

  const accountName = (accountId: string | null) =>
    creator?.accounts.find((a) => a.id === accountId)?.nickname ?? "未绑定账号";

  const toggle = (id: string) => setSelected((p) => ({ ...p, [id]: !p[id] }));

  async function submit() {
    if (!providerName.trim()) return toast.error("请填写报价方（商务/机构）");
    if (!selectedIds.length) return toast.error("请至少选择一个交付项");

    try {
      setSaving(true);
      if (mode === "itemized") {
        const lines = opportunity.deliverables
          .filter((d) => selected[d.id])
          .map((d) => {
            const cents = yuanToCents(unitPrices[d.id] ?? "");
            if (cents === null || Number.isNaN(cents)) throw new Error(`请填写「${contentTypeLabel[d.contentType]}」的采购单价（留空视为未填，不能是负数）`);
            const qty = Number(quantities[d.id] ?? String(d.quantity));
            return { deliverableId: d.id, quantity: Number.isFinite(qty) && qty > 0 ? qty : d.quantity, unitPriceCents: cents };
          });
        await saveQuote({
          opportunityId: opportunity.id,
          providerName: providerName.trim(),
          pricingMode: "itemized",
          deliverableIds: selectedIds,
          lines,
          taxBasis,
          validUntil: validUntil || null,
          conditions: conditions.trim() || null,
          status,
        });
      } else {
        const cents = yuanToCents(packageAmount);
        if (cents === null || Number.isNaN(cents)) throw new Error("请填写打包总价（采购价，不能为负；明确 0 元置换可填 0）");
        await saveQuote({
          opportunityId: opportunity.id,
          providerName: providerName.trim(),
          pricingMode: "package",
          deliverableIds: selectedIds,
          packageAmountCents: cents,
          taxBasis,
          validUntil: validUntil || null,
          conditions: conditions.trim() || null,
          status,
        });
      }
      toast.success("已保存为新报价轮次（旧轮保留不覆盖）");
      onOpenChange(false);
      onSaved();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            新报价轮次 · {opportunity.name}
            {creator ? `（${creator.displayName}）` : ""}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label>报价方（商务/机构）</Label>
              <Input value={providerName} onChange={(e) => setProviderName(e.target.value)} placeholder="如：商务王" />
            </div>
            <div className="space-y-1.5">
              <Label>税口径</Label>
              <Select value={taxBasis} onValueChange={(v) => setTaxBasis(v as TaxBasis)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="inclusive">含税</SelectItem>
                  <SelectItem value="exclusive">不含税</SelectItem>
                  <SelectItem value="unknown">未知（仅可存草稿，不能用于正式确认）</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>计价方式（一轮只能选一种）</Label>
            <div className="flex gap-6">
              <div className="flex items-center gap-2">
                <input type="radio" id="m-item" checked={mode === "itemized"} onChange={() => setMode("itemized")} />
                <Label htmlFor="m-item">单项明细（逐项采购价）</Label>
              </div>
              <div className="flex items-center gap-2">
                <input type="radio" id="m-pkg" checked={mode === "package"} onChange={() => setMode("package")} />
                <Label htmlFor="m-pkg">打包报价（包价只计一次，不可拆单项）</Label>
              </div>
            </div>
          </div>

          <div className="rounded-md border p-3 space-y-2">
            <Label>交付范围（勾选本报价覆盖的交付项，范围不重叠）</Label>
            {opportunity.deliverables.map((d) => (
              <div key={d.id} className="flex items-center gap-3 text-sm">
                <input type="checkbox" checked={Boolean(selected[d.id])} onChange={() => toggle(d.id)} />
                <span className="w-24">{contentTypeLabel[d.contentType]}×{d.quantity}</span>
                <span className="text-muted-foreground">
                  {d.accountId ? `${platformLabel[creator?.accounts.find((a) => a.id === d.accountId)?.platform ?? "xiaohongshu"]} · ${accountName(d.accountId)}` : "未绑定账号"}
                </span>
                {mode === "itemized" && selected[d.id] && (
                  <span className="ml-auto flex items-center gap-2">
                    数量
                    <Input
                      className="w-16"
                      value={quantities[d.id] ?? String(d.quantity)}
                      onChange={(e) => setQuantities((p) => ({ ...p, [d.id]: e.target.value }))}
                    />
                    采购单价(元)
                    <Input
                      className="w-28"
                      placeholder="如 3000.00"
                      value={unitPrices[d.id] ?? ""}
                      onChange={(e) => setUnitPrices((p) => ({ ...p, [d.id]: e.target.value }))}
                    />
                  </span>
                )}
              </div>
            ))}
          </div>

          {mode === "package" && (
            <div className="flex items-center gap-3">
              <Label className="whitespace-nowrap">打包采购总价(元)</Label>
              <Input className="w-48" placeholder="如 4800.00（0 元置换填 0）" value={packageAmount} onChange={(e) => setPackageAmount(e.target.value)} />
            </div>
          )}

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label>有效期至（可选）</Label>
              <Input type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label>保存状态</Label>
              <Select value={status} onValueChange={(v) => setStatus(v as QuoteStatus)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="valid">有效（可被选用）</SelectItem>
                  <SelectItem value="draft">草稿（暂不选用）</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>附加条件（置换/素材/授权/排他等，可选）</Label>
            <Textarea value={conditions} onChange={(e) => setConditions(e.target.value)} placeholder="仅用于采购报价；对客条件在确认时另记" />
          </div>

          <p className="text-xs text-muted-foreground">
            本页填写的是采购成本价；对客价不在此填写，系统不会自动加价或套用采购价。
          </p>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
          <Button onClick={submit} disabled={saving}>{saving ? "保存中…" : "保存新轮次"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
