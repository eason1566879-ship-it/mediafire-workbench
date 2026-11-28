/*
 * M7 AI 草稿面板共享小组件（M7 所有）。
 * 统一呈现：草稿标记、发送前可见内容（用途/字段/已遮蔽）、降级与错误说明、复制按钮。
 * 所有面板都不提供“保存/确认/发送”动作——结果仅供人工复核与复制。
 */
import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { AiResult, AiSentPreview } from "@/lib/api/ai";

/** 复制按钮：复制成功短暂反馈“已复制”，不落库。 */
export function CopyButton({ text, label = "复制" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const onCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* 剪贴板被拒绝时不报错阻断，用户可手动选择复制 */
    }
  }, [text]);
  return (
    <Button variant="outline" size="sm" onClick={onCopy} disabled={!text}>
      {copied ? "已复制" : label}
    </Button>
  );
}

/** 草稿标记条：任何 AI 输出都必须带，明确“需人工复核、不自动保存/确认/发送”。 */
export function DraftMarker() {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Badge variant="secondary">AI 草稿</Badge>
      <span className="text-[12px] text-[#8b94a8]">
        需人工复核 · 不会自动保存 · 不会自动确认 · 不会发送消息
      </span>
    </div>
  );
}

/** 发送前可见：本次用途、将离开本机的字段、已遮蔽的联系方式。 */
export function SentPreviewBox({ preview }: { preview?: AiSentPreview }) {
  if (!preview) return null;
  return (
    <div className="rounded-md border border-[#e3e7ee] bg-[#f7f8fa] p-3 text-[12px] leading-relaxed text-[#4a5568]">
      <div className="mb-1 font-medium text-[#172033]">发送前可见（本次将离开本机的内容）</div>
      <div>{preview.purpose}</div>
      {preview.fieldsSent.length > 0 && (
        <div className="mt-1">
          发送字段：{preview.fieldsSent.join("、")}
        </div>
      )}
      {preview.redacted.length > 0 && (
        <div className="mt-1 text-amber-700">
          已遮蔽联系方式：{preview.redacted.join("、")}
        </div>
      )}
    </div>
  );
}

/** 降级：未配置 / 已关闭，零外部请求；说明如何开启。 */
export function DegradedNotice({ result }: { result: AiResult<unknown> }) {
  return (
    <Alert className="border-amber-200 bg-amber-50">
      <AlertTitle>AI 未配置或已关闭</AlertTitle>
      <AlertDescription>{result.message}</AlertDescription>
    </Alert>
  );
}

/** 调用失败：原位说明，不覆盖页面、不落库。 */
export function ErrorNotice({ result }: { result: AiResult<unknown> }) {
  return (
    <Alert variant="destructive">
      <AlertTitle>AI 调用失败（未生成/未保存任何内容）</AlertTitle>
      <AlertDescription>
        {result.errorCode ? `[${result.errorCode}] ` : ""}
        {result.message}
      </AlertDescription>
    </Alert>
  );
}

/** 按信封状态分发：degraded / error / 正常时渲染 children。 */
export function AiResultGate<T>({
  result,
  children,
}: {
  result: AiResult<T>;
  children: (draft: T) => React.ReactNode;
}) {
  if (result.status === "degraded") return <DegradedNotice result={result} />;
  if (result.status === "error") return <ErrorNotice result={result} />;
  if (!result.draft) return null;
  return (
    <div className="flex flex-col gap-3">
      <DraftMarker />
      <SentPreviewBox preview={result.sentPreview} />
      {children(result.draft)}
    </div>
  );
}
