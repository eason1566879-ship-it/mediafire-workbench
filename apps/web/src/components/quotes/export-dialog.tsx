/*
 * 导出对话框（B-03 / Q-03 / L-02 / T-14 / T-20）。
 * - 客户提报名单：字段白名单，默认排除手机/微信/采购价/议价/私人评价/内部备注；
 * - 最终合作名单：客户版 / 内部交接版（内部版由用户显式勾选才含采购价与联系方式）；
 * - 导出前先预览列与行数；Excel(.xlsx) 优先，CSV 为简表；
 * - 导出文件不等于已发送。
 */
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  previewExport,
  downloadExport,
  batchStatusLabel,
  type SubmissionBatchDTO,
  type ExportPreviewResult,
} from "@/lib/api/quotes";

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  projectId: string;
  projectName: string;
  batches: SubmissionBatchDTO[];
}

export function ExportDialog({ open, onOpenChange, projectId, projectName, batches }: Props) {
  const [kind, setKind] = useState<"client" | "final">("client");
  const [batchId, setBatchId] = useState("");
  const [internal, setInternal] = useState(false);
  const [format, setFormat] = useState<"xlsx" | "csv">("xlsx");
  const [preview, setPreview] = useState<ExportPreviewResult | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setKind("client");
      setInternal(false);
      setFormat("xlsx");
      setPreview(null);
      const firstLocked = batches.find((b) => b.status === "locked" || b.status === "submitted");
      setBatchId(firstLocked?.id ?? "");
    }
  }, [open, batches]);

  const payload = () => {
    if (kind === "client") return { kind, batchId, format };
    return { kind, projectId, internal, format };
  };

  async function doPreview() {
    try {
      setBusy(true);
      const result = await previewExport(payload());
      setPreview(result);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "预览失败");
    } finally {
      setBusy(false);
    }
  }

  async function doDownload() {
    try {
      setBusy(true);
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      const base =
        kind === "client"
          ? `${batches.find((b) => b.id === batchId)?.name ?? "客户提报名单"}-客户提报名单-${stamp}`
          : `${projectName}-${internal ? "内部交接名单" : "最终合作名单"}-${stamp}`;
      await downloadExport(kind, payload(), `${base}.${format}`);
      toast.success("导出文件已下载（导出不等于已发送）");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "导出失败");
    } finally {
      setBusy(false);
    }
  }

  // 任一输入变化后清空旧预览，避免沿用客户版/旧批次的列与行数
  useEffect(() => {
    setPreview(null);
  }, [kind, batchId, internal, format]);

  const lockedBatches = batches.filter((b) => b.status === "locked" || b.status === "submitted" || b.status === "feedback");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>导出名单</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label>名单类型</Label>
              <Select value={kind} onValueChange={(v) => setKind(v as "client" | "final")}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="client">客户提报名单（白名单字段）</SelectItem>
                  <SelectItem value="final">最终合作名单（仅有效确认）</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>文件格式</Label>
              <Select value={format} onValueChange={(v) => setFormat(v as "xlsx" | "csv")}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="xlsx">Excel（.xlsx，推荐）</SelectItem>
                  <SelectItem value="csv">CSV 简表</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {kind === "client" && (
            <div className="space-y-1.5">
              <Label>选择已锁定/已提报批次（草稿未锁快照不能导出）</Label>
              <Select value={batchId} onValueChange={setBatchId}>
                <SelectTrigger><SelectValue placeholder="选择批次" /></SelectTrigger>
                <SelectContent>
                  {lockedBatches.map((b) => (
                    <SelectItem key={b.id} value={b.id}>
                      {b.name}（{batchStatusLabel[b.status]}，{b.items.length} 条）
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          {kind === "final" && (
            <div className="flex items-center gap-2">
              <Checkbox id="internal" checked={internal} onCheckedChange={(v) => setInternal(Boolean(v))} />
              <Label htmlFor="internal" className="text-sm">
                内部交接版（显式包含采购价与联系方式，仅供内部，勿外发客户）
              </Label>
            </div>
          )}

          <div className="flex gap-2">
            <Button variant="outline" onClick={doPreview} disabled={busy || (kind === "client" && !batchId)}>
              预览列与行数
            </Button>
            <Button onClick={doDownload} disabled={busy || (kind === "client" && !batchId) || !preview}>
              {busy ? "处理中…" : "导出下载"}
            </Button>
          </div>

          {preview && (
            <div className="rounded-md border p-3 space-y-2">
              <div className="text-sm font-medium">
                共 {preview.rowCount} 行；列：{preview.columns.join("、")}
              </div>
              <ul className="text-xs text-muted-foreground list-disc pl-5 space-y-0.5">
                {preview.notes.map((n, i) => <li key={i}>{n}</li>)}
              </ul>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>关闭</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
