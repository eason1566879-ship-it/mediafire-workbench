/*
 * 机会详情对话框（M4）：交付项草稿、手工沟通记录+复制话术、下一步；
 * 报价轮次与合作确认只读呈现（编辑属 M5）；关闭/重开留原因。无发送框、无发送接口。
 */
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  ClipboardCopy,
  Plus,
  Pencil,
  Trash2,
  Check,
  CalendarClock,
  Ban,
  RotateCcw,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  opportunitiesApi,
  deliverablesApi,
  actionsApi,
  creatorsApi,
  projectsApi,
  type ContentType,
  type CommunicationStatus,
  type Platform,
} from "@/lib/api/projects";
import { ScriptPanel } from "@/components/ai/script-panel";
import { CommunicationSummaryPanel } from "@/components/ai/communication-summary-panel";
import {
  communicationStatusLabels,
  contentTypeLabels,
  platformLabels,
  pricingModeLabels,
  quoteStatusLabels,
} from "@/lib/labels";
import { formatDate, formatMoney } from "@/lib/format";

const CHANNELS = ["微信", "电话", "邮件", "当面", "其他"];

export function OpportunityDetailDialog({
  opportunityId,
  archived,
  onClose,
  onChanged,
}: {
  opportunityId: string;
  archived: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const qc = useQueryClient();
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["opp", opportunityId] });
    onChanged();
  };

  const { data: opp, isLoading } = useQuery({
    queryKey: ["opp", opportunityId, "detail"],
    queryFn: () => opportunitiesApi.get(opportunityId),
  });
  const { data: interactions = [] } = useQuery({
    queryKey: ["opp", opportunityId, "interactions"],
    queryFn: () => opportunitiesApi.interactions(opportunityId),
  });
  const { data: actions = [] } = useQuery({
    queryKey: ["opp", opportunityId, "actions"],
    queryFn: () => actionsApi.list(opportunityId),
  });
  const { data: quotes = [] } = useQuery({
    queryKey: ["opp", opportunityId, "quotes"],
    queryFn: () => opportunitiesApi.quotes(opportunityId),
  });
  const { data: confirmations = [] } = useQuery({
    queryKey: ["opp", opportunityId, "confirmations"],
    queryFn: () => opportunitiesApi.confirmations(opportunityId),
  });
  const { data: contacts = [] } = useQuery({
    queryKey: ["opp", opportunityId, "contacts"],
    queryFn: () => opportunitiesApi.contacts(opportunityId),
  });
  const { data: creator } = useQuery({
    queryKey: ["creator", opp?.creatorId],
    queryFn: () => creatorsApi.get(opp!.creatorId),
    enabled: Boolean(opp?.creatorId),
  });
  const { data: project } = useQuery({
    queryKey: ["project", opp?.projectId],
    queryFn: () => projectsApi.get(opp!.projectId),
    enabled: Boolean(opp?.projectId),
  });

  const openAction = actions.find((a) => a.status === "todo") ?? null;

  const aiContext = {
    project: {
      name: project?.name ?? null,
      client: project?.client ?? null,
      platforms: project?.platforms ?? null,
      conditions: project?.brief ?? null,
    },
    creator: {
      displayName: creator?.displayName ?? null,
      platform: creator?.accounts?.[0]?.platform ?? null,
      contentType: opp?.deliverables?.[0]?.contentType ?? null,
      note: opp?.note ?? null,
    },
  };

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-[680px] max-h-[88vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {isLoading ? "加载中…" : (creator?.displayName ?? "机会详情")}
            {opp && (
              <Badge variant="secondary" className="text-[11px]">
                {communicationStatusLabels[opp.communicationStatus]}
              </Badge>
            )}
          </DialogTitle>
        </DialogHeader>

        {isLoading && <Skeleton className="h-64 w-full" />}
        {opp && creator && (
          <div className="space-y-6 py-1">
            {!archived && (
              <CloseReopenBar
                opportunityId={opp.id}
                closed={opp.communicationStatus === "closed"}
                onChanged={refresh}
              />
            )}

            <DeliverableSection
              opportunityId={opp.id}
              archived={archived}
              creator={creator}
              onChanged={refresh}
            />

            <InteractionSection
              opportunityId={opp.id}
              archived={archived}
              interactions={interactions}
              contacts={contacts}
              defaultContactId={opp.primaryContactId}
              onChanged={refresh}
            />

            <details className="group rounded-md border border-dashed border-[#d6dbe6] px-3 py-2.5">
              <summary className="cursor-pointer select-none text-[13px] font-medium text-[#5c6678]">
                AI 辅助（可选）· 默认关闭，结果仅草稿，不自动保存/发送
              </summary>
              <div className="mt-3 flex flex-col gap-3">
                <ScriptPanel context={aiContext} />
                <CommunicationSummaryPanel />
              </div>
            </details>

            <ActionSection
              opportunityId={opp.id}
              archived={archived}
              openAction={openAction}
              onChanged={refresh}
            />

            <QuoteSection quotes={quotes} />
            <ConfirmationSection confirmations={confirmations} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/* ---------- 关闭 / 重开 ---------- */

function CloseReopenBar({
  opportunityId,
  closed,
  onChanged,
}: {
  opportunityId: string;
  closed: boolean;
  onChanged: () => void;
}) {
  const [mode, setMode] = useState<"none" | "close" | "reopen">("none");
  const [reason, setReason] = useState("");
  const [reopenStatus, setReopenStatus] = useState<CommunicationStatus>("to_contact");

  const closeMutation = useMutation({
    mutationFn: () => opportunitiesApi.close(opportunityId, reason),
    onSuccess: () => {
      toast.success("已关闭并记录原因");
      setMode("none");
      setReason("");
      onChanged();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const reopenMutation = useMutation({
    mutationFn: () => opportunitiesApi.reopen(opportunityId, reopenStatus, "重新联系"),
    onSuccess: () => {
      toast.success("已重开，复用同一机会");
      setMode("none");
      onChanged();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="rounded-md border border-[#e3e7ee] p-3">
      {mode === "none" && !closed && (
        <Button variant="ghost" size="sm" onClick={() => setMode("close")}>
          <Ban className="h-3.5 w-3.5" /> 关闭机会
        </Button>
      )}
      {mode === "none" && closed && (
        <Button variant="ghost" size="sm" onClick={() => setMode("reopen")}>
          <RotateCcw className="h-3.5 w-3.5" /> 重开机会
        </Button>
      )}
      {mode === "close" && (
        <div className="space-y-2">
          <Textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="关闭原因（必填），如：档期冲突/预算不足"
            rows={2}
          />
          <div className="flex gap-2">
            <Button size="sm" disabled={!reason.trim() || closeMutation.isPending} onClick={() => closeMutation.mutate()}>
              确认关闭
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setMode("none")}>取消</Button>
          </div>
        </div>
      )}
      {mode === "reopen" && (
        <div className="space-y-2">
          <Select value={reopenStatus} onValueChange={(v) => setReopenStatus(v as CommunicationStatus)}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="to_contact">待联系</SelectItem>
              <SelectItem value="in_progress">沟通中</SelectItem>
              <SelectItem value="awaiting_reply">等待回复</SelectItem>
              <SelectItem value="paused">暂停</SelectItem>
            </SelectContent>
          </Select>
          <Button size="sm" onClick={() => reopenMutation.mutate()} disabled={reopenMutation.isPending}>
            <RotateCcw className="h-3.5 w-3.5" /> 确认重开
          </Button>
        </div>
      )}
    </div>
  );
}

/* ---------- 交付项 ---------- */

function DeliverableSection({
  opportunityId,
  archived,
  creator,
  onChanged,
}: {
  opportunityId: string;
  archived: boolean;
  creator: { accounts: { id: string; platform: Platform; nickname: string }[] };
  onChanged: () => void;
}) {
  const { data: opp, refetch } = useQuery({
    queryKey: ["opp", opportunityId, "detail"],
    queryFn: () => opportunitiesApi.get(opportunityId),
  });
  const [adding, setAdding] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState({ accountId: "", contentType: "image_text" as ContentType, quantity: 1, intendedSchedule: "", conditions: "" });

  const reset = () => {
    setForm({ accountId: "", contentType: "image_text", quantity: 1, intendedSchedule: "", conditions: "" });
  };

  const save = useMutation({
    mutationFn: () =>
      adding
        ? deliverablesApi.add(opportunityId, {
            accountId: form.accountId || null,
            contentType: form.contentType,
            quantity: Number(form.quantity),
            intendedSchedule: form.intendedSchedule || null,
            conditions: form.conditions || null,
          })
        : deliverablesApi.update(editId!, {
            accountId: form.accountId || null,
            contentType: form.contentType,
            quantity: Number(form.quantity),
            intendedSchedule: form.intendedSchedule || null,
            conditions: form.conditions || null,
          }),
    onSuccess: () => {
      toast.success(adding ? "已添加交付草稿" : "已更新草稿");
      setAdding(false);
      setEditId(null);
      reset();
      refetch();
      onChanged();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const remove = useMutation({
    mutationFn: (id: string) => deliverablesApi.remove(id),
    onSuccess: () => {
      toast.success("已取消交付项");
      refetch();
      onChanged();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const startEdit = (id: string, d: { accountId: string | null; contentType: ContentType; quantity: number; intendedSchedule: string | null; conditions: string | null }) => {
    setEditId(id);
    setAdding(false);
    setForm({
      accountId: d.accountId ?? "",
      contentType: d.contentType,
      quantity: d.quantity,
      intendedSchedule: d.intendedSchedule ?? "",
      conditions: d.conditions ?? "",
    });
  };

  return (
    <section>
      <h3 className="mb-2 text-[14px] font-semibold">交付项（账号 × 形式 × 数量）</h3>
      <div className="space-y-2">
        {opp?.deliverables.map((d) => (
          <div key={d.id} className="flex items-center justify-between rounded-md border border-[#e3e7ee] px-3 py-2 text-[13px]">
            <div>
              <span className="font-medium">{contentTypeLabels[d.contentType]}</span> ×{d.quantity}
              {d.intendedSchedule && <span className="text-[#8b94a8]"> · 计划 {formatDate(d.intendedSchedule)}</span>}
              {d.conditions && <div className="text-[12px] text-[#5c6678]">{d.conditions}</div>}
              {d.locked && <Badge variant="secondary" className="ml-2 text-[10px]">已锁定快照</Badge>}
            </div>
            {!d.locked && !archived && editId !== d.id && (
              <div className="flex gap-1">
                <Button variant="ghost" size="sm" aria-label="编辑草稿" onClick={() => startEdit(d.id, d)}>
                  <Pencil className="h-3.5 w-3.5" />
                </Button>
                <Button variant="ghost" size="sm" aria-label="删除草稿" onClick={() => remove.mutate(d.id)}>
                  <Trash2 className="h-3.5 w-3.5 text-red-500" />
                </Button>
              </div>
            )}
          </div>
        ))}

        {(adding || editId) && (
          <div className="space-y-2 rounded-md border border-[#315cff]/30 bg-[#f5f8ff] p-3">
            <div className="grid grid-cols-3 gap-2">
              <Select value={form.accountId || "__none"} onValueChange={(v) => setForm({ ...form, accountId: v === "__none" ? "" : v })}>
                <SelectTrigger><SelectValue placeholder="账号" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none">不指定账号</SelectItem>
                  {creator.accounts.map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {platformLabels[a.platform]}·{a.nickname}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={form.contentType} onValueChange={(v) => setForm({ ...form, contentType: v as ContentType })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(["image_text", "video", "live", "other"] as ContentType[]).map((c) => (
                    <SelectItem key={c} value={c}>{contentTypeLabels[c]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input
                type="number"
                min={1}
                value={form.quantity}
                onChange={(e) => setForm({ ...form, quantity: Number(e.target.value) })}
                placeholder="数量（正整数）"
              />
            </div>
            <Input
              type="date"
              value={form.intendedSchedule}
              onChange={(e) => setForm({ ...form, intendedSchedule: e.target.value })}
              placeholder="计划发布日（可选）"
            />
            <Input
              value={form.conditions}
              onChange={(e) => setForm({ ...form, conditions: e.target.value })}
              placeholder="补充条件（可选）"
            />
            <div className="flex gap-2">
              <Button size="sm" disabled={save.isPending || !(Number(form.quantity) >= 1)} onClick={() => save.mutate()}>
                <Check className="h-3.5 w-3.5" /> 保存
              </Button>
              <Button variant="ghost" size="sm" onClick={() => { setAdding(false); setEditId(null); reset(); }}>取消</Button>
            </div>
          </div>
        )}

        {!adding && !editId && !archived && (
          <Button variant="outline" size="sm" onClick={() => { setAdding(true); setEditId(null); reset(); }}>
            <Plus className="h-3.5 w-3.5" /> 添加交付草稿
          </Button>
        )}
      </div>
    </section>
  );
}

/* ---------- 沟通记录 ---------- */

function InteractionSection({
  opportunityId,
  archived,
  interactions,
  contacts,
  defaultContactId,
  onChanged,
}: {
  opportunityId: string;
  archived: boolean;
  interactions: { id: string; time: string; channel: string | null; summary: string; contactId: string | null }[];
  contacts: { id: string; name: string; role: string | null }[];
  defaultContactId: string | null;
  onChanged: () => void;
}) {
  const [summary, setSummary] = useState("");
  const [channel, setChannel] = useState("微信");
  const [contactId, setContactId] = useState<string>(defaultContactId ?? "");

  useEffect(() => setContactId(defaultContactId ?? ""), [defaultContactId]);

  const save = useMutation({
    mutationFn: () =>
      opportunitiesApi.recordInteraction(opportunityId, {
        summary,
        channel,
        contactId: contactId || null,
      }),
    onSuccess: () => {
      toast.success("已记录沟通");
      setSummary("");
      onChanged();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const starterScript =
    "您好，我是品牌合作方，看到您的内容风格与我们的项目很契合，想邀请您做一次内容合作，方便聊聊合作形式、报价和档期吗？";

  const copyScript = async () => {
    const text = lastSummary ?? starterScript;
    try {
      await navigator.clipboard.writeText(text);
      toast.success("话术已复制到剪贴板");
    } catch {
      toast.error("复制失败，请手动选择文本");
    }
  };

  const lastSummary = interactions[interactions.length - 1]?.summary;

  return (
    <section>
      <h3 className="mb-2 text-[14px] font-semibold">沟通记录（只记录，不发送）</h3>
      {!archived && (
        <div className="space-y-2 rounded-md border border-[#e3e7ee] p-3">
          <Textarea
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="本次沟通摘要（必填）：谈了什么、对方反馈、下一步判断"
            rows={2}
          />
          <div className="grid grid-cols-2 gap-2">
            <Select value={channel} onValueChange={setChannel}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {CHANNELS.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={contactId || "__none"} onValueChange={setContactId}>
              <SelectTrigger><SelectValue placeholder="联系人（默认本次对接人）" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__none">不指定联系人</SelectItem>
                {contacts.map((c) => (
                  <SelectItem key={c.id} value={c.id}>{c.name}{c.role ? `（${c.role}）` : ""}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" disabled={!summary.trim() || save.isPending} onClick={() => save.mutate()}>
              记录沟通
            </Button>
            <Button variant="ghost" size="sm" onClick={copyScript}>
              <ClipboardCopy className="h-3.5 w-3.5" /> 复制话术
            </Button>
          </div>
        </div>
      )}
      <ul className="mt-2 space-y-1.5">
        {interactions.map((it) => (
          <li key={it.id} className="rounded-md bg-[#f7f9fc] px-3 py-2 text-[12.5px]">
            <div className="text-[11.5px] text-[#8b94a8]">
              {formatDate(it.time)}{it.channel ? ` · ${it.channel}` : ""}
            </div>
            <div>{it.summary}</div>
          </li>
        ))}
        {interactions.length === 0 && (
          <li className="text-[12.5px] text-[#8b94a8]">暂无沟通记录。</li>
        )}
      </ul>
    </section>
  );
}

/* ---------- 下一步 ---------- */

function ActionSection({
  opportunityId,
  archived,
  openAction,
  onChanged,
}: {
  opportunityId: string;
  archived: boolean;
  openAction: { id: string; text: string; dueAt: string | null } | null;
  onChanged: () => void;
}) {
  const [mode, setMode] = useState<"view" | "set" | "complete" | "reschedule">("view");
  const [text, setText] = useState("");
  const [dueAt, setDueAt] = useState("");
  const [nextText, setNextText] = useState("");
  const [nextDue, setNextDue] = useState("");

  const setMutation = useMutation({
    mutationFn: () => actionsApi.set({ opportunityId, text, dueAt: dueAt || null }),
    onSuccess: () => {
      toast.success("已设置下一步");
      setMode("view");
      setText("");
      setDueAt("");
      onChanged();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const completeMutation = useMutation({
    mutationFn: () =>
      actionsApi.complete(openAction!.id, nextText.trim() ? { opportunityId, text: nextText, dueAt: nextDue || null } : undefined),
    onSuccess: () => {
      toast.success("已完成");
      setMode("view");
      setNextText("");
      setNextDue("");
      onChanged();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const rescheduleMutation = useMutation({
    mutationFn: () => actionsApi.reschedule(openAction!.id, { text: text || undefined, dueAt: dueAt || null }),
    onSuccess: () => {
      toast.success("已改期");
      setMode("view");
      onChanged();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const cancelMutation = useMutation({
    mutationFn: () => actionsApi.cancel(openAction!.id),
    onSuccess: () => {
      toast.success("已取消动作");
      setMode("view");
      onChanged();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <section>
      <h3 className="mb-2 text-[14px] font-semibold">下一步（最多一条未完成主动作）</h3>
      {openAction && mode === "view" && (
        <div className="rounded-md border border-[#e3e7ee] px-3 py-2.5">
          <div className="flex items-center gap-2 text-[13.5px]">
            <CalendarClock className="h-4 w-4 text-[#315cff]" />
            <span className="font-medium">{openAction.text}</span>
            <span className="text-[12px] text-[#8b94a8]">
              {openAction.dueAt ? `到期 ${formatDate(openAction.dueAt)}` : "待安排（无日期）"}
            </span>
          </div>
          {!archived && (
            <div className="mt-2 flex gap-2">
              <Button size="sm" variant="outline" onClick={() => { setMode("complete"); setNextText(""); setNextDue(""); }}>完成</Button>
              <Button size="sm" variant="ghost" onClick={() => { setMode("reschedule"); setText(openAction.text); setDueAt(openAction.dueAt ?? ""); }}>改期</Button>
              <Button size="sm" variant="ghost" onClick={() => cancelMutation.mutate()}>取消</Button>
            </div>
          )}
        </div>
      )}

      {openAction && mode === "complete" && (
        <div className="space-y-2 rounded-md border border-[#315cff]/30 bg-[#f5f8ff] p-3">
          <Input value={nextText} onChange={(e) => setNextText(e.target.value)} placeholder="顺手设下一个待办（可选）" />
          <Input type="date" value={nextDue} onChange={(e) => setNextDue(e.target.value)} />
          <div className="flex gap-2">
            <Button size="sm" onClick={() => completeMutation.mutate()} disabled={completeMutation.isPending}>确认完成</Button>
            <Button variant="ghost" size="sm" onClick={() => setMode("view")}>返回</Button>
          </div>
        </div>
      )}

      {openAction && mode === "reschedule" && (
        <div className="space-y-2 rounded-md border border-[#315cff]/30 bg-[#f5f8ff] p-3">
          <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="动作内容" />
          <Input type="date" value={dueAt} onChange={(e) => setDueAt(e.target.value)} />
          <div className="flex gap-2">
            <Button size="sm" onClick={() => rescheduleMutation.mutate()} disabled={rescheduleMutation.isPending}>保存改期</Button>
            <Button variant="ghost" size="sm" onClick={() => setMode("view")}>返回</Button>
          </div>
        </div>
      )}

      {!openAction && mode === "view" && !archived && (
        <Button variant="outline" size="sm" onClick={() => { setMode("set"); setText(""); setDueAt(""); }}>
          <Plus className="h-3.5 w-3.5" /> 设置下一步
        </Button>
      )}

      {mode === "set" && (
        <div className="space-y-2 rounded-md border border-[#315cff]/30 bg-[#f5f8ff] p-3">
          <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="动作内容（必填）" />
          <Input type="date" value={dueAt} onChange={(e) => setDueAt(e.target.value)} placeholder="到期日（可空=待安排）" />
          <div className="flex gap-2">
            <Button size="sm" disabled={!text.trim() || setMutation.isPending} onClick={() => setMutation.mutate()}>保存</Button>
            <Button variant="ghost" size="sm" onClick={() => setMode("view")}>取消</Button>
          </div>
        </div>
      )}
    </section>
  );
}

/* ---------- 报价 / 确认（只读） ---------- */

function QuoteSection({ quotes }: { quotes: import("@/lib/api/projects").QuoteRevisionDTO[] }) {
  return (
    <section>
      <h3 className="mb-2 text-[14px] font-semibold">报价轮次（只读，编辑在报价模块）</h3>
      {quotes.length === 0 && <p className="text-[12.5px] text-[#8b94a8]">暂无报价。</p>}
      <ul className="space-y-1.5">
        {quotes.map((q) => (
          <li key={q.id} className="rounded-md bg-[#f7f9fc] px-3 py-2 text-[12.5px]">
            第{q.revisionNo}轮 · {q.providerName} · {pricingModeLabels[q.pricingMode]} ·{" "}
            {quoteStatusLabels[q.status]} ·{" "}
            {q.pricingMode === "package" && q.packageAmountCents != null
              ? formatMoney(q.packageAmountCents / 100)
              : q.lines.reduce((s, l) => s + l.lineAmountCents, 0) > 0
                ? formatMoney(q.lines.reduce((s, l) => s + l.lineAmountCents, 0) / 100)
                : "未知"}
          </li>
        ))}
      </ul>
    </section>
  );
}

function ConfirmationSection({ confirmations }: { confirmations: import("@/lib/api/projects").ConfirmationDTO[] }) {
  return (
    <section>
      <h3 className="mb-2 text-[14px] font-semibold">合作确认（只读，编辑在确认模块）</h3>
      {confirmations.length === 0 && <p className="text-[12.5px] text-[#8b94a8]">暂无确认。</p>}
      <ul className="space-y-1.5">
        {confirmations.map((c) => (
          <li key={c.id} className="rounded-md bg-[#f7f9fc] px-3 py-2 text-[12.5px]">
            <Badge variant={c.status === "confirmed" ? "secondary" : "outline"} className="mr-2 text-[10px]">
              {c.status === "confirmed" ? "已确认" : "已撤销"}
            </Badge>
            {c.clientBasis ?? ""} / {c.creatorBasis ?? ""}
            {c.clientPriceCents != null && ` · 对客 ${formatMoney(c.clientPriceCents / 100)}`}
            {c.status === "revoked" && c.revokeReason && ` · 撤销：${c.revokeReason}`}
          </li>
        ))}
      </ul>
    </section>
  );
}
