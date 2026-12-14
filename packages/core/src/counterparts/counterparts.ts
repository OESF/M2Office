/**
 * @file 知っている相手（仕様書 第53.5節、Q-440。第 0.663.0 版）。
 *
 * 会社と関わりのある社外の相手を、会社の記録から 1 日 1 回集める。人に一覧を作らせない（ADR-0028）。
 *
 * - 集める元: 会社で共有の名刺のメールアドレス・販売の書類の相手のメールアドレス・こちらから返事を送った問い合わせの相手・
 *   契約の相手の会社（会社で共有の名刺でメールのドメインが分かるもの。会社のドメインで持つ）
 * - 相手の種類は集めた記録から推す（契約がある→取引先、販売の書類・返事をした問い合わせ→お客様、名刺だけ→その他）
 * - 人は秘書に頼んで直す。人が直したものは、集め直しで上書きしない
 * - 自分の会社のドメインと、フリーメール・携帯電話のドメインは、会社のドメインで持たない
 *
 * メールの窓口（第54.5.3節）が、社外の人のメールを業務に渡すときに、差出人がどの相手かを添えるのに使う。
 */

import { randomUUID } from 'node:crypto';
import type { Repository } from '../repository/types.js';

/** 相手の種類。 */
export type CounterpartRelation = 'partner' | 'customer' | 'supplier' | 'advisor' | 'other';

/** 相手の種類の表示（取引先・お客様・仕入先・顧問・その他）。 */
export const COUNTERPART_RELATION_LABELS: Record<CounterpartRelation, string> = {
  partner: '取引先', customer: 'お客様', supplier: '仕入先', advisor: '顧問', other: 'その他',
};

/** 集めた元。`manual` は人が秘書に頼んで足したもの。 */
export type CounterpartSource = 'cards' | 'sales' | 'inquiries' | 'contracts' | 'manual';

/** 知っている相手 1 つ。 */
export interface Counterpart {
  /** アドレスで持つか、会社のドメインで持つか。 */
  match: 'address' | 'domain';
  /** 小文字のメールアドレスか、ドメイン。 */
  value: string;
  /** 人の名前（ドメインで持つときは空）。 */
  name: string;
  company: string;
  relation: CounterpartRelation;
  sources: CounterpartSource[];
  /** `excluded` は人が「もう取引していない」などと外したもの。 */
  status: 'active' | 'excluded';
  /** 人が直したなら、その人の ID。集め直しで上書きしない。 */
  correctedBy: string | null;
  updatedAt: string;
}

/** 集める元の 1 人。 */
export interface CounterpartSeed {
  email: string;
  name: string;
  company: string;
}

/** 集める元（会社の記録の読み口）。使っていない業務は省いてよい。 */
export interface CounterpartSources {
  /** 会社で共有の名刺の連絡先。 */
  contacts?(tenantId: string): Promise<CounterpartSeed[]>;
  /** 販売の書類の相手。 */
  salesParties?(tenantId: string): Promise<CounterpartSeed[]>;
  /** こちらから返事を送った問い合わせの相手。 */
  repliedInquiries?(tenantId: string): Promise<CounterpartSeed[]>;
  /** 契約の相手の会社の名前。 */
  contractParties?(tenantId: string): Promise<string[]>;
}

/** 知っている相手の置き場。 */
export interface CounterpartStore {
  list(tenantId: string): Promise<Counterpart[]>;
  /** 差出人のアドレスか、そのドメインで持つ相手（外したものも返す）。アドレスで持つものを先に返す。 */
  find(tenantId: string, address: string, domain: string): Promise<Counterpart[]>;
  /** まとめて書き、まとめて消す（1 つのトランザクション）。 */
  save(tenantId: string, put: readonly Counterpart[], remove: readonly Pick<Counterpart, 'match' | 'value'>[]): Promise<void>;
}

/**
 * 会社のドメインで持たないドメイン（フリーメール・携帯電話）。ここに無いフリーメールは、契約の相手として会社のドメインに
 * なることがあるが、その場合も人が秘書に頼んで外せる。
 */
export const PERSONAL_MAIL_DOMAINS: readonly string[] = [
  'gmail.com', 'googlemail.com', 'yahoo.co.jp', 'ymail.ne.jp', 'yahoo.com', 'icloud.com', 'me.com', 'mac.com',
  'outlook.com', 'outlook.jp', 'hotmail.com', 'hotmail.co.jp', 'live.jp', 'live.com', 'msn.com', 'aol.com', 'proton.me', 'protonmail.com',
  'docomo.ne.jp', 'ezweb.ne.jp', 'au.com', 'softbank.ne.jp', 'i.softbank.jp', 'ymobile.ne.jp', 'rakuten.jp', 'nifty.com', 'biglobe.ne.jp',
  'so-net.ne.jp', 'ocn.ne.jp', 'excite.co.jp', 'goo.jp', 'mail.goo.ne.jp',
];

// ドメインの区切りを 1 通りに読む書き方にする（長い入力で時間を食わないように）
const EMAIL = /^[^\s@]+@([^\s@.]+(?:\.[^\s@.]+)+)$/;
const domainOf = (email: string): string => EMAIL.exec(email.trim().toLowerCase())?.[1] ?? '';

/** 会社の名前を比べる形（法人格と空白を除く）。 */
const companyKey = (name: string): string =>
  name.normalize('NFKC').replace(/株式会社|有限会社|合同会社|合資会社|合名会社|一般社団法人|一般財団法人|\(株\)|（株）|\(有\)|（有）|御中|様|[\s　]/g, '').toLowerCase();

/** 記録から推す相手の種類。 */
function relationOf(sources: readonly CounterpartSource[], partnerDomain: boolean): CounterpartRelation {
  if (sources.includes('contracts') || partnerDomain) return 'partner';
  if (sources.includes('sales') || sources.includes('inquiries')) return 'customer';
  return 'other';
}

/**
 * 会社の記録から知っている相手を作る（人が直したものと合わせる前の形）。
 *
 * @param ownDomains 自分の会社のドメイン（会社の利用者のメールのドメイン）。この相手は作らない
 * @param personalDomains 会社のドメインで持たないドメイン（既定は {@link PERSONAL_MAIL_DOMAINS}）
 */
export function gatherCounterparts(
  seeds: { contacts: CounterpartSeed[]; sales: CounterpartSeed[]; inquiries: CounterpartSeed[]; contracts: string[] },
  ownDomains: readonly string[], now: Date = new Date(), personalDomains: readonly string[] = PERSONAL_MAIL_DOMAINS,
): Counterpart[] {
  const own = new Set(ownDomains.map((d) => d.toLowerCase()));
  const byAddress = new Map<string, Counterpart>();
  const add = (s: CounterpartSeed, source: CounterpartSource) => {
    const email = s.email.trim().toLowerCase();
    const domain = domainOf(email);
    if (!domain || own.has(domain)) return;
    const c = byAddress.get(email);
    if (c) {
      if (!c.sources.includes(source)) c.sources.push(source);
      c.name ||= s.name.trim();
      c.company ||= s.company.trim();
      return;
    }
    byAddress.set(email, {
      match: 'address', value: email, name: s.name.trim(), company: s.company.trim(), relation: 'other', sources: [source],
      status: 'active', correctedBy: null, updatedAt: now.toISOString(),
    });
  };
  for (const s of seeds.contacts) add(s, 'cards');
  for (const s of seeds.sales) add(s, 'sales');
  for (const s of seeds.inquiries) add(s, 'inquiries');

  // 契約の相手の会社は、会社で共有の名刺のうち同じ会社の人のメールのドメインで持つ
  const byDomain = new Map<string, Counterpart>();
  const contractKeys = new Map(seeds.contracts.map((p) => [companyKey(p), p.trim()] as const).filter(([k]) => k.length > 0));
  for (const s of seeds.contacts) {
    const party = contractKeys.get(companyKey(s.company));
    const domain = domainOf(s.email);
    if (!party || !domain || own.has(domain) || personalDomains.includes(domain) || byDomain.has(domain)) continue;
    byDomain.set(domain, {
      match: 'domain', value: domain, name: '', company: party, relation: 'partner', sources: ['contracts'],
      status: 'active', correctedBy: null, updatedAt: now.toISOString(),
    });
  }
  for (const c of byAddress.values()) c.relation = relationOf(c.sources, byDomain.has(domainOf(c.value)));
  return [...byAddress.values(), ...byDomain.values()];
}

/** 知っている相手の扱い。 */
export class CounterpartService {
  /**
   * @param deps.personalDomains 会社のドメインで持たないドメイン。省けば {@link PERSONAL_MAIL_DOMAINS}（テストで見本のドメインに差し替える）
   */
  constructor(private readonly deps: { store: CounterpartStore; repo: Repository; sources: CounterpartSources; personalDomains?: readonly string[] }) {}

  private get personal(): readonly string[] {
    return this.deps.personalDomains ?? PERSONAL_MAIL_DOMAINS;
  }

  /**
   * 会社の記録から集め直す（ワーカーが会社ごとに 1 日 1 回呼ぶ）。人が直したものは上書きせず、
   * 集めた元が無くなった相手は、人が直したものを除いて外す。
   *
   * @returns 足した・変えた・消した数
   */
  async refresh(tenantId: string, now: Date = new Date()): Promise<{ added: number; changed: number; removed: number }> {
    const { sources, store, repo } = this.deps;
    const safe = async <T>(f: ((t: string) => Promise<T[]>) | undefined): Promise<T[]> => (f ? await f(tenantId).catch(() => []) : []);
    const [contacts, sales, inquiries, contracts, users] = await Promise.all([
      safe(sources.contacts?.bind(sources)), safe(sources.salesParties?.bind(sources)), safe(sources.repliedInquiries?.bind(sources)),
      safe(sources.contractParties?.bind(sources)), repo.listUsers(tenantId),
    ]);
    const ownDomains = [...new Set(users.map((u) => domainOf(u.email)).filter(Boolean))];
    const gathered = gatherCounterparts({ contacts, sales, inquiries, contracts }, ownDomains, now, this.personal);
    const current = await store.list(tenantId);
    const keyOf = (c: Pick<Counterpart, 'match' | 'value'>) => `${c.match}:${c.value}`;
    const before = new Map(current.map((c) => [keyOf(c), c] as const));
    const put: Counterpart[] = [];
    let added = 0;
    let changed = 0;
    for (const g of gathered) {
      const old = before.get(keyOf(g));
      if (!old) {
        put.push(g);
        added++;
        continue;
      }
      // 人が直したものは、種類と外したことを残し、集めた元と名前だけをそろえる
      const next: Counterpart = old.correctedBy
        ? { ...old, sources: [...new Set([...g.sources, ...old.sources.filter((s) => s === 'manual')])], name: old.name || g.name, company: old.company || g.company }
        : { ...g };
      if (JSON.stringify({ ...next, updatedAt: '' }) !== JSON.stringify({ ...old, updatedAt: '' })) {
        put.push({ ...next, updatedAt: now.toISOString() });
        changed++;
      }
    }
    const keep = new Set(gathered.map(keyOf));
    const remove = current.filter((c) => !keep.has(keyOf(c)) && !c.correctedBy);
    if (put.length > 0 || remove.length > 0) await store.save(tenantId, put, remove);
    return { added, changed, removed: remove.length };
  }

  /**
   * 差出人がどの知っている相手か。アドレスで持つものを先に見て、無ければ会社のドメインで持つものを見る。
   * 外したもの・見つからないものは `null`（知らない相手）。
   */
  async of(tenantId: string, email: string): Promise<Counterpart | null> {
    const address = email.trim().toLowerCase();
    const domain = domainOf(address);
    if (!domain) return null;
    const found = await this.deps.store.find(tenantId, address, domain);
    const hit = found.find((c) => c.match === 'address' && c.value === address) ?? found.find((c) => c.match === 'domain' && c.value === domain);
    return hit && hit.status === 'active' ? hit : null;
  }

  /** 一覧（種類の順）。 */
  async list(tenantId: string): Promise<Counterpart[]> {
    const order: CounterpartRelation[] = ['partner', 'customer', 'supplier', 'advisor', 'other'];
    return (await this.deps.store.list(tenantId)).sort((a, b) =>
      (a.status === b.status ? 0 : a.status === 'active' ? -1 : 1) || order.indexOf(a.relation) - order.indexOf(b.relation)
      || a.company.localeCompare(b.company, 'ja') || a.value.localeCompare(b.value));
  }

  /**
   * 人が直す（「〇〇さんは顧問です」「△△社はもう取引していない」）。
   *
   * @param target メールアドレス・ドメイン・名前・会社の名前のどれか
   * @param change 種類を変える・外す（`exclude: true`）・戻す（`exclude: false`）
   * @returns 直した相手。決まらなければ理由と候補
   * @remarks メールアドレスかドメインで指し、まだ知っている相手でなければ、人が足した相手として作る（集め直しで消さない）
   */
  async correct(
    tenantId: string, userId: string, target: string, change: { relation?: CounterpartRelation; exclude?: boolean; name?: string; company?: string },
    now: Date = new Date(),
  ): Promise<{ ok: true; counterparts: Counterpart[] } | { ok: false; reason: string; candidates?: string[] }> {
    if (change.relation === undefined && change.exclude === undefined) return { ok: false, reason: '何を直すかが分かりません（種類か、外すか）' };
    const q = target.trim().toLowerCase();
    if (!q) return { ok: false, reason: 'どの相手かが分かりません' };
    const all = await this.deps.store.list(tenantId);
    let hits = all.filter((c) => c.value === q || c.value === q.replace(/^@/, ''));
    if (hits.length === 0) {
      const words = companyKey(target);
      hits = all.filter((c) => (words && companyKey(c.company) === words) || (c.name && c.name.replace(/[\s　]/g, '') === target.replace(/[\s　]/g, '').replace(/(さん|様|さま)$/, '')));
    }
    if (hits.length === 0) {
      const isEmail = EMAIL.test(q);
      const isDomain = !isEmail && /^@?[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(q);
      if (!isEmail && !isDomain) return { ok: false, reason: 'その相手は知っている相手にありません。メールアドレスかドメインで指してください' };
      const value = q.replace(/^@/, '');
      if (isDomain && this.personal.includes(value)) return { ok: false, reason: `${value} はフリーメールのドメインなので、会社として持てません。メールアドレスで指してください` };
      hits = [{
        match: isEmail ? 'address' : 'domain', value, name: change.name ?? '', company: change.company ?? '', relation: 'other', sources: ['manual'],
        status: 'active', correctedBy: userId, updatedAt: now.toISOString(),
      }];
    }
    // 会社の名前で指すと、同じ会社の人とドメインをまとめて直す。多すぎるときは絞ってもらう
    if (hits.length > 20) return { ok: false, reason: '当たる相手が多すぎます', candidates: hits.slice(0, 10).map((c) => c.value) };
    const updated = hits.map((c) => ({
      ...c,
      ...(change.relation ? { relation: change.relation } : {}),
      ...(change.exclude !== undefined ? { status: change.exclude ? 'excluded' as const : 'active' as const } : {}),
      ...(change.name ? { name: change.name } : {}),
      ...(change.company ? { company: change.company } : {}),
      correctedBy: userId, updatedAt: now.toISOString(),
    }));
    await this.deps.store.save(tenantId, updated, []);
    await this.deps.repo.appendAudit({
      id: randomUUID(), tenantId, actorType: 'user', actorId: userId, action: 'counterpart.correct', targetType: 'counterpart',
      // 監査ログには相手のアドレスと名前を残さない（問い合わせの記録と同じ）
      targetId: 'counterparts', detail: { count: updated.length, matches: updated.map((c) => c.match), relation: change.relation ?? null, exclude: change.exclude ?? null },
      occurredAt: now.toISOString(),
    }).catch(() => undefined);
    return { ok: true, counterparts: updated };
  }
}
