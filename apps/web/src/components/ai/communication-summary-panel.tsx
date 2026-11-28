/*
 * M7 · 粘贴沟通结构化面板（M7 所有，供机会沟通区嵌入；页面归属方只读引用本组件）。
 * 粘贴外部沟通文本 → 摘要/报价/档期/限制/下一步候选草稿；只展示，不自动写入沟通记录。
 * 用户确认后需自行通过人工“记录沟通”表单保存。
 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { aiApi, type AiResult, type SummaryDraft } from "@/lib/api/ai";
import { AiResultGate, CopyButton } from "./ai-shared";

export function CommunicationSummaryPanel() {
  const [rawText, setRawText] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<AiResult<SummaryDraft> | null>(null);

  const run = async () => {
    setBusy(true);
    try {
      setResult(await aiApi.summarize(rawText));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-[#e3e7ee] bg-white p-4">
      <div className="text-[13px] font-semibold text-[#172033]">AI · 粘贴沟通整理（草稿，不自动记录）</div>
      <Textarea
        value={rawText}
        onChange={(e) => setRawText(e.target.value)}
        placeholder="粘贴外部沟通文本；联系方式将在发送前遮蔽，结果仅为草稿"
        rows={5}
      />
      <div>
        <Button onClick={run} disabled={busy || !rawText.trim()}>
          {busy ? "整理中…" : "整理为草稿"}
        </Button>
      </div>
      {result && (
        <AiResultGate result={result}>
          {(draft) => (
            <div className="flex flex-col gap-2 text-[13px] text-[#172033]">
              <FieldRow label="沟通摘要" value={draft.summary} />
              <FieldRow label="报价" value={draft.quoteText} />
              <FieldRow label="档期" value={draft.schedule} />
              <FieldRow label="限制/条件" value={draft.constraints} />
              <FieldRow label="下一步候选" value={draft.nextActionCandidate} />
              {draft.evidenceSnippets.length > 0 && (
                <div className="flex flex-col gap-1">
                  <div className="font-medium">原文片段</div>
                  {draft.evidenceSnippets.map((s, i) => (
                    <div key={i} className="rounded-md bg-[#f7f8fa] p-2 text-[12px] text-[#4a5568]">
                      {s}
                    </div>
                  ))}
                </div>
              )}
              <div className="flex items-center gap-2">
                <CopyButton text={JSON.stringify(draft, null, 2)} label="复制草稿" />
                <span className="text-[12px] text-[#8b94a8]">
                  请人工核对后，自行用「记录沟通」表单保存；AI 不自动写入记录。
                </span>
              </div>
            </div>
          )}
        </AiResultGate>
      )}
    </div>
  );
}

function FieldRow({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="flex gap-2">
      <span className="w-24 shrink-0 text-[#8b94a8]">{label}</span>
      <span>{value ?? "未知（原文未提供）"}</span>
    </div>
  );
}
