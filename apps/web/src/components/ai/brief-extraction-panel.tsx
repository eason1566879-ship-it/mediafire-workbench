/*
 * M7 · Brief 条件提取面板（M7 所有，供项目资料页嵌入；页面归属方只读引用本组件）。
 * 粘贴项目 Brief → AI 条件草稿；只展示/复制，不自动保存到项目条件。
 * 降级（未配置/关闭）时显示禁用说明，零外部请求。
 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { aiApi, type AiResult, type BriefDraft } from "@/lib/api/ai";
import { AiResultGate, CopyButton } from "./ai-shared";

export function BriefExtractionPanel({ initialBrief = "" }: { initialBrief?: string }) {
  const [briefText, setBriefText] = useState(initialBrief);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<AiResult<BriefDraft> | null>(null);

  const run = async () => {
    setBusy(true);
    try {
      setResult(await aiApi.extractBrief(briefText));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-[#e3e7ee] bg-white p-4">
      <div className="text-[13px] font-semibold text-[#172033]">AI · Brief 条件提取（草稿）</div>
      <Textarea
        value={briefText}
        onChange={(e) => setBriefText(e.target.value)}
        placeholder="粘贴项目 Brief 原文，提取结果仅为条件草稿，不会自动保存"
        rows={5}
      />
      <div>
        <Button onClick={run} disabled={busy || !briefText.trim()}>
          {busy ? "提取中…" : "提取条件草稿"}
        </Button>
      </div>
      {result && (
        <AiResultGate result={result}>
          {(draft) => (
            <div className="flex flex-col gap-2 text-[13px] text-[#172033]">
              <FieldRow label="平台" value={draft.platform} />
              <FieldRow label="领域/方向" value={draft.domain} />
              <FieldRow
                label="粉丝区间"
                value={
                  draft.followersMin != null || draft.followersMax != null
                    ? `${draft.followersMin ?? "?"} ~ ${draft.followersMax ?? "?"}`
                    : null
                }
              />
              <FieldRow label="预算（原文表述）" value={draft.budgetText} />
              <FieldRow label="目标人数" value={draft.targetCount != null ? String(draft.targetCount) : null} />
              <FieldRow label="截止日" value={draft.deadline} />
              {draft.conditions.length > 0 && (
                <div className="flex flex-col gap-1">
                  <div className="font-medium">条件建议（附原文依据，需人工复核）</div>
                  {draft.conditions.map((c, i) => (
                    <div key={i} className="rounded-md bg-[#f7f8fa] p-2 text-[12px]">
                      <div>
                        {c.field}：{c.suggestion ?? "未知"}
                      </div>
                      {c.evidence && <div className="mt-1 text-[#8b94a8]">依据：{c.evidence}</div>}
                    </div>
                  ))}
                </div>
              )}
              <div className="flex items-center gap-2">
                <CopyButton text={JSON.stringify(draft, null, 2)} label="复制草稿" />
                <span className="text-[12px] text-[#8b94a8]">请人工核对后自行填写项目条件，AI 不自动保存。</span>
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
