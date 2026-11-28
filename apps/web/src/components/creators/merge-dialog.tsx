/*
 * 人工合并对话框（I-06，M3 W1 所有）。
 * 预览并列双方资料/账号/联系人/项目引用/冲突；逐项选择保留值后提交。
 * 正式环境备份能力（M6）未注入 → 提交被服务层明确阻断，不改正式数据，界面显示阻断原因。
 */
import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  creatorsApi,
  mergeApi,
  type CreatorDTO,
  type MergePreviewDTO,
} from "@/lib/api/creators";
import { useQuery } from "@tanstack/react-query";
import { ApiError } from "@/lib/api/client";

interface MergeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onMerged?: () => void;
}

const FIELD_LABELS: Record<string, string> = {
  displayName: "显示名",
  type: "类型",
  aliases: "别名",
  tags: "标签",
  note: "备注",
  source: "来源",
};

export function MergeDialog({ open, onOpenChange, onMerged }: MergeDialogProps) {
  const { data: creators } = useQuery({
    queryKey: ["creators-for-merge"],
    queryFn: () => creatorsApi.list(),
    enabled: open,
  });
  const [targetId, setTargetId] = useState("");
  const [sourceId, setSourceId] = useState("");
  const [preview, setPreview] = useState<MergePreviewDTO | null>(null);
  const [choices, setChoices] = useState<Record<string, "target" | "source">>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);

  const reset = () => {
    setTargetId("");
    setSourceId("");
    setPreview(null);
    setChoices({});
    setError(null);
    setBlocked(null);
  };

  const loadPreview = async () => {
    setBusy(true);
    setError(null);
    setBlocked(null);
    try {
      const p = await mergeApi.preview(targetId, sourceId);
      setPreview(p);
      const c: Record<string, "target" | "source"> = {};
      p.conflicts.forEach((f) => {
        c[f.field] = f.chosen ?? "target";
      });
      setChoices(c);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "预览失败");
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    setBlocked(null);
    try {
      await mergeApi.commit(targetId, {
        sourceCreatorId: sourceId,
        conflictChoices: Object.entries(choices).map(([field, chosen]) => ({ field, chosen })),
        idempotencyKey: `mg-${targetId}-${sourceId}`,
      });
      onMerged?.();
      onOpenChange(false);
      reset();
    } catch (e) {
      if (e instanceof ApiError && (e.code === "STATE_CONFLICT" || e.status === 409)) {
        setBlocked(e.message);
      } else {
        setError(e instanceof ApiError ? e.message : "合并失败");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        onOpenChange(v);
        if (!v) reset();
      }}
    >
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>人工合并达人</DialogTitle>
          <DialogDescription>
            指定主记录（保留方）与待合并记录；冲突字段逐项选择。合并前自动备份，备份未就绪时阻断。
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap gap-4 items-end">
          <label className="flex flex-col gap-1 text-sm">
            主记录（保留）
            <select
              className="h-9 min-w-56 rounded-md border border-input px-2 text-sm"
              value={targetId}
              onChange={(e) => { setTargetId(e.target.value); setPreview(null); }}
            >
              <option value="">选择主记录</option>
              {creators?.filter((c) => !c.archived).map((c: CreatorDTO) => (
                <option key={c.id} value={c.id}>{c.displayName}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            待合并（并入主记录）
            <select
              className="h-9 min-w-56 rounded-md border border-input px-2 text-sm"
              value={sourceId}
              onChange={(e) => { setSourceId(e.target.value); setPreview(null); }}
            >
              <option value="">选择待合并记录</option>
              {creators?.filter((c) => !c.archived && c.id !== targetId).map((c: CreatorDTO) => (
                <option key={c.id} value={c.id}>{c.displayName}</option>
              ))}
            </select>
          </label>
          <Button variant="outline" onClick={loadPreview} disabled={busy || !targetId || !sourceId}>
            生成合并预览
          </Button>
        </div>

        {blocked && (
          <div className="rounded-md bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800">
            合并已阻断：{blocked}
          </div>
        )}
        {error && <div className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}

        {preview && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 text-sm">
              <div className="rounded-md border p-3">
                <Badge className="bg-blue-100 text-blue-800 mb-2">主记录 {preview.target.displayName}</Badge>
                <p className="text-xs text-muted-foreground">账号 {preview.accounts.target} 个</p>
              </div>
              <div className="rounded-md border p-3">
                <Badge className="bg-gray-100 text-gray-700 mb-2">待合并 {preview.source.displayName}</Badge>
                <p className="text-xs text-muted-foreground">账号 {preview.accounts.source} 个 · 联系人/机构 {preview.contacts}</p>
              </div>
            </div>

            {(preview.projectRefs ?? []).length > 0 && (
              <div className="rounded-md border p-3 text-sm">
                <p className="font-medium mb-1">项目引用（历史机会随迁，快照不改写）</p>
                <ul className="list-disc pl-5 text-xs text-muted-foreground">
                  {(preview.projectRefs ?? []).map((r) => (
                    <li key={r.opportunityId}>
                      {r.side === "target" ? "主记录" : "待合并"} · 项目 {r.projectId}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {(preview.conflicts ?? []).length > 0 && (
              <div className="rounded-md border">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b bg-muted/50 text-left">
                      <th className="px-3 py-2">冲突字段</th>
                      <th className="px-3 py-2">主记录</th>
                      <th className="px-3 py-2">待合并</th>
                      <th className="px-3 py-2">保留</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(preview.conflicts ?? []).map((f) => (
                      <tr key={f.field} className="border-t">
                        <td className="px-3 py-2">{FIELD_LABELS[f.field] ?? f.field}</td>
                        <td className="px-3 py-2 text-xs">{String(f.targetValue ?? "空")}</td>
                        <td className="px-3 py-2 text-xs">{String(f.sourceValue ?? "空")}</td>
                        <td className="px-3 py-2">
                          <select
                            className="h-8 rounded-md border border-input px-2 text-sm"
                            value={choices[f.field] ?? "target"}
                            onChange={(e) =>
                              setChoices({ ...choices, [f.field]: e.target.value as "target" | "source" })
                            }
                          >
                            <option value="target">主记录</option>
                            <option value="source">待合并</option>
                          </select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
              <Button onClick={submit} disabled={busy}>执行合并</Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
