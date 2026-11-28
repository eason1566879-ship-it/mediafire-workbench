/*
 * M7 · 建联话术面板（M7 所有，供机会/项目页嵌入；页面归属方只读引用本组件）。
 * 基于项目/达人非敏感背景生成话术草稿；仅“复制话术”，由用户在外部渠道自行发送，本组件不发送任何消息。
 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { aiApi, type AiResult, type ScriptDraft, type ScriptMode } from "@/lib/api/ai";
import { AiResultGate, CopyButton } from "./ai-shared";

export interface ScriptPanelContext {
  project?: {
    name?: string | null;
    client?: string | null;
    platforms?: string[] | null;
    conditions?: string | null;
  };
  creator?: {
    displayName?: string | null;
    platform?: string | null;
    contentType?: string | null;
    note?: string | null;
  };
}

const MODES: { v: ScriptMode; l: string }[] = [
  { v: "first_contact", l: "初次联系" },
  { v: "inquiry", l: "询价" },
  { v: "followup", l: "跟进" },
];

export function ScriptPanel({ context }: { context?: ScriptPanelContext }) {
  const [mode, setMode] = useState<ScriptMode>("first_contact");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<AiResult<ScriptDraft> | null>(null);

  const run = async () => {
    setBusy(true);
    try {
      setResult(await aiApi.script({ mode, project: context?.project, creator: context?.creator }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-[#e3e7ee] bg-white p-4">
      <div className="text-[13px] font-semibold text-[#172033]">AI · 建联话术草稿（仅复制，不发送）</div>
      <div className="flex items-center gap-2">
        <span className="text-[12px] text-[#8b94a8]">场景</span>
        {MODES.map((m) => (
          <label key={m.v} className="flex items-center gap-1 text-[12px]">
            <input
              type="radio"
              name="ai-script-mode"
              checked={mode === m.v}
              onChange={() => setMode(m.v)}
            />
            {m.l}
          </label>
        ))}
      </div>
      <div>
        <Button onClick={run} disabled={busy}>
          {busy ? "生成中…" : "生成话术草稿"}
        </Button>
      </div>
      {result && (
        <AiResultGate result={result}>
          {(draft) => (
            <div className="flex flex-col gap-2">
              <div className="whitespace-pre-wrap rounded-md border border-[#e3e7ee] bg-[#f7f8fa] p-3 text-[13px] leading-relaxed text-[#172033]">
                {draft.text}
              </div>
              <div className="flex items-center gap-2">
                <CopyButton text={draft.text} label="复制话术" />
                <span className="text-[12px] text-[#8b94a8]">
                  复制后请在微信等外部渠道自行发送；系统不提供发送功能。
                </span>
              </div>
            </div>
          )}
        </AiResultGate>
      )}
    </div>
  );
}
