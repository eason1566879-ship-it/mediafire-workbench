import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Avatar } from "@/components/shared/avatar";
import { StatusBadge } from "@/components/shared/status-badge";
import { PlatformTag } from "@/components/shared/platform-tag";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatFollowers, formatDate, formatMoney } from "@/lib/format";
import {
  creatorsApi,
  contactsApi,
  organizationsApi,
  relationshipsApi,
  type CreatorDetailDTO,
} from "@/lib/api/creators";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2.5">
      <h3 className="text-[12px] font-semibold uppercase tracking-wide text-[#8b94a8]">{title}</h3>
      {children}
    </section>
  );
}

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 text-[13px]">
      <span className="shrink-0 text-[#8b94a8]">{label}</span>
      <span className="text-right font-medium text-[#172033]">{value}</span>
    </div>
  );
}

interface Props {
  creatorId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged?: () => void;
}

export function CreatorDetailSheet({ creatorId, open, onOpenChange, onChanged }: Props) {
  const qc = useQueryClient();
  const { data: detail, isLoading } = useQuery({
    queryKey: ["creator-detail", creatorId],
    queryFn: () => creatorsApi.detail(creatorId!),
    enabled: open && !!creatorId,
  });
  const { data: orgs } = useQuery({
    queryKey: ["organizations"],
    queryFn: () => organizationsApi.list(),
    enabled: open,
  });

  const [contactForm, setContactForm] = useState({ name: "", role: "商务", wechat: "", phone: "", email: "" });
  const [orgId, setOrgId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["creator-detail", creatorId] });
    qc.invalidateQueries({ queryKey: ["creators"] });
    onChanged?.();
  };

  const promote = async () => {
    if (!creatorId) return;
    setBusy(true);
    setError(null);
    try {
      await creatorsApi.promote(creatorId);
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "提升失败");
    } finally {
      setBusy(false);
    }
  };

  const linkContact = async () => {
    if (!creatorId || !contactForm.name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const c = await contactsApi.create({
        name: contactForm.name.trim(),
        role: contactForm.role || null,
        wechat: contactForm.wechat || null,
        phone: contactForm.phone || null,
        email: contactForm.email || null,
      });
      await relationshipsApi.link({ creatorId, contactId: c.id, role: contactForm.role, channel: contactForm.wechat || contactForm.phone || null });
      setContactForm({ name: "", role: "商务", wechat: "", phone: "", email: "" });
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "关联失败");
    } finally {
      setBusy(false);
    }
  };

  const linkOrg = async () => {
    if (!creatorId || !orgId) return;
    setBusy(true);
    setError(null);
    try {
      await relationshipsApi.link({ creatorId, organizationId: orgId, role: "归属" });
      setOrgId("");
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "关联失败");
    } finally {
      setBusy(false);
    }
  };

  const deactivate = async (relationshipId: string) => {
    setBusy(true);
    try {
      await relationshipsApi.deactivate(relationshipId);
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-[520px] gap-0 sm:max-w-[520px]">
        {isLoading && <div className="p-6 text-sm text-[#8b94a8]">加载中…</div>}
        {detail && <DetailBody detail={detail} orgs={orgs ?? []}
          contactForm={contactForm} setContactForm={setContactForm}
          orgId={orgId} setOrgId={setOrgId}
          onLinkContact={linkContact} onLinkOrg={linkOrg} onDeactivate={deactivate}
          onPromote={promote} busy={busy} error={error} />}
      </SheetContent>
    </Sheet>
  );
}

function DetailBody({
  detail, orgs, contactForm, setContactForm, orgId, setOrgId,
  onLinkContact, onLinkOrg, onDeactivate, onPromote, busy, error,
}: {
  detail: CreatorDetailDTO;
  orgs: { id: string; name: string }[];
  contactForm: { name: string; role: string; wechat: string; phone: string; email: string };
  setContactForm: (v: typeof contactForm) => void;
  orgId: string;
  setOrgId: (v: string) => void;
  onLinkContact: () => void;
  onLinkOrg: () => void;
  onDeactivate: (id: string) => void;
  onPromote: () => void;
  busy: boolean;
  error: string | null;
}) {
  // 防御：接口返回可能缺失/非数组的字段一律兜底为空数组，避免白屏
  const contacts = Array.isArray(detail.contacts) ? detail.contacts : [];
  const accounts = Array.isArray(detail.accounts) ? detail.accounts : [];
  const aliases = Array.isArray(detail.aliases) ? detail.aliases : [];
  const referenceQuotes = Array.isArray(detail.referenceQuotes) ? detail.referenceQuotes : [];
  const history = Array.isArray(detail.history) ? detail.history : [];
  const active = contacts.filter((c) => c.active);
  const inactive = contacts.filter((c) => !c.active);
  return (
    <>
      <SheetHeader className="border-b border-[#e3e7ee] pb-4">
        <div className="flex items-center gap-3">
          <Avatar name={detail.displayName} size={44} />
          <div className="min-w-0 flex-1">
            <SheetTitle className="flex items-center gap-2 text-[17px]">
              {detail.displayName}
              {detail.assetStatus === "temporary" ? (
                <StatusBadge tone="warning" label="临时" dot={false} />
              ) : (
                <StatusBadge tone="neutral" label="达人库" dot={false} />
              )}
            </SheetTitle>
            <div className="mt-1 flex flex-wrap gap-1">
              {detail.tags?.map((t) => (
                <span key={t} className="rounded bg-[#f1f3f7] px-1.5 py-0.5 text-[11.5px] text-[#44506a]">{t}</span>
              ))}
            </div>
          </div>
          {detail.assetStatus === "temporary" && (
            <Button size="sm" variant="outline" onClick={onPromote} disabled={busy}>收进达人库</Button>
          )}
        </div>
      </SheetHeader>

      <div className="flex-1 space-y-6 overflow-y-auto px-5 py-5">
        {error && <p className="rounded bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

        <Section title="资料">
          <div className="space-y-1.5 rounded-lg border border-[#e3e7ee] bg-white px-3 py-2.5">
            <Field label="类型" value={detail.type === "team" ? "团队" : detail.type === "studio" ? "工作室" : "个人"} />
            {aliases.length > 0 && <Field label="别名" value={aliases.join("、")} />}
            <Field label="来源" value={detail.source ?? "未知"} />
            {detail.note && <Field label="备注" value={detail.note} />}
          </div>
        </Section>

        <Section title={`平台账号 · ${accounts.length}`}>
          <div className="space-y-2">
            {accounts.map((acc) => (
              <div key={acc.id} className="rounded-lg border border-[#e3e7ee] bg-white p-3">
                <div className="flex items-center justify-between">
                  <PlatformTag platform={acc.platform} />
                  <span className="text-[13px] font-semibold">
                    {formatFollowers(acc.followers)}
                    <span className="ml-1 text-[11.5px] font-normal text-[#8b94a8]">{formatDate(acc.followersObservedAt)}</span>
                  </span>
                </div>
                <div className="mt-2 text-[13px] font-medium">{acc.nickname}</div>
                {acc.profileUrl && (
                  <a href={acc.profileUrl} target="_blank" rel="noreferrer" className="mt-1 block truncate text-[12px] text-[#315cff] hover:underline">
                    {acc.profileUrl}
                  </a>
                )}
                {acc.platformUserId && <div className="mt-1 text-[11.5px] text-[#8b94a8]">平台 ID：{acc.platformUserId}</div>}
              </div>
            ))}
          </div>
        </Section>

        <Section title="联系人 / 机构">
          <div className="space-y-2">
            {active.map((ref) => (
              <div key={ref.relationshipId} className="rounded-lg border border-[#e3e7ee] bg-white p-3">
                <div className="flex items-center justify-between">
                  <span className="text-[13px] font-medium">
                    {ref.contact?.name ?? ref.organization?.name ?? "—"}
                  </span>
                  <div className="flex items-center gap-2">
                    {ref.role && <StatusBadge tone="neutral" label={ref.role} dot={false} />}
                    <Button size="xs" variant="ghost" onClick={() => onDeactivate(ref.relationshipId)}>失效</Button>
                  </div>
                </div>
                {ref.organization && <div className="mt-1 text-[12px] text-[#8b94a8]">{ref.organization.name}</div>}
                <div className="mt-1.5 space-y-0.5 text-[12px] text-[#5c6678]">
                  {ref.contact?.wechat && <div>微信：{ref.contact.wechat}</div>}
                  {ref.contact?.phone && <div>手机：{ref.contact.phone}</div>}
                  {ref.contact?.email && <div>邮箱：{ref.contact.email}</div>}
                </div>
              </div>
            ))}
            {inactive.map((ref) => (
              <div key={ref.relationshipId} className="rounded-lg border border-dashed border-[#e3e7ee] bg-white/60 p-3 opacity-70">
                <span className="text-[12px] text-[#8b94a8]">
                  已失效：{ref.contact?.name ?? ref.organization?.name ?? "—"}（{ref.role}）
                </span>
              </div>
            ))}
          </div>

          <div className="space-y-2 rounded-lg border border-[#e3e7ee] bg-white p-3">
            <p className="text-[12.5px] font-medium">新建并关联联系人</p>
            <div className="grid grid-cols-2 gap-2">
              <Input placeholder="称呼" value={contactForm.name} onChange={(e) => setContactForm({ ...contactForm, name: e.target.value })} />
              <Input placeholder="角色(本人/经纪/商务)" value={contactForm.role} onChange={(e) => setContactForm({ ...contactForm, role: e.target.value })} />
              <Input placeholder="微信" value={contactForm.wechat} onChange={(e) => setContactForm({ ...contactForm, wechat: e.target.value })} />
              <Input placeholder="手机" value={contactForm.phone} onChange={(e) => setContactForm({ ...contactForm, phone: e.target.value })} />
            </div>
            <Button size="sm" variant="outline" onClick={onLinkContact} disabled={busy || !contactForm.name.trim()}>关联联系人</Button>

            <div className="flex items-center gap-2 pt-1">
              <select className="h-9 flex-1 rounded-md border border-input px-2 text-sm" value={orgId} onChange={(e) => setOrgId(e.target.value)}>
                <option value="">选择已有机构关联…</option>
                {orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              </select>
              <Button size="sm" variant="outline" onClick={onLinkOrg} disabled={busy || !orgId}>关联机构</Button>
            </div>
          </div>
        </Section>

        <Section title="历史参考价（非永久报价）">
          <p className="text-[11.5px] text-[#8b94a8]">
            历史参考价仅作报价参照，不永久有效，也不会自动成为本次成交价。
          </p>
          {referenceQuotes.length === 0 ? (
            <p className="text-[13px] text-[#8b94a8]">暂无历史参考价。</p>
          ) : (
            <div className="space-y-2">
              {referenceQuotes.map((q) => (
                <div key={q.id} className="rounded-lg border border-[#e3e7ee] bg-white p-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[13px] font-medium">
                      {q.platform || "未知平台"}
                      {q.contentType ? ` · ${q.contentType}` : ""}
                    </span>
                    <span className="text-[13px] font-semibold">
                      {q.amountCents !== null ? formatMoney(q.amountCents) : "金额未记录"}
                    </span>
                  </div>
                  <div className="mt-1.5 space-y-0.5 text-[12px] text-[#5c6678]">
                    {q.observedAt && <div>观察日期：{formatDate(q.observedAt)}</div>}
                    {q.source && <div>来源：{q.source}</div>}
                    <div>
                      税口径：
                      {q.taxBasis === "inclusive"
                        ? "含税"
                        : q.taxBasis === "exclusive"
                          ? "不含税"
                          : "未知"}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Section>

        <Section title="跨项目历史">
          {history.length === 0 ? (
            <p className="text-[13px] text-[#8b94a8]">该达人暂无项目历史。</p>
          ) : (
            <div className="space-y-2">
              {history.map((h) => (
                <div key={h.opportunityId} className="rounded-lg border border-[#e3e7ee] bg-white p-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[13px] font-medium">{h.projectName}</span>
                    <StatusBadge tone={h.confirmed ? "success" : "info"} label={h.confirmed ? "已确认" : h.communicationStatus} dot={false} />
                  </div>
                  <div className="mt-1.5 space-y-0.5 text-[12px] text-[#5c6678]">
                    {h.latestQuoteCents !== null && (
                      <div>最近报价：{formatMoney(h.latestQuoteCents)}（{h.latestQuoteLabel}）</div>
                    )}
                    {h.confirmed && h.clientPriceCents !== null && (
                      <div className="text-[#15915f]">确认对客：{formatMoney(h.clientPriceCents)}</div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Section>
      </div>
    </>
  );
}
