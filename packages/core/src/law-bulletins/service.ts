/**
 * @file 会社への、制度の変更の知らせ（仕様書 第59.6節・第59.12.7節、ADR-0201）。
 *
 * 運営者が「知らせる」を押した文（どの会社にも同じ）から、その会社に関わるものを選び、会社の中で数えられるものを添えて届ける。
 * 選ぶのも数えるのも決まったプログラムで、AI は使わない。どの会社に届いたかは運営に返さない。
 */

import { createHash, randomUUID } from 'node:crypto';
import {
  HR_COMPARTMENT, lawBulletinLive, lawBulletinUrgent, LAW_AREA_LABELS, type LawArea, type LawBulletinPost, type LawFact, type LawGap, type NotificationKind, type TenantSettings, type User,
} from '@m2office/shared';
import { sameBulletin } from '../law-watch/onsite.js';
import type { OfficialPage } from '../law-watch/page.js';
import type { Logger } from '../log/logger.js';
import type { Repository } from '../repository/types.js';
import { BUNDLED_LAW_BULLETINS } from './bundled.js';
import { isHrFact } from './facts.js';
import type { LawNoticeRecord, LawNoticeStore } from './store.js';

/** お知らせの種類。 */
const KIND: NotificationKind = 'law';
/** 届け始める時刻（日本時間）。 */
const FROM_HOUR = 9;
const HR_AREAS: ReadonlySet<LawArea> = new Set<LawArea>(['payroll', 'social', 'yearend', 'labor']);

/** 動かすのに要るもの。 */
export interface LawBulletinDeps {
  repo: Pick<Repository, 'listTenantIds' | 'findTenantById' | 'getTenantSettings' | 'listUsers' | 'listUserCompartments' | 'getUserSettings' | 'createNotification'>;
  store: LawNoticeStore;
  /** 運営者が知らせた文。読めなければ例外（次の回にもう一度読む）。 */
  posts: () => Promise<LawBulletinPost[]>;
  /** `posts` が会社のサーバーの見回りで作ったものか（ローカルの形。第59.13節）。人が確かめていないことを添える。 */
  selfMade?: boolean;
  /** まだ対応していない変更（{@link LawGaps}）。無ければ、画面にも秘書にも出さない。 */
  gaps?: { list(): Promise<LawGap[]> };
  /** 会社の中で数える口（{@link lawFactsFrom}）。 */
  facts: (tenantId: string, fact: LawFact) => Promise<string | null>;
  /** 公式のページを読む口。外に出ない会社（自動テスト・体験）では `null`。 */
  page?: (tenantId: string) => ((url: string, title: string) => Promise<OfficialPage>) | null;
  /** 届けない会社（体験版の会社）。 */
  skip?: (tenantId: string) => boolean;
  /** 本体に入れた知らせ（自動テスト）。 */
  bundled?: LawBulletinPost[];
  logger?: Pick<Logger, 'warn'>;
  now?: () => Date;
}

const jst = (now: Date) => new Date(now.getTime() + 9 * 3_600_000);
const longDay = (d: string) => `${Number(d.slice(0, 4))} 年 ${Number(d.slice(5, 7))} 月 ${Number(d.slice(8, 10))} 日`;
/** Markdown のリンクの題名と住所を壊さないようにする。 */
const linkText = (s: string) => s.replace(/[[\]\n]/g, ' ').trim();
const linkUrl = (s: string) => s.replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/\s/g, '%20');

/**
 * その会社に関わる知らせか。使っている機能と、文に付いた「関わるところ」を比べる。
 */
export function bulletinFits(areas: LawArea[], s: Pick<TenantSettings, 'salesDocs' | 'inventory' | 'expenses' | 'accounting' | 'hr'>): boolean {
  if (areas.length === 0) return true;
  return areas.some((a) => (HR_AREAS.has(a) ? s.hr.enabled : a === 'sales' ? s.salesDocs.enabled : a === 'inventory' ? s.inventory.enabled : a === 'expenses' ? s.expenses.enabled : a === 'accounting' ? s.accounting.enabled : true));
}

/** 今月の、まとめを届け始める時（最初の月曜の朝 9 時、日本時間）。 */
export function monthlySlot(now: Date): Date {
  const d = jst(now);
  const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).getUTCDay();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1 + ((8 - first) % 7), FROM_HOUR) - 9 * 3_600_000);
}

/** 会社のサーバーの見回りで作った知らせに付ける断り。 */
const BY_AI_NOTE = 'この知らせは、会社のサーバーの AI が作り、人は確かめていません。公式のページで確かめてください。';

/** 知らせ 1 つを、本人に見せる文（Markdown）にする。 @param counted 「この会社では」に並べる文 */
export function bulletinBody(p: LawBulletinPost, counted: string[]): string {
  const period = p.from ? `${longDay(p.from)}から${p.to ? `、${longDay(p.to)}まで` : ''}` : p.to ? `${longDay(p.to)}まで` : '';
  return [
    `### ${p.title}`, p.what,
    period ? `**いつから**: ${period}` : '',
    p.boundaryOn ? `**境の日**: ${longDay(p.boundaryOn)}` : '',
    counted.length ? `**この会社では**: ${counted.join('')}` : '',
    p.todo ? `**確かめてください**: ${p.todo}` : '',
    p.ours ? `**M2Office では**: ${p.ours}` : '',
    p.byAi ? BY_AI_NOTE : '',
    `出典: [${linkText(p.source.title)}](${linkUrl(p.source.url)})（${longDay(p.source.checkedOn)}に確認）`,
  ].filter(Boolean).join('\n\n');
}

/** 1 回の見回りの、会社 1 つ分。 */
interface Recipient { user: User; hr: boolean }

/** 会社への、制度の変更の知らせ。 */
export class LawBulletinService {
  /** 会社ごとに、見終えた日と、そのときの知らせの並び。新しい知らせが出たら、その日のうちにもう一度見る。 */
  private readonly looked = new Map<string, string>();

  constructor(private readonly deps: LawBulletinDeps) {}

  private now() { return this.deps.now?.() ?? new Date(); }

  /** 本体に入れた知らせと、運営者が知らせたものを 1 つに並べる。同じものは、運営の側の今の様子（取り下げを含む）を使う。 */
  async all(): Promise<LawBulletinPost[]> {
    const read = await this.deps.posts();
    const all = this.deps.bundled ?? BUNDLED_LAW_BULLETINS;
    // 自分で見つけたものが更新でも届いたら、人が確かめた文に替える。番号は変えない（もう 1 度は知らせず、取り下げなら取り消しが届く）
    const pair = (p: LawBulletinPost) => { const hit = all.filter((b) => sameBulletin(b, p)); return hit.length === 1 && read.filter((x) => sameBulletin(x, p)).length === 1 ? hit[0]! : null; };
    const used = new Set<string>();
    const live = !this.deps.selfMade ? read : read.map((p): LawBulletinPost => { const b = pair(p); if (b) used.add(b.id); return b ? { ...b, id: p.id } : { ...p, byAi: true }; });
    const ids = new Set([...live.map((p) => p.id), ...used]);
    return [...all.filter((p) => !ids.has(p.id)), ...live].sort((a, b) => a.sentAt.localeCompare(b.sentAt));
  }

  /** 見回る（ワーカーが 10 分ごとに呼ぶ）。朝 9 時より前は何もしない。 @returns 知らせた会社の数 */
  async tick(now: Date = this.now()): Promise<{ notified: number }> {
    if (jst(now).getUTCHours() < FROM_HOUR) return { notified: 0 };
    const posts = await this.all();
    if (posts.length === 0) return { notified: 0 };
    const today = jst(now).toISOString().slice(0, 10);
    const mark = `${today} ${createHash('sha256').update(JSON.stringify(posts.map((p) => [p.id, p.withdrawn]))).digest('hex').slice(0, 16)}`;
    let notified = 0;
    for (const tenantId of await this.deps.repo.listTenantIds()) {
      if (this.looked.get(tenantId) === mark || this.deps.skip?.(tenantId)) continue;
      try {
        if (await this.look(tenantId, posts, today, now)) notified += 1;
        this.looked.set(tenantId, mark);
      } catch (err) {
        this.deps.logger?.warn('law-bulletins: 制度の変更を会社に知らせられませんでした（次の回にもう一度知らせます）', { tenantId, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return { notified };
  }

  private async look(tenantId: string, posts: LawBulletinPost[], today: string, now: Date): Promise<boolean> {
    const { store, repo } = this.deps;
    const tenant = await repo.findTenantById(tenantId);
    if (!tenant || (tenant.status !== 'trial' && tenant.status !== 'active')) return false;
    const settings = await repo.getTenantSettings(tenantId);
    const told = new Map((await store.list(tenantId)).map((r) => [r.bulletinId, r]));
    const at = now.toISOString();
    const slot = monthlySlot(now);
    const urgent: { p: LawBulletinPost; r: LawNoticeRecord }[] = [];
    const monthly: typeof urgent = [];
    const withdrawn: typeof urgent = [];
    for (const p of posts) {
      const r = told.get(p.id);
      if (p.withdrawn !== null) {
        if (r && !r.correctedAt) withdrawn.push({ p, r: { ...r, correctedAt: at } });
        continue;
      }
      if (!lawBulletinLive(p, today) || !bulletinFits(p.areas, settings)) continue;
      const soon = lawBulletinUrgent(p, today);
      if (!r && soon) urgent.push({ p, r: { bulletinId: p.id, toldAt: at, remindedAt: at, correctedAt: null } });
      // まとめで届けたもののうち、確かめてほしいことがあるものは、近づいたら 1 度だけもう一度
      else if (r && soon && !r.remindedAt && p.todo) urgent.push({ p, r: { ...r, remindedAt: at } });
      else if (!r && now >= slot && Date.parse(p.sentAt) <= slot.getTime()) monthly.push({ p, r: { bulletinId: p.id, toldAt: at, remindedAt: null, correctedAt: null } });
    }
    if (urgent.length + monthly.length + withdrawn.length === 0) return false;
    const people = await this.people(tenantId);
    const month = jst(now);
    let sent = false;
    for (const [list, title, body] of [
      [withdrawn, (ps: LawBulletinPost[]) => (ps.length === 1 ? `取り消し: ${ps[0]!.title}` : `制度の変更の知らせ ${ps.length} 件を取り消します`),
        async (p: LawBulletinPost) => `「${p.title}」の知らせを取り消します。\n\n**わけ**: ${p.withdrawn}`],
      [urgent, (ps: LawBulletinPost[]) => (ps.length === 1 ? ps[0]!.title : `近く変わる制度が ${ps.length} 件あります`), (p: LawBulletinPost, hr: boolean) => this.bodyOf(tenantId, p, hr)],
      [monthly, (ps: LawBulletinPost[]) => (ps.length === 1 ? ps[0]!.title : `制度の変更のまとめ（${month.getUTCFullYear()} 年 ${month.getUTCMonth() + 1} 月・${ps.length} 件）`), (p: LawBulletinPost, hr: boolean) => this.bodyOf(tenantId, p, hr)],
    ] as const) {
      if (list.length === 0) continue;
      for (const { user, hr } of people) {
        const mine = list.map((x) => x.p).filter((p) => this.concerns(p, settings, user, hr)).sort((a, b) => (a.from ?? '9').localeCompare(b.from ?? '9'));
        if (mine.length === 0) continue;
        const prefs = await repo.getUserSettings(tenantId, user.id).catch(() => null);
        if (prefs?.notifications.kinds.law === false) continue;
        const parts: string[] = [];
        for (const p of mine) parts.push(await body(p, hr));
        await repo.createNotification({ id: randomUUID(), tenantId, userId: user.id, kind: KIND, title: title(mine), body: parts.join('\n\n'), runId: null, readAt: null, createdAt: at });
        sent = true;
      }
      for (const x of list) await store.save(tenantId, x.r);
    }
    return sent;
  }

  /** 働いている利用者と、人事区画に入っているか。 */
  private async people(tenantId: string): Promise<Recipient[]> {
    const out: Recipient[] = [];
    for (const user of await this.deps.repo.listUsers(tenantId)) {
      if (user.status === 'active') out.push({ user, hr: (await this.deps.repo.listUserCompartments(tenantId, user.id)).includes(HR_COMPARTMENT) });
    }
    return out;
  }

  /** その人が受け取る相手か（管理者・会計と経費の担当・人事区画の人。Q-552）。 */
  private concerns(p: Pick<LawBulletinPost, 'areas'>, s: TenantSettings, user: User, hr: boolean): boolean {
    if (user.roles.includes('admin')) return true;
    const money = p.areas.some((a) => a === 'sales' || a === 'inventory' || a === 'expenses' || a === 'accounting');
    return (money && s.accounting.enabled && s.accounting.officerUserIds.includes(user.id)) || (p.areas.includes('expenses') && s.expenses.enabled && s.expenses.officerUserIds.includes(user.id))
      || (hr && s.hr.enabled && p.areas.some((a) => HR_AREAS.has(a)));
  }

  private async bodyOf(tenantId: string, p: LawBulletinPost, hr: boolean): Promise<string> {
    return bulletinBody(p, await this.counted(tenantId, p, hr));
  }

  /** 会社の中で数えたもの。数えられなければ、その分だけ省く（知らせは届ける）。 */
  private async counted(tenantId: string, p: LawBulletinPost, hr: boolean): Promise<string[]> {
    const out: string[] = [];
    for (const f of p.facts) {
      if (isHrFact(f) && !hr) continue;
      const text = await this.deps.facts(tenantId, f).catch((err: unknown) => {
        this.deps.logger?.warn('law-bulletins: 会社の数を数えられませんでした', { tenantId, fact: f, error: err instanceof Error ? err.message : String(err) });
        return null;
      });
      if (text) out.push(text);
    }
    return out;
  }

  // ───────────────────────── 秘書から ─────────────────────────

  /**
   * その会社に関わる知らせ（新しい順）。取り下げたものと、古いものは出さない。
   *
   * @remarks 知らせの文は公の制度の話なので、会社のだれにでも答える。会社の数は、受け取る相手にだけ添える
   */
  async forUser(tenantId: string, userId: string): Promise<{ post: LawBulletinPost; areas: string[]; counted: string[] }[]> {
    const { repo } = this.deps;
    const today = jst(this.now()).toISOString().slice(0, 10);
    const [settings, users] = [await repo.getTenantSettings(tenantId), await repo.listUsers(tenantId)];
    const user = users.find((u) => u.id === userId && u.status === 'active');
    if (!user) return [];
    const hr = (await repo.listUserCompartments(tenantId, userId)).includes(HR_COMPARTMENT);
    const list = (await this.all()).filter((p) => p.withdrawn === null && lawBulletinLive(p, today) && bulletinFits(p.areas, settings)).reverse();
    return Promise.all(list.map(async (post) => ({ post, areas: post.areas.map((a) => LAW_AREA_LABELS[a]), counted: this.concerns(post, settings, user, hr) ? await this.counted(tenantId, post, hr) : [] })));
  }

  /** その会社が使っている機能に関わる、まだ対応していない変更（第59.7.1節）。公の制度のことなので、会社のだれにでも見せる。 */
  async gaps(tenantId: string): Promise<LawGap[]> {
    const list = (await this.deps.gaps?.list()) ?? [];
    if (list.length === 0) return [];
    const settings = await this.deps.repo.getTenantSettings(tenantId);
    return list.filter((g) => bulletinFits(g.areas, settings));
  }

  /** 知らせに付いた公式のページを読む。読む先は、運営者が確かめた住所だけ。 @returns 読めなければ、そのわけ */
  async read(tenantId: string, post: LawBulletinPost): Promise<OfficialPage | { error: string }> {
    const open = this.deps.page?.(tenantId);
    if (!open) return { error: '公式のページを読めない環境です' };
    try { return await open(post.source.url, post.source.title); } catch (err) { return { error: err instanceof Error ? err.message : String(err) }; }
  }
}
