/**
 * @file ほかの CRM からの取り込みと取り消し（仕様書 第60.19.2節、ADR-0230）。読んだ行（{@link ./import-read.ts}）を、
 * お客様・連絡先・商談・出来事に入れる。どちらも後ろ（ワーカー）で進める。
 *
 * - **二重に作らない**: 元の CRM の ID を覚え、次の取り込みでも同じものに当てる。ID が無ければ、名前と中身から鍵を作る
 * - **人が直した値は変えない**: 空いている所だけを埋める。前に取り込んだ値のまま（だれも直していない）なら、新しい書き出しの値にする
 * - **取り消せる**: 足したものと、埋める前の値を覚える。取り込みの後に人や業務が使い始めたものは、消さずに残して伝える
 * - 本人の求めで消した出来事は、置き場の側で足されない（第60.18.10節）
 */

import { createHash, randomUUID } from 'node:crypto';
import {
  CRM_IMPORT_LIMITS, CRM_LIMITS, EMPTY_CARD_FIELDS,
  type CardFields, type Contact, type CrmImportCount, type CrmImportKind, type CrmImportReport, type CrmImportUndoReport, type CrmStage, type CrmStageSet,
} from '@m2office/shared';
import type { Repository } from '../repository/types.js';
import type { LlmProvider } from '../llm/provider.js';
import type { FileStore } from '../files/store.js';
import type { Logger } from '../log/logger.js';
import type { ContactStore } from '../cards/store.js';
import type { BulkMailStore } from '../cards/bulk.js';
import { judgeSamePerson } from '../cards/identity.js';
import type { InquiryStore } from '../inquiries/store.js';
import { domainOf, isCompanyDomain, nameKeyOf, personKeyOf } from './match.js';
import { eventKindOfWord, mapTables, readImportFiles, readRows, readWords, stageOfWord, unusedColumns, type ImportMapping, type ImportRow, type ImportTable } from './import-read.js';
import { isExportHeads } from './export.js';
import { ALL_DEALS, type AccountPatch, type CrmImportItem, type CrmStore, type DealPatch, type NewEvent, type StoredAccount, type StoredDeal, type StoredImport } from './store.js';

/** 名刺管理の連絡先と配信の停止の口（取り込みと書き出しに使う）。 */
export interface CrmContactsPort {
  /** 名刺管理を使っているか。使っていなければ、連絡先は取り込まない。 */
  enabled(tenantId: string): Promise<boolean>;
  /** 会社で共有の連絡先のすべて（「自分だけ」のものは入らない）。 */
  list(tenantId: string): Promise<Contact[]>;
  /** 会社で共有の連絡先を足す（名刺の画像は無い）。 @returns 連絡先の ID */
  create(who: { tenantId: string; userId: string }, fields: CardFields): Promise<string>;
  update(who: { tenantId: string; userId: string }, id: string, patch: Partial<CardFields>): Promise<void>;
  /** 名刺の画像も、問い合わせも付いていない連絡先を消す。 @returns 消せたか */
  remove(who: { tenantId: string; userId: string }, id: string): Promise<boolean>;
  /** 会社の「配信の停止」に入れる。 @returns 新しく入れたか */
  addOptOut(tenantId: string, email: string): Promise<boolean>;
}

/** 会社の置き場から、連絡先の口を作る。 */
export function crmContactsPortFrom(deps: { repo: Repository; contacts: ContactStore; bulkMail: Pick<BulkMailStore, 'addOptOut'>; inquiries: Pick<InquiryStore, 'personInquiries'> }): CrmContactsPort {
  return {
    enabled: async (tenantId) => (await deps.repo.getTenantSettings(tenantId)).cards.enabled,
    list: async (tenantId) => (await deps.contacts.listCompanyContacts({ tenantId, userId: 'system:crm' })).map((c) => c.contact),
    async create(who, fields) {
      const id = `ct-${randomUUID()}`;
      const at = new Date().toISOString();
      await deps.contacts.insertContact(who, {
        ...fields, id, tenantId: who.tenantId, scope: 'company', ownerUserId: who.userId, note: '',
        status: 'active', trashedAt: null, createdBy: who.userId, createdAt: at, updatedBy: who.userId, updatedAt: at,
      });
      return id;
    },
    update: (who, id, patch) => deps.contacts.updateContact(who, id, patch, who.userId),
    async remove(who, id) {
      const none = { email: '', phone: '', lineUserId: null, name: '', company: '' };
      if ((await deps.inquiries.personInquiries(who.tenantId, { ...none, contactId: id })).length) return false;
      return deps.contacts.deleteContactWithoutCards(who, id);
    },
    addOptOut: (tenantId, email) => deps.bulkMail.addOptOut(tenantId, email, 'import'),
  };
}

/** 取り込みに要るもの（{@link CrmService} が渡す）。 */
export interface ImportHost {
  tenantId: string;
  store: CrmStore;
  repo: Repository;
  files: FileStore;
  contacts: CrmContactsPort | null;
  llm: LlmProvider | null;
  set: CrmStageSet;
  /** その段階に入った商談に付ける確度と根拠。 */
  oddsAt(stage: CrmStage): Promise<{ probability: number; probabilityBasis: string }>;
  /** まとまらなかった理由の言葉から、分け方と競合の名前を読む。 */
  lost(note: string): Pick<StoredDeal, 'lostReason' | 'competitor'>;
  /** その人に見せてよいお客様か（取り消しで残したものの名前を出すとき）。 */
  sees(accountId: string): boolean;
  now(): Date;
  log: Logger;
}

const DAY = 86_400_000;
/** まとまらなかった商談を掘り起こすまでの日数（ほかの商談と同じ）。 */
const REVISIT_DAYS = 180;
/** 同じ人かを AI に尋ねる回数の上限。超えた分は、別の連絡先にする。 */
const PERSON_JUDGEMENTS = 200;
/** この長さがあれば、元の ID はほかの CRM のものとぶつからないとみなす（短い連番は、名前も合わせて見る）。 */
const TRUSTED_ID = 12;
const WHERE = { won: '受注', lost: '失注' } as const;

const jstDay = (d: Date): string => new Date(d.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
const noon = (day: string): string => new Date(`${day}T12:00:00+09:00`).toISOString();
const flat = (s: string): string => s.normalize('NFKC').replace(/[\s　・]/g, '').toLowerCase();
const digits = (s: string): string => s.normalize('NFKC').replace(/\D/g, '');
const keyOf = (...parts: string[]): string => { const k = parts.join('|'); return k.length <= 300 ? k : `h:${createHash('sha256').update(k).digest('hex')}`; };
const idKey = (id: string, label: string): string => (id.length >= TRUSTED_ID ? keyOf(`id:${id}`) : keyOf(`id:${id}`, label));
const blank = (v: unknown): boolean => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
type Values = Record<string, unknown>;

/** 空いている所か、前に取り込んだまま（だれも直していない）の所だけを、新しい値にする。 */
function fill(current: Values, incoming: Values, previous: Values | undefined): { patch: Values; before: Values } {
  const patch: Values = {};
  const before: Values = {};
  for (const [k, v] of Object.entries(incoming)) {
    if (blank(v) || same(current[k], v)) continue;
    if (!blank(current[k]) && !(previous && k in previous && same(current[k], previous[k]))) continue;
    patch[k] = v;
    before[k] = current[k] ?? null;
  }
  return { patch, before };
}

const KINDS = ['company', 'person', 'deal', 'activity'] as const satisfies readonly CrmImportKind[];
const zero = (): Record<CrmImportKind, CrmImportCount> => ({ company: { added: 0, filled: 0, same: 0 }, person: { added: 0, filled: 0, same: 0 }, deal: { added: 0, filled: 0, same: 0 }, activity: { added: 0, filled: 0, same: 0 } });

/** 取り込めなかったときの、利用者に伝える理由。 */
export class ImportError extends Error {}

/** 取り込み 1 回の作業。 */
class Importer {
  private readonly accounts = new Map<string, StoredAccount>();
  private readonly byKey = new Map<string, string>();
  private readonly byDomain = new Map<string, string>();
  private readonly links = new Set<string>();
  private readonly deals = new Map<string, StoredDeal>();
  private contacts = new Map<string, Contact>();
  private byEmail = new Map<string, string[]>();
  private byPerson = new Map<string, string[]>();
  /** 前からある連絡先（AI に同じ人かを尋ねるのは、これだけ）。 */
  private oldContacts = new Set<string>();
  /** 前の取り込みも含めた、鍵 → 入った先。 */
  private readonly known = new Map<string, string>();
  /** 入った先 → 前に取り込んだ値（新しい取り込みほど優先）。 */
  private readonly lastValues = new Map<string, Values>();
  /** この取り込みのもの（入った先 → 1 つ）。 */
  private readonly mine = new Map<string, CrmImportItem>();
  private readonly mineKeys = new Set<string>();
  private dirty = new Map<string, CrmImportItem>();
  /** この取り込みの中での、元の ID → お客様・商談。 */
  private readonly rawCompany = new Map<string, { id: string; nameKey: string }>();
  private readonly rawPerson = new Map<string, string>();
  private readonly rawDeal = new Map<string, string>();
  private readonly owners = new Map<string, string>();
  private readonly internal = new Set<string>();
  private readonly seen = new Map<string, number>();
  private readonly unknownOwners = new Set<string>();
  private readonly unknownStages = new Set<string>();
  private problems: CrmImportReport['problems'] = [];
  private problemCount = 0;
  private optOuts = 0;
  private judged = 0;
  private beat = Date.now();
  private events: NewEvent[] = [];
  private odds = new Map<string, { probability: number; probabilityBasis: string }>();
  private readonly who: { tenantId: string; userId: string };

  constructor(private readonly h: ImportHost, private readonly row: StoredImport) {
    this.who = { tenantId: h.tenantId, userId: row.userId };
  }

  // ───────────── 下ごしらえ ─────────────

  private async load(): Promise<void> {
    const { store, repo, tenantId } = this.h;
    // まとめたお客様の名前も、まとめた先に当てる（いまのお客様の名前を先にする）
    for (const a of [...await store.allAccounts(tenantId), ...await store.foldedAccounts(tenantId)]) this.putAccount(a);
    for (const l of await store.allLinks(tenantId)) this.links.add(`${l.kind}:${l.refId}`);
    for (const d of await store.listDeals(tenantId, { limit: ALL_DEALS })) this.deals.set(d.id, d);
    if (this.h.contacts) {
      for (const c of await this.h.contacts.list(tenantId)) { this.putContact(c); this.oldContacts.add(c.id); }
    }
    for (const i of await store.importItems(tenantId)) {
      this.known.set(`${i.kind}/${i.sourceKey}`, i.refId);
      if (i.after) this.lastValues.set(i.refId, { ...this.lastValues.get(i.refId), ...i.after });
      if (i.importId !== this.row.id) continue;
      this.mineKeys.add(`${i.kind}/${i.sourceKey}`);
      if (!this.mine.has(i.refId) || i.action !== 'matched') this.mine.set(i.refId, i);
      if (i.kind === 'person') this.oldContacts.delete(i.refId);
    }
    for (const u of await repo.listUsers(tenantId)) {
      const d = domainOf(u.email);
      if (d) this.internal.add(d);
      if (u.status !== 'active') continue;
      for (const k of [u.email, u.displayName]) {
        if (!k) continue;
        // 同じ名前の人が 2 人いれば、どちらか決めない
        const key = flat(k);
        this.owners.set(key, this.owners.has(key) && this.owners.get(key) !== u.id ? '' : u.id);
      }
    }
  }

  private putAccount(a: StoredAccount): void {
    this.accounts.set(a.id, a);
    if (a.nameKey && !this.byKey.has(a.nameKey)) this.byKey.set(a.nameKey, a.id);
    if (a.mergedInto) return;
    for (const d of a.domains) if (!this.byDomain.has(d)) this.byDomain.set(d, a.id);
  }

  private putContact(c: Contact): void {
    this.contacts.set(c.id, c);
    for (const e of c.emails) this.byEmail.set(e.toLowerCase(), [...new Set([...(this.byEmail.get(e.toLowerCase()) ?? []), c.id])]);
    const k = `${flat(c.name)}|${nameKeyOf(c.company)}`;
    this.byPerson.set(k, [...new Set([...(this.byPerson.get(k) ?? []), c.id])]);
  }

  /** まとめた先をたどる。 */
  private live(id: string | undefined): StoredAccount | null {
    let a = id ? this.accounts.get(id) : undefined;
    for (let i = 0; a?.mergedInto && i < 10; i++) a = this.accounts.get(a.mergedInto);
    return a && !a.mergedInto ? a : null;
  }

  private problem(r: ImportRow, reason: string): void {
    this.problemCount += 1;
    if (this.problems.length < CRM_IMPORT_LIMITS.problems) this.problems.push({ table: r.table, row: r.row, reason });
  }

  private ownerOf(name: string): string {
    if (!name) return '';
    const email = /[^\s<>()（）]+@[^\s<>()（）]+/.exec(name)?.[0];
    const id = (email ? this.owners.get(flat(email)) : '') || this.owners.get(flat(name)) || '';
    if (!id && this.unknownOwners.size < 200) this.unknownOwners.add(name.slice(0, 100));
    return id;
  }

  // ───────────── 覚える ─────────────

  /** 入れたものを覚える。同じものが 2 度出てきたら 1 つにまとめる（足したものは、足したもののまま）。 */
  private async record(kind: CrmImportKind, key: string, refId: string, action: CrmImportItem['action'], before: Values | null = null, after: Values | null = null): Promise<void> {
    const old = this.mine.get(refId);
    const alias = !this.mineKeys.has(`${kind}/${key}`);
    if (old && action !== 'added') {
      if (action === 'filled') {
        const first = old.action === 'added' ? null : { ...before, ...old.before };
        Object.assign(old, { action: old.action === 'added' ? 'added' : 'filled', before: first, after: { ...old.after, ...after } });
        this.dirty.set(`${old.kind}/${old.sourceKey}`, old);
      }
      if (alias) this.dirty.set(`${kind}/${key}`, { importId: this.row.id, kind, sourceKey: key, refId, action: 'matched', before: null, after: null });
    } else {
      const item: CrmImportItem = { importId: this.row.id, kind, sourceKey: key, refId, action, before, after };
      this.mine.set(refId, item);
      this.dirty.set(`${kind}/${key}`, item);
    }
    this.mineKeys.add(`${kind}/${key}`);
    this.known.set(`${kind}/${key}`, refId);
    if (after) this.lastValues.set(refId, { ...this.lastValues.get(refId), ...after });
    // 足したものは、すぐに書く（途中で止まっても、もう一度同じものを作らないため）
    if (action === 'added' || this.dirty.size >= 500) await this.flush();
  }

  private async flush(): Promise<void> {
    if (this.dirty.size) await this.h.store.saveImportItems(this.h.tenantId, [...this.dirty.values()]);
    this.dirty = new Map();
    await this.tick();
  }

  /** 動いている印を付ける（長くかかっても、止まったと見なされないため）。 */
  private async tick(): Promise<void> {
    if (Date.now() - this.beat < 60_000) return;
    this.beat = Date.now();
    await this.h.store.updateImport(this.h.tenantId, this.row.id, {});
  }

  // ───────────── お客様 ─────────────

  private findAccount(c: ImportRow['company']): StoredAccount | null {
    const key = nameKeyOf(c.name);
    if (c.id) {
      const raw = this.rawCompany.get(c.id);
      const hit = this.live(c.id) ?? (raw && (!key || c.id.length >= TRUSTED_ID || raw.nameKey === key) ? this.live(raw.id) : null) ?? this.live(this.known.get(`company/${idKey(c.id, key)}`));
      if (hit) return hit;
    }
    if (!key) return null;
    return this.live(this.known.get(`company/${keyOf(`name:${key}`)}`)) ?? this.live(this.byKey.get(c.person ? personKeyOf(c.name) : key)) ?? this.live(this.byKey.get(c.person ? key : personKeyOf(c.name)));
  }

  private async account(c: ImportRow['company'], extra: { ownerId?: string; domains?: string[]; fields?: Values } = {}): Promise<StoredAccount | null> {
    const found = this.findAccount(c);
    const nameKey = nameKeyOf(c.name);
    if (!found && !nameKey) return null;
    const key = c.id ? idKey(c.id, nameKey) : keyOf(`name:${nameKey}`);
    const domains = (extra.domains ?? []).filter((d) => isCompanyDomain(d, this.internal) && !this.byDomain.has(d));
    let a = found;
    if (!a) {
      const kind = c.person ? 'person' as const : 'company' as const;
      const fields = { kana: '', industry: '', address: '', phone: '', website: '', ...extra.fields, ownerId: extra.ownerId ?? '' };
      const id = await this.h.store.createAccount(this.h.tenantId, {
        ...fields, name: c.name.slice(0, CRM_LIMITS.nameChars), nameKey: c.person ? personKeyOf(c.name) : nameKey, kind, status: 'prospect', statusByPerson: false,
        ownerByPerson: !!extra.ownerId, domains: kind === 'company' ? domains : [], referral: '', importId: this.row.id,
      });
      a = (await this.h.store.getAccount(this.h.tenantId, id))!;
      this.putAccount(a);
      await this.record('company', key, id, 'added', null, { name: a.name, ...Object.fromEntries(Object.keys(fields).map((k) => [k, (a as unknown as Values)[k]])) });
    } else {
      const incoming: Values = { ...extra.fields, ownerId: extra.ownerId ?? '', ...(a.kind === 'company' && !a.domains.length ? { domains } : {}) };
      const { patch, before } = fill(a as unknown as Values, incoming, this.lastValues.get(a.id));
      if (Object.keys(patch).length) {
        await this.h.store.updateAccount(this.h.tenantId, a.id, { ...patch, ...(patch['ownerId'] ? { ownerByPerson: true } : {}) } as AccountPatch);
        Object.assign(a, patch, patch['ownerId'] ? { ownerByPerson: true } : {});
        this.putAccount(a);
      }
      await this.record('company', key, a.id, Object.keys(patch).length ? 'filled' : 'matched', Object.keys(patch).length ? before : null, Object.keys(patch).length ? patch : null);
    }
    if (c.id) this.rawCompany.set(c.id, { id: a.id, nameKey: nameKey || this.rawCompany.get(c.id)?.nameKey || '' });
    return a;
  }

  private async companyRow(r: ImportRow): Promise<void> {
    const c = r.company;
    if (!nameKeyOf(c.name) && !this.findAccount(c)) { this.problem(r, '会社の名前が読めないため、取り込みませんでした'); return; }
    await this.account(c, { ownerId: this.ownerOf(r.owner), fields: { kana: c.kana, industry: c.industry, address: c.address, phone: c.phone, website: c.website } });
  }

  // ───────────── 連絡先 ─────────────

  private async personRow(r: ImportRow): Promise<void> {
    const p = r.person;
    // 停止の印は、連絡先を入れられなくても残す（乗り換えた後で送らないため）
    if (p.optOut && this.h.contacts) for (const e of p.emails) if (await this.h.contacts.addOptOut(this.h.tenantId, e)) this.optOuts += 1;
    const emails = p.emails;
    const domains = emails.map(domainOf);
    const hasCompany = !!nameKeyOf(r.company.name) || !!r.company.id;
    let a: StoredAccount | null = null;
    if (hasCompany) {
      a = await this.account({ ...r.company, person: false }, { domains });
      if (!a) { this.problem(r, `会社（ID ${r.company.id.slice(0, 40)}）が見つからないため、取り込みませんでした。会社の表も一緒に渡してください`); return; }
    } else {
      a = domains.filter((d) => isCompanyDomain(d, this.internal)).map((d) => this.live(this.byDomain.get(d))).find((x) => !!x) ?? null;
      if (!a && personKeyOf(p.name)) a = await this.account({ id: '', name: p.name, person: true, kana: '', industry: '', address: '', phone: '', website: '' });
    }
    if (p.id && a) this.rawPerson.set(p.id, a.id);
    if (!this.h.contacts || !this.cardsOn) return;
    if (!a && !p.name) { this.problem(r, '氏名も会社も読めないため、取り込みませんでした'); return; }
    const company = r.company.name || (a?.kind === 'company' ? a.name : '');
    const fields: CardFields = {
      ...EMPTY_CARD_FIELDS, name: p.name, nameKana: p.kana, company, department: p.department, title: p.title, postalCode: p.postal, address: p.address,
      phones: p.phones, emails, website: '',
    };
    const label = `${emails[0] ?? ''}|${flat(p.name)}|${nameKeyOf(company)}`;
    const key = p.id ? idKey(p.id, label) : keyOf('person', label);
    const found = this.contacts.get(p.id) ?? this.contacts.get(this.known.get(`person/${key}`) ?? '') ?? await this.samePerson(fields);
    if (found) {
      const { patch, before } = fill(found as unknown as Values, { ...fields } as unknown as Values, this.lastValues.get(found.id));
      delete patch['kanaEstimated'];
      const n = Object.keys(patch).length;
      if (n) {
        await this.h.contacts.update(this.who, found.id, patch as Partial<CardFields>);
        Object.assign(found, patch);
        this.putContact(found);
      }
      await this.record('person', key, found.id, n ? 'filled' : 'matched', n ? before : null, n ? patch : null);
      if (a) await this.link(a, found);
      return;
    }
    if (!p.name) { this.problem(r, '氏名が読めないため、連絡先に入れませんでした'); return; }
    const id = await this.h.contacts.create(this.who, fields);
    const made = { ...fields, id } as Contact;
    this.putContact(made);
    await this.record('person', key, id, 'added', null, { ...fields } as unknown as Values);
    if (a) await this.link(a, made);
  }

  private async link(a: StoredAccount, c: Contact): Promise<void> {
    if (this.links.has(`contact:${c.id}`)) return;
    this.links.add(`contact:${c.id}`);
    await this.h.store.saveLink(this.h.tenantId, { accountId: a.id, kind: 'contact', refId: c.id, label: c.name.slice(0, 300), reason: 'name' });
  }

  /** 同じ人の連絡先を探す。同じアドレスで名前も合うか、同じ会社の同じ名前。食い違うものだけ AI に尋ねる。 */
  private async samePerson(f: CardFields): Promise<Contact | null> {
    const name = flat(f.name);
    for (const e of f.emails) {
      const hit = (this.byEmail.get(e) ?? []).map((id) => this.contacts.get(id)!).find((c) => !name || !flat(c.name) || flat(c.name) === name);
      if (hit) return hit;
    }
    if (!name) return null;
    const mobile = (c: CardFields) => c.phones.filter((p) => p.kind === 'mobile').map((p) => digits(p.number));
    for (const c of (this.byPerson.get(`${name}|${nameKeyOf(f.company)}`) ?? []).map((id) => this.contacts.get(id)!)) {
      const clash = (x: string[], y: string[]) => x.length > 0 && y.length > 0 && !x.some((v) => y.includes(v));
      if (!clash(f.emails, c.emails.map((e) => e.toLowerCase())) && !clash(mobile(f), mobile(c))) return c;
      if (!this.oldContacts.has(c.id) || !this.h.llm || this.judged >= PERSON_JUDGEMENTS) continue;
      this.judged += 1;
      if (await judgeSamePerson(this.h.llm, c, f)) return c;
    }
    return null;
  }

  // ───────────── 商談 ─────────────

  private async oddsOf(stage: CrmStage): Promise<{ probability: number; probabilityBasis: string }> {
    const hit = this.odds.get(stage.key) ?? await this.h.oddsAt(stage);
    this.odds.set(stage.key, hit);
    return hit;
  }

  private stageBy(role: CrmStage['role']): CrmStage {
    return this.h.set.stages.find((s) => s.role === role) ?? this.h.set.stages[0]!;
  }

  private async dealRow(r: ImportRow, words: Awaited<ReturnType<typeof readWords>>): Promise<void> {
    const d = r.deal;
    if (!d.title) { this.problem(r, '商談の名前が無いため、取り込みませんでした'); return; }
    let a = await this.account(r.company);
    if (!a && r.person.id) a = this.live(this.rawPerson.get(r.person.id));
    if (!a && r.person.name) a = await this.account({ ...r.company, id: '', name: r.person.name, person: true });
    if (!a) { this.problem(r, r.company.id ? `会社（ID ${r.company.id.slice(0, 40)}）が見つからないため、取り込みませんでした。会社の表も一緒に渡してください` : 'お客様が分からないため、取り込みませんでした'); return; }
    const read = d.words.map((w) => words.stages.get(w) ?? stageOfWord(w, this.h.set.stages));
    const outcome = read.find((x) => x.outcome)?.outcome ?? null;
    const named = read.find((x) => x.stage)?.stage;
    if (!outcome && !named && d.words.length) this.unknownStages.add(d.words.at(-1)!);
    const stage = outcome ? this.stageBy(outcome) : this.h.set.stages.find((s) => s.key === named) ?? this.stageBy('consult');
    const closedOn = outcome ? d.closedOn ?? d.closeDate : null;
    const expectedOn = d.expectedOn ?? (outcome ? null : d.closeDate);
    const lost = outcome === 'lost' ? this.h.lost(d.reason) : { lostReason: null, competitor: '' };
    const revisit = outcome === 'lost' && closedOn ? new Date(Date.parse(`${closedOn}T00:00:00Z`) + REVISIT_DAYS * DAY).toISOString().slice(0, 10) : null;
    const now = this.h.now();
    const state: Values = {
      stage: stage.key, outcome, closedAt: closedOn ? noon(closedOn) : null, lostReason: lost.lostReason,
      // 掘り起こす時期を過ぎた古い商談は、掘り起こさない
      revisitOn: revisit && revisit > jstDay(now) ? revisit : null,
    };
    const facts: Values = {
      title: d.title.slice(0, CRM_LIMITS.titleChars), amount: d.amount, expectedOn, ownerId: this.ownerOf(r.owner), outcomeNote: outcome ? d.reason : '', competitor: lost.competitor.slice(0, 200),
    };
    const label = `${this.companyLabel(r, a)}|${flat(d.title)}|${d.createdOn ?? ''}`;
    const key = d.id ? idKey(d.id, `${this.companyLabel(r, a)}|${flat(d.title)}`) : this.numbered('deal', keyOf('deal', label));
    const found = this.deals.get(d.id) ?? this.deals.get(this.known.get(`deal/${key}`) ?? '');
    const chance = outcome ? { probability: outcome === 'won' ? 100 : 0, probabilityBasis: WHERE[outcome] } : await this.oddsOf(stage);
    const last = [closedOn, d.updatedOn, d.createdOn].filter((x): x is string => !!x && x <= jstDay(now)).sort().at(-1);
    if (found) {
      const prev = this.lastValues.get(found.id);
      const { patch, before } = fill(found as unknown as Values, facts, prev);
      // 段階と結果はひとまとまり。前に取り込んだままなら、新しい書き出しの段階に進める
      const untouched = !!prev && 'stage' in prev && found.stage === prev['stage'] && same(found.outcome, prev['outcome']);
      const moved = untouched && (found.stage !== state['stage'] || !same(found.outcome, outcome));
      if (moved) for (const [k, v] of Object.entries({ ...state, ...chance })) { patch[k] = v; before[k] = (found as unknown as Values)[k] ?? null; }
      const n = Object.keys(patch).length;
      if (n) {
        if ('amount' in patch) Object.assign(patch, { amountBasis: AMOUNT_BASIS, amountEstimated: false });
        const at = now.toISOString();
        await this.h.store.updateDeal(this.h.tenantId, found.id, { ...patch, ...(last && noon(last) > found.lastActivityAt ? { lastActivityAt: noon(last) } : {}) } as DealPatch, moved ? { by: 'event', byId: '', at } : undefined);
        Object.assign(found, patch);
      }
      await this.record('deal', key, found.id, n ? 'filled' : 'matched', n ? before : null, n ? patch : null);
      if (d.id) this.rawDeal.set(d.id, found.id);
      return;
    }
    const deal = {
      accountId: a.id, ...facts, ...state, ...chance, stageByPerson: false, amountEstimated: false, amountBasis: d.amount === null ? '' : AMOUNT_BASIS, source: '取り込み',
      quoteIds: [], orderIds: [], contractIds: [], nextStep: '', lastActivityAt: last ? noon(last) : now.toISOString(), importId: this.row.id,
    } as unknown as Parameters<CrmStore['createDeal']>[1];
    const id = await this.h.store.createDeal(this.h.tenantId, deal, { by: 'event', byId: '', at: d.createdOn && d.createdOn <= jstDay(now) ? noon(d.createdOn) : now.toISOString() });
    const made = (await this.h.store.getDeal(this.h.tenantId, id))!;
    this.deals.set(id, made);
    await this.record('deal', key, id, 'added', null, Object.fromEntries([...Object.keys(facts), ...Object.keys(state)].map((k) => [k, (made as unknown as Values)[k] ?? null])));
    if (d.id) this.rawDeal.set(d.id, id);
  }

  /** 鍵に使う会社の名前（取り込みの表に無ければ、当たったお客様の名前）。 */
  private companyLabel(r: ImportRow, a: StoredAccount): string {
    return nameKeyOf(r.company.name) || a.nameKey;
  }

  /** 中身から作った鍵が同じ行は、出てきた順の番号を付ける（同じ表をもう一度取り込んでも、同じ番号になる）。 */
  private numbered(kind: CrmImportKind, key: string): string {
    const n = (this.seen.get(`${kind}/${key}`) ?? 0) + 1;
    this.seen.set(`${kind}/${key}`, n);
    return n === 1 ? key : keyOf(key, `#${n}`);
  }

  // ───────────── 出来事 ─────────────

  private async activityRow(r: ImportRow, words: Awaited<ReturnType<typeof readWords>>, own: ReadonlySet<string>): Promise<void> {
    const v = r.activity;
    if (!v.day) { this.problem(r, '日付が無いか読めないため、取り込みませんでした'); return; }
    if (v.day > jstDay(this.h.now())) { this.problem(r, `これからの予定（${v.day}）のため、取り込みませんでした`); return; }
    const deal = r.deal.id ? this.deals.get(this.rawDeal.get(r.deal.id) ?? this.known.get(`deal/${idKey(r.deal.id, '')}`) ?? r.deal.id) ?? null : null;
    let a = await this.account(r.company);
    if (!a && r.person.id) a = this.live(this.rawPerson.get(r.person.id) ?? '');
    if (!a && deal) a = this.live(deal.accountId);
    if (!a && r.person.emails.length) a = r.person.emails.map(domainOf).filter((d) => isCompanyDomain(d, this.internal)).map((d) => this.live(this.byDomain.get(d))).find((x) => !!x) ?? null;
    if (!a && r.person.name) a = this.live(this.byKey.get(personKeyOf(r.person.name)));
    if (!a) { this.problem(r, 'どのお客様の活動か分からないため、取り込みませんでした'); return; }
    if (v.id && own.has(v.id)) { await this.record('activity', keyOf(`id:${v.id}`), v.id, 'matched'); return; }
    const kind = words.kinds.get(v.kindWord) ?? eventKindOfWord(v.kindWord);
    const mail = kind === 'mail_in' || kind === 'mail_out';
    // メールは題名だけ（本文を会社の記録にしない。第60.15節）
    const text = (mail ? v.title || '（題名なし）' : [v.title, v.note === v.title ? '' : v.note].filter(Boolean).join('。')) || v.kindWord || '記録';
    const summary = (kind === 'memo' && v.kindWord && !/^(?:メモ|記録だけ|memo|note)$/i.test(v.kindWord) && text !== v.kindWord ? `${v.kindWord}: ${text}` : text).slice(0, 400);
    const label = this.companyLabel(r, a);
    const key = v.id ? idKey(v.id, `${label}|${v.day}`) : this.numbered('activity', keyOf('activity', label, v.at ?? v.day, kind, createHash('sha256').update(summary).digest('hex').slice(0, 24)));
    this.events.push({
      accountId: a.id, dealId: deal && this.live(deal.accountId)?.id === a.id ? deal.id : null, kind, at: v.at ?? noon(v.day),
      direction: kind === 'mail_in' || kind === 'visit' ? 'in' : kind === 'memo' || kind === 'met' ? 'none' : 'out', summary, source: 'import', sourceId: key, userId: this.ownerOf(r.owner),
    });
    if (this.events.length >= 500) await this.flushEvents();
  }

  private async flushEvents(): Promise<void> {
    if (!this.events.length) return;
    const added = await this.h.store.addEvents(this.h.tenantId, this.events);
    for (const e of this.events) {
      const id = added.get(e.sourceId);
      const old = this.known.get(`activity/${e.sourceId}`);
      if (id) {
        const item: CrmImportItem = { importId: this.row.id, kind: 'activity', sourceKey: e.sourceId, refId: id, action: 'added', before: null, after: null };
        this.mine.set(id, item);
        this.dirty.set(`activity/${e.sourceId}`, item);
        this.known.set(`activity/${e.sourceId}`, id);
      } else if (old && !this.mine.has(old)) await this.record('activity', e.sourceId, old, 'matched');
    }
    this.events = [];
    await this.flush();
  }

  // ───────────── 全体 ─────────────

  private cardsOn = false;

  async run(): Promise<CrmImportReport> {
    const { h } = this;
    const files: { name: string; bytes: Uint8Array }[] = [];
    const missing: CrmImportReport['unreadable'] = [];
    for (const f of this.row.files) {
      const bytes = f.key ? await h.files.get(h.tenantId, f.key) : null;
      if (bytes) files.push({ name: f.name, bytes }); else missing.push({ name: f.name, reason: 'ファイルの中身が見つかりませんでした' });
    }
    const { tables, unreadable, rows } = await readImportFiles(files);
    if (rows > CRM_IMPORT_LIMITS.rows + tables.length) throw new ImportError(`行が多すぎます（${rows.toLocaleString('ja-JP')} 行）。1 度に取り込めるのは ${CRM_IMPORT_LIMITS.rows.toLocaleString('ja-JP')} 行までです。何回かに分けてください`);
    const warn = (err: unknown) => h.log.warn('取り込みの列を AI で読めませんでした', { tenantId: h.tenantId, err });
    const maps = await mapTables(h.llm, tables, isExportHeads, warn);
    await this.tick();
    await this.load();
    this.cardsOn = !!h.contacts && await h.contacts.enabled(h.tenantId);
    const of = (kind: CrmImportKind): [ImportTable, ImportMapping][] => tables.flatMap((t, i) => (maps[i]!.kind === kind ? [[t, maps[i]!] as [ImportTable, ImportMapping]] : []));

    const stageWords = new Set<string>();
    const kindWords = new Set<string>();
    for (const [t, m] of of('deal')) for (const r of readRows(t, m)) for (const w of r.deal.words) stageWords.add(w);
    for (const [t, m] of of('activity')) for (const r of readRows(t, m)) if (r.activity.kindWord) kindWords.add(r.activity.kindWord);
    const words = await readWords(h.llm, [...stageWords], [...kindWords], h.set.stages, warn);

    for (const kind of KINDS) {
      const list = of(kind);
      const own = new Set(kind === 'activity' && list.length ? (await h.store.allEvents(h.tenantId)).map((e) => e.id) : []);
      for (const [t, m] of list) {
        for (const r of readRows(t, m)) {
          for (const p of r.problems) this.problem(r, p);
          if (kind === 'company') await this.companyRow(r);
          else if (kind === 'person') await this.personRow(r);
          else if (kind === 'deal') await this.dealRow(r, words);
          else await this.activityRow(r, words, own);
        }
      }
      if (kind === 'activity') await this.flushEvents();
      await this.flush();
    }

    const counts = zero();
    for (const i of this.mine.values()) counts[i.kind][i.action === 'added' ? 'added' : i.action === 'filled' ? 'filled' : 'same'] += 1;
    const notes: string[] = [];
    if (!this.cardsOn && of('person').length) notes.push('名刺管理を使っていないため、連絡先は入れませんでした。お客様と、配信の停止だけを入れました');
    if (this.unknownStages.size) notes.push(`商談の「${[...this.unknownStages].slice(0, 10).join('」「')}」は、どの段階か分からなかったため「${this.stageBy('consult').name}」にしました`);
    if (await h.store.hasForgotten(h.tenantId)) notes.push('削除を求められた人が入っていないか確かめてください');
    return {
      counts, optOuts: this.optOuts,
      tables: tables.map((t, i) => ({ name: t.name, kind: maps[i]!.kind, rows: Math.max(0, t.rows.slice(maps[i]!.headerRow + 1).filter((r) => r.some(Boolean)).length), by: maps[i]!.by })),
      unreadable: [...missing, ...unreadable], problems: this.problems, problemCount: this.problemCount,
      unusedColumns: tables.flatMap((t, i) => { const columns = maps[i]!.kind && !isExportHeads(t.rows[0] ?? []) ? unusedColumns(t, maps[i]!) : []; return columns.length ? [{ table: t.name, columns }] : []; }),
      unknownOwners: [...this.unknownOwners], notes,
    };
  }
}

const AMOUNT_BASIS = '取り込んだ額。税込かは不明';

/** 取り込みを 1 つ進める。 @throws {@link ImportError} 利用者に伝えられる理由で取り込めないとき */
export function runImport(h: ImportHost, row: StoredImport): Promise<CrmImportReport> {
  return new Importer(h, row).run();
}

/**
 * 取り込みを取り消す（第60.19.2節「取り消し」）。足したものを消し、埋めた所を元に戻す。
 * 取り込みの後に、人が直したもの・新しい記録が付いたもの・あとの取り込みでも使ったものは残し、理由を返す。配信の停止は残す。
 *
 * 途中で止まっても、もう一度呼べば続きから進む。
 */
export async function undoImport(h: ImportHost, row: StoredImport): Promise<CrmImportUndoReport> {
  const { store, tenantId } = h;
  const who = { tenantId, userId: row.userId };
  const all = await store.importItems(tenantId);
  const items = all.filter((i) => i.importId === row.id);
  // ほかの取り込みでも使っているもの（古い順で、はじめに使った取り込み）。取り消し済みの取り込みは、覚えが残っていても数えない
  const undone = new Set((await store.listImports(tenantId, 100_000)).filter((m) => m.state === 'undone').map((m) => m.id));
  const elsewhere = new Map<string, CrmImportItem>();
  for (const i of all) if (i.importId !== row.id && !undone.has(i.importId) && !elsewhere.has(i.refId)) elsewhere.set(i.refId, i);
  const out: CrmImportUndoReport = { removed: { company: 0, person: 0, deal: 0, activity: 0 }, restored: 0, kept: [], keptCount: 0 };
  let beat = Date.now();
  const drop = async (list: CrmImportItem[]) => {
    await store.removeImportItems(tenantId, row.id, list);
    if (Date.now() - beat > 60_000) { beat = Date.now(); await store.updateImport(tenantId, row.id, {}); }
  };
  /**
   * 残すものの覚え。ほかの取り込みでも使っているものは、その取り込みが足したことにする
   * （どちらの順で取り消しても、最後の 1 つを取り消したときに消えるように）。
   */
  const left = (i: CrmImportItem): CrmImportItem[] => {
    const heir = elsewhere.get(i.refId);
    return [{ ...i, action: 'matched', before: null, after: null }, ...(heir ? [{ ...heir, action: 'added' as const, before: null, after: i.after || heir.after ? { ...i.after, ...heir.after } : null }] : [])];
  };
  const tell = (i: CrmImportItem, name: string, reason: string, accountId: string | null) => {
    out.keptCount += 1;
    if (out.kept.length < CRM_IMPORT_LIMITS.problems) out.kept.push({ kind: i.kind, name: accountId === null || h.sees(accountId) ? name : '（見せる人が決まっているお客様）', reason });
  };
  const keep = async (i: CrmImportItem, name: string, reason: string, accountId: string | null) => {
    tell(i, name, reason, accountId);
    await store.saveImportItems(tenantId, left(i));
  };
  const LATER = 'あとの取り込みでも使っています';
  /** 覚えた値から、だれかが直したか。 */
  const touched = (now: Values, after: Values | null) => !!after && Object.entries(after).some(([k, v]) => !same(now[k], v));
  const back = (now: Values, i: CrmImportItem): Values => Object.fromEntries(Object.entries(i.before ?? {}).filter(([k]) => same(now[k], i.after?.[k])));

  // 出来事
  const events = items.filter((i) => i.kind === 'activity' && i.action === 'added');
  const free = events.filter((i) => !elsewhere.has(i.refId));
  out.removed.activity = await store.removeEvents(tenantId, free.map((i) => i.refId));
  await drop(free);
  const shared = events.filter((i) => elsewhere.has(i.refId));
  for (const i of shared) tell(i, '出来事', LATER, null);
  await store.saveImportItems(tenantId, shared.flatMap(left));

  // 商談
  const eventsLeft = await store.allEvents(tenantId);
  const dealEvents = new Set(eventsLeft.flatMap((e) => (e.dealId ? [e.dealId] : [])));
  const accountEvents = new Set(eventsLeft.map((e) => e.accountId));
  const followups = (await store.listFollowups(tenantId, { open: false, limit: 100_000 })).filter((f) => f.origin !== 'ai' || f.doneBy === 'person');
  const [dealFollowed, accountFollowed] = [new Set(followups.flatMap((f) => (f.dealId ? [f.dealId] : []))), new Set(followups.map((f) => f.accountId))];
  for (const i of items.filter((x) => x.kind === 'deal' && x.action !== 'matched')) {
    const d = await store.getDeal(tenantId, i.refId);
    if (!d) { await drop([i]); continue; }
    if (i.action === 'filled') {
      const patch = back(d as unknown as Values, i);
      if (Object.keys(patch).length) { await store.updateDeal(tenantId, d.id, patch as DealPatch, 'stage' in patch ? { by: 'event', byId: '', at: h.now().toISOString() } : undefined); out.restored += 1; }
      await drop([i]);
      continue;
    }
    const reason = elsewhere.has(d.id) ? LATER : d.quoteIds.length || d.orderIds.length || d.contractIds.length ? '見積書か受注か契約とつながっています'
      : dealEvents.has(d.id) || dealFollowed.has(d.id) ? '取り込みの後に、出来事かフォローが付きました' : touched(d as unknown as Values, i.after) ? '取り込みの後に直しました' : '';
    if (reason) { await keep(i, d.title, reason, d.accountId); continue; }
    await store.removeDeal(tenantId, d.id);
    out.removed.deal += 1;
    await drop([i]);
  }

  // 連絡先
  const contacts = new Map((h.contacts ? await h.contacts.list(tenantId) : []).map((c) => [c.id, c]));
  for (const i of items.filter((x) => x.kind === 'person' && x.action !== 'matched')) {
    const c = contacts.get(i.refId);
    if (!c || !h.contacts) { await drop([i]); continue; }
    if (i.action === 'filled') {
      const patch = back(c as unknown as Values, i);
      if (Object.keys(patch).length) { await h.contacts.update(who, c.id, patch as Partial<CardFields>); out.restored += 1; }
      await drop([i]);
      continue;
    }
    const reason = elsewhere.has(c.id) ? LATER : c.note || touched(c as unknown as Values, i.after) ? '取り込みの後に直しました'
      : await h.contacts.remove(who, c.id) ? '' : '名刺か問い合わせが付いています';
    if (reason) { await keep(i, c.name, reason, null); continue; }
    await store.erase(tenantId, { events: [], followups: [], relations: [], links: [{ kind: 'contact', refId: c.id }], forget: [] });
    out.removed.person += 1;
    await drop([i]);
  }

  // お客様
  const deals = new Set((await store.listDeals(tenantId, { limit: ALL_DEALS })).map((d) => d.accountId));
  const linked = new Set((await store.allLinks(tenantId)).map((l) => l.accountId));
  const related = new Set((await store.relations(tenantId)).filter((r) => r.source === 'talk' || r.source === 'person').flatMap((r) => [r.accountId, ...(r.otherAccountId ? [r.otherAccountId] : [])]));
  const accounts = new Map((await store.allAccounts(tenantId)).map((a) => [a.id, a]));
  const parents = new Set((await store.foldedAccounts(tenantId)).map((a) => a.mergedInto));
  for (const i of items.filter((x) => x.kind === 'company' && x.action !== 'matched')) {
    const a = accounts.get(i.refId) ?? await store.getAccount(tenantId, i.refId);
    if (!a) { await drop([i]); continue; }
    if (i.action === 'filled') {
      const patch = back(a as unknown as Values, i);
      if (Object.keys(patch).length) {
        await store.updateAccount(tenantId, a.id, { ...patch, ...('ownerId' in patch ? { ownerId: String(patch['ownerId'] ?? ''), ownerByPerson: false } : {}) } as AccountPatch);
        out.restored += 1;
      }
      await drop([i]);
      continue;
    }
    // 主な担当は、見回りが決め直すことがある。人が決めたものだけを、直したとみなす
    const { ownerId: _o, ...values } = i.after ?? {};
    const reason = elsewhere.has(a.id) ? LATER : a.mergedInto || parents.has(a.id) ? 'ほかのお客様とまとめました'
      : accountEvents.has(a.id) || accountFollowed.has(a.id) ? '取り込みの後に、出来事かフォローが付きました' : deals.has(a.id) ? '商談が残っています' : linked.has(a.id) ? '名刺や書類や問い合わせとつながっています'
        : a.audience || a.statusByPerson || related.has(a.id) || touched(a as unknown as Values, values) || (a.ownerByPerson && a.ownerId !== i.after?.['ownerId']) ? '取り込みの後に直しました' : '';
    if (reason) { await keep(i, a.name, reason, a.id); continue; }
    await store.removeAccount(tenantId, a.id);
    out.removed.company += 1;
    await drop([i]);
  }
  await store.updateImport(tenantId, row.id, {});
  return out;
}
