/*
 * 设置「数据与备份」分区（M6 所有，仅 M6 可改；其它 Agent 只读）。
 * 一键备份（成功才显示路径/时间，失败显示具体原因，不做假成功）、
 * 恢复二次确认（提示恢复前会先自动备份当前数据）、最近备份列表、
 * 数据目录位置与「仅限本机、不云同步」说明。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/api/client";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

interface BackupManifest {
  backupVersion: string;
  createdAt: string;
  recordCounts: Record<string, number>;
  checksum: string;
  path: string;
}

interface BackupStatus {
  dataDir: string;
  backupDir: string;
  dbPath: string;
  listenHost: string;
  schemaVersions: number[];
  restoreInProgress: boolean;
  lastBackup: BackupManifest | null;
}

function totalRows(m: BackupManifest | null | undefined): number {
  if (!m || typeof m.recordCounts !== "object" || m.recordCounts === null) return 0;
  return Object.values(m.recordCounts as Record<string, number>).reduce((a, b) => a + b, 0);
}

function fileNameOf(p: string): string {
  return p.split(/[\\/]/).pop() ?? p;
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", { hour12: false });
}

export function BackupSection() {
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [backups, setBackups] = useState<BackupManifest[]>([]);
  const [backupBusy, setBackupBusy] = useState(false);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [success, setSuccess] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<BackupManifest | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    try {
      const [s, list] = await Promise.all([
        api.get<BackupStatus>("/backup/status"),
        api.get<BackupManifest[]>("/backups"),
      ]);
      // 后端任何边界返回（非数组 / 缺字段）都不得让本分区或整页崩
      setStatus(s && typeof s === "object" ? s : null);
      setBackups(Array.isArray(list) ? list : []);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "读取备份状态失败");
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const doBackup = async () => {
    setBackupBusy(true);
    setSuccess(null);
    setError(null);
    try {
      const m = await api.post<BackupManifest>("/backup");
      setSuccess(`备份成功：${formatTime(m.createdAt)}，共 ${totalRows(m)} 行，已保存到 ${m.path}`);
      await refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "备份失败，请重试");
    } finally {
      setBackupBusy(false);
    }
  };

  const confirmRestore = async () => {
    if (!restoreTarget) return;
    setRestoreBusy(true);
    setError(null);
    try {
      const name = encodeURIComponent(fileNameOf(restoreTarget.path));
      const result = await api.post<{ restored: boolean }>(`/backups/${name}/restore`, { confirm: true });
      if (result.restored) {
        setSuccess(`恢复完成，已回到 ${formatTime(restoreTarget.createdAt)} 的备份状态。`);
      }
      setRestoreTarget(null);
      await refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "恢复失败，当前数据未被覆盖");
    } finally {
      setRestoreBusy(false);
    }
  };

  const onPickUpload = async (file: File) => {
    setRestoreBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const fd = new FormData();
      fd.append("backupFile", file);
      fd.append("confirm", "true");
      const res = await fetch("/api/restore-upload", { method: "POST", body: fd });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new ApiError(data?.error ?? "INTERNAL", data?.message ?? "恢复失败", res.status, data?.details);
      }
      if (data?.restored) {
        setSuccess(`已从外部备份恢复完成：${formatTime(data.backupManifest.createdAt)}。`);
      } else {
        setSuccess("备份包校验通过（未执行恢复）。");
      }
      await refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "备份包校验或恢复失败，当前数据未被覆盖");
    } finally {
      setRestoreBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  return (
    <div className="rounded-lg border border-[#e3e7ee] bg-white p-5">
      <div className="mb-1 text-[15px] font-semibold text-[#172033]">数据与备份</div>
      <p className="mb-4 text-[12px] text-[#8b94a8]">
        数据仅保存在本机，不上传云端；名单导出只是部分业务数据，不是完整备份。
      </p>

      {/* 目录位置（L-01/L-02） */}
      <div className="mb-4 grid gap-1 rounded-md bg-[#f7f8fa] p-3 text-[12px] text-[#4a5568]">
        <div className="flex gap-2">
          <span className="w-20 shrink-0 text-[#8b94a8]">数据目录</span>
          <span className="break-all font-mono">{status?.dataDir ?? "读取中…"}</span>
        </div>
        <div className="flex gap-2">
          <span className="w-20 shrink-0 text-[#8b94a8]">备份目录</span>
          <span className="break-all font-mono">{status?.backupDir ?? "读取中…"}</span>
        </div>
        <div className="flex gap-2">
          <span className="w-20 shrink-0 text-[#8b94a8]">数据库文件</span>
          <span className="break-all font-mono">{status?.dbPath ?? "读取中…"}</span>
        </div>
        <div className="flex gap-2">
          <span className="w-20 shrink-0 text-[#8b94a8]">网络监听</span>
          <span>仅本机回环 {status?.listenHost ?? "127.0.0.1"}，不开放局域网/公网</span>
        </div>
      </div>

      {/* 手动备份 */}
      <div className="mb-4 flex items-center gap-3">
        <Button onClick={doBackup} disabled={backupBusy || status?.restoreInProgress}>
          {backupBusy ? "备份中…" : "立即备份"}
        </Button>
        <span className="text-[12px] text-[#8b94a8]">
          {status?.lastBackup
            ? `最近成功备份：${formatTime(status.lastBackup.createdAt)}（${totalRows(status.lastBackup)} 行）`
            : "尚无成功备份"}
        </span>
      </div>

      {success && (
        <Alert className="mb-3 border-green-200 bg-green-50">
          <AlertTitle>操作成功</AlertTitle>
          <AlertDescription>{success}</AlertDescription>
        </Alert>
      )}
      {error && (
        <Alert variant="destructive" className="mb-3">
          <AlertTitle>操作失败</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {/* 最近备份列表 */}
      <div className="mb-4">
        <div className="mb-2 text-[13px] font-medium text-[#172033]">最近备份</div>
        {backups.length === 0 ? (
          <div className="rounded-md border border-dashed border-[#e3e7ee] p-3 text-[12px] text-[#8b94a8]">
            暂无备份，点击「立即备份」创建第一份。
          </div>
        ) : (
          <div className="overflow-hidden rounded-md border border-[#e3e7ee]">
            <table className="w-full text-[12px]">
              <thead>
                <tr className="bg-[#f7f8fa] text-left text-[#8b94a8]">
                  <th className="px-3 py-2 font-medium">备份时间</th>
                  <th className="px-3 py-2 font-medium">记录总数</th>
                  <th className="px-3 py-2 font-medium">校验和</th>
                  <th className="px-3 py-2 font-medium text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {backups.map((b) => (
                  <tr key={b.path} className="border-t border-[#e3e7ee]">
                    <td className="px-3 py-2">{formatTime(b.createdAt)}</td>
                    <td className="px-3 py-2">{totalRows(b)} 行</td>
                    <td className="px-3 py-2 font-mono text-[#8b94a8]">
                      {(b.checksum ?? "").slice(0, 8) || "—"}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={status?.restoreInProgress}
                        onClick={() => setRestoreTarget(b)}
                      >
                        恢复
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 从其它位置选择备份包（可另存到其它磁盘） */}
      <div className="flex items-center gap-3">
        <input
          ref={fileRef}
          type="file"
          accept=".zip"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void onPickUpload(f);
          }}
        />
        <Button variant="secondary" disabled={restoreBusy || status?.restoreInProgress} onClick={() => fileRef.current?.click()}>
          {restoreBusy ? "处理中…" : "从本机其它位置选择备份"}
        </Button>
        <span className="text-[12px] text-[#8b94a8]">可把备份另存到其它磁盘；本功能不上传任何文件。</span>
      </div>

      <p className="mt-4 text-[12px] leading-relaxed text-[#8b94a8]">
        说明：恢复会整体回到备份时点（不是合并两个工作空间）；恢复前系统会先自动备份当前数据。
        AI 模型密钥不包含在普通备份中，恢复后需要在「可选 AI 配置」重新填写。
      </p>

      {/* 恢复二次确认 */}
      <Dialog open={restoreTarget !== null} onOpenChange={(open) => !open && setRestoreTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>确认恢复备份？</DialogTitle>
            <DialogDescription>
              将整体覆盖当前全部数据，回到 {restoreTarget ? formatTime(restoreTarget.createdAt) : ""} 的状态
              （共 {restoreTarget ? totalRows(restoreTarget) : 0} 行）。
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-[12px] leading-relaxed text-amber-900">
            <ul className="list-disc space-y-1 pl-4">
              <li>恢复前系统会先自动备份当前数据，失败时原库保持不变。</li>
              <li>恢复是整体回到备份时点，备份之后的改动不会保留。</li>
              <li>AI 密钥不随备份恢复，恢复后需重新配置。</li>
            </ul>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRestoreTarget(null)} disabled={restoreBusy}>
              取消
            </Button>
            <Button variant="destructive" onClick={confirmRestore} disabled={restoreBusy}>
              {restoreBusy ? "恢复中…" : "确认恢复"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
