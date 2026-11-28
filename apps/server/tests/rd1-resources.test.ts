import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshTestDb } from './helpers.js';
import { createCreator } from '../src/services/creator-service.js';
import { listResources, getResource, saveSupplier, getSupplier, saveFact, listFacts, retractFact, saveContact, saveRelationship, saveReferenceQuote } from '../src/services/rd1-resources.js';
import { randomUUID } from 'node:crypto';

describe('RD1 shared resource history and temporal suppliers', () => {
  let env: ReturnType<typeof freshTestDb>;
  beforeEach(() => { env = freshTestDb(); });
  afterEach(() => env.cleanup());
  const key = () => randomUUID();
  function creator(name = '脱敏达人') { return createCreator(env.db, { displayName: name, tags: ['家居'], accounts: [{ platform: 'xiaohongshu', nickname: name, followers: 32000 }] }); }
  it('paginates distinct creators with account filters and keeps unknown counts separate', () => {
    const a = creator(); creator('另一位');
    const page = listResources(env.db, { minFollowers: 30000, page: 1, pageSize: 1 });
    expect(page.total).toBe(2); expect(page.items).toHaveLength(1);
    expect(getResource(env.db, { id: a.id }).stats).toMatchObject({ actualCooperations: 0, confirmedCooperations: 0, cases: 0 });
  });
  it('keeps supplier independent and requires explicit same-name creation', () => {
    const a = saveSupplier(env.db, { name: '独立机构', idempotencyKey: key() });
    expect(getSupplier(env.db, { id: a.id }).stats.resources).toBe(0);
    expect(() => saveSupplier(env.db, { name: '独立机构', idempotencyKey: key() })).toThrow(/同名/);
    expect(saveSupplier(env.db, { name: '独立机构', confirmDistinct: true, idempotencyKey: key() }).id).not.toBe(a.id);
  });
  it('does not merge two real cooperation facts by creator and project name; keeps month precision', () => {
    const a = creator();
    for (const month of ['2026-08', '2026-09']) saveFact(env.db, { kind: 'cooperation', creatorId: a.id, title: '图文合作', projectName: '历史原名', dateValue: month, datePrecision: 'month', sources: [{ note: '人工补录依据' }], idempotencyKey: key() });
    const result = listFacts(env.db, { creatorId: a.id, kind: 'cooperation' });
    expect(result.total).toBe(2); expect(result.items[0].dateValue).toMatch(/^2026-\d{2}$/);
    expect(env.db.prepare('SELECT count(*) n FROM projects').get()).toEqual({ n: 0 });
    expect(getResource(env.db, { id: a.id }).stats.actualCooperations).toBe(2);
  });
  it('preserves red and black reviews with revision and withdrawal history and optimistic versions', () => {
    const a = creator();
    const r = saveFact(env.db, { kind: 'review', creatorId: a.id, title: '内容能力', reason: '表达自然', payload: { sentiment: 'recommend', subject: 'creator', scope: '家居' }, sources: [{ note: '已核对沟通记录' }], idempotencyKey: key() });
    saveFact(env.db, { kind: 'review', creatorId: a.id, title: '商务配合', reason: '回复慢', payload: { sentiment: 'caution', subject: 'business', scope: '档期沟通' }, sources: [{ note: '人工记录' }], idempotencyKey: key() });
    const corrected = saveFact(env.db, { ...r, reason: '场景表达自然', correctionReason: '补充适用范围', idempotencyKey: key() });
    expect(corrected.version).toBe(r.version + 1);
    expect(() => saveFact(env.db, { ...r, reason: '过期写入', correctionReason: '修订', idempotencyKey: key() })).toThrow(/版本|变化/);
    retractFact(env.db, { id: corrected.id, version: corrected.version, reason: '依据失效', idempotencyKey: key() });
    expect(listFacts(env.db, { kind: 'review', creatorId: a.id }).total).toBe(1);
    expect(listFacts(env.db, { kind: 'review', creatorId: a.id, includeRetracted: true }).total).toBe(2);
    expect(env.db.prepare('SELECT count(*) n FROM fact_revisions WHERE fact_id=?').get(r.id)).toEqual({ n: 2 });
  });
  it('makes same request idempotent and rolls back invalid source ownership', () => {
    const a = creator(), b = creator('第二人'); const idempotencyKey = key();
    const input = { kind: 'case' as const, creatorId: a.id, title: '有依据案例', sources: [{ fileHash: 'fixture', sheet: '案例', row: 2 }], idempotencyKey };
    expect(saveFact(env.db, input).id).toBe(saveFact(env.db, input).id);
    expect(() => saveFact(env.db, { ...input, creatorId: b.id, idempotencyKey: key() })).toThrow(/来源/);
    expect(listFacts(env.db, { kind: 'case' }).total).toBe(1);
  });
  it('validates account ownership, dates, currency and review reasons before writing', () => {
    const a = creator(), b = creator('第二人');
    const base = { kind: 'cooperation' as const, creatorId: a.id, title: '历史', sources: [{ note: '人工' }], idempotencyKey: key() };
    expect(() => saveFact(env.db, { ...base, accountId: b.accounts[0].id })).toThrow(/账号/);
    expect(() => saveFact(env.db, { ...base, datePrecision: 'date', dateValue: '2026-02-30' })).toThrow(/日期/);
    expect(() => saveFact(env.db, { ...base, priceCents: -1 })).toThrow();
    expect(() => saveFact(env.db, { ...base, kind: 'review', reason: '' })).toThrow(/原因/);
    expect(listFacts(env.db, {}).total).toBe(0);
  });
  it('retains temporal contact affiliation and counts distinct supplier resources', () => {
    const a = creator(); const org = saveSupplier(env.db, { name: '原机构', idempotencyKey: key() });
    const next = saveSupplier(env.db, { name: '新机构', idempotencyKey: key() });
    const contact = saveContact(env.db, { name: '商务甲', organizationId: org.id, validFrom: '2026-01-01', validTo: '2026-09-30', idempotencyKey: key() });
    saveContact(env.db, { ...contact, organizationId: next.id, validFrom: '2026-10-01', idempotencyKey: key() });
    saveRelationship(env.db, { creatorId: a.id, organizationId: org.id, contactId: contact.id, role: '商务', validFrom: '2026-01-01', validTo: '2026-09-30', idempotencyKey: key() });
    const detail = getSupplier(env.db, { id: org.id });
    expect(detail.contacts).toHaveLength(1);
    expect(detail.contacts[0].validTo).toBe('2026-09-30');
    expect(detail.stats.resources).toBe(1);
    expect(getSupplier(env.db, { id: next.id }).contacts).toHaveLength(1);
  });
  it('creates contact and representation atomically, rolling back a missing creator', () => {
    expect(() => saveContact(env.db, {name:'不得残留',creatorId:'missing',idempotencyKey:key()})).toThrow();
    expect(env.db.prepare('SELECT count(*) n FROM contacts').get()).toEqual({n:0});
    const a=creator(); const c=saveContact(env.db,{name:'可复用商务',creatorId:a.id,role:'商务',idempotencyKey:key()});
    expect(getResource(env.db,{id:a.id}).relationships[0].contactId).toBe(c.id);
  });
  it('corrects an affiliation with audit without rewriting another organization period', () => {
    const org=saveSupplier(env.db,{name:'机构一',idempotencyKey:key()});
    const c=saveContact(env.db,{name:'商务',organizationId:org.id,validFrom:'2026-01-01',idempotencyKey:key()});
    const aff=getSupplier(env.db,{id:org.id}).contacts[0];
    saveContact(env.db,{...c,organizationId:org.id,affiliationId:aff.affiliationId,validFrom:'2026-01-01',validTo:'2026-09-30',idempotencyKey:key()});
    expect(getSupplier(env.db,{id:org.id}).contacts).toHaveLength(1);
    expect(getSupplier(env.db,{id:org.id}).contacts[0].validTo).toBe('2026-09-30');
    expect(env.db.prepare("SELECT count(*) n FROM rd1_audit WHERE entity_type='contact_affiliation'").get()).toEqual({n:1});
  });
  it('appends reference prices with date and tax context without creating formal quotes',()=>{
    const c=creator();const input={creatorId:c.id,amountCents:0,platform:'xiaohongshu',contentType:'video',taxBasis:'unknown',source:'明确置换参考',observedAt:'2026-09-01',idempotencyKey:key()};
    const first=saveReferenceQuote(env.db,input);expect(saveReferenceQuote(env.db,input).id).toBe(first.id);
    saveReferenceQuote(env.db,{...input,amountCents:180000,observedAt:'2026-10-01',source:'新一轮询价参考',idempotencyKey:key()});
    expect(getResource(env.db,{id:c.id}).referenceQuotes.map(q=>q.amountCents)).toEqual([180000,0]);
    expect(env.db.prepare('SELECT count(*) n FROM quote_revisions').get()).toEqual({n:0});
  });
  it('retains non-overlapping periods for the same business representation',()=>{const c=creator(),contact=saveContact(env.db,{name:'反复合作商务',idempotencyKey:key()});const base={creatorId:c.id,contactId:contact.id,role:'商务',source:'人工核对'};saveRelationship(env.db,{...base,validFrom:'2025-01-01',validTo:'2025-12-31',idempotencyKey:key()});saveRelationship(env.db,{...base,validFrom:'2026-01-01',idempotencyKey:key()});expect(getResource(env.db,{id:c.id}).relationships).toHaveLength(2);});
});
