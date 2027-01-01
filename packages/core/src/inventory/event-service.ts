/**
 * @file 会社の行事を入れる・直す・終わった後に実際を残す処理（仕様書 第29.25.4節、ADR-0241）。
 *
 * 行事の元は、承認したお知らせ（期間のあるもの）と、秘書に話したものの 2 つ。**人に一覧を作らせない**（ADR-0028）。
 * 見回り（{@link InventoryEvents.sweep}）が、お知らせから行事を入れ、関わる品目を選び、終わった行事の実際の倍率を記録から計算する。
 * 前の同じ行事があれば、見立ての倍率もその記録から計算する。個人の予定やカレンダーからは探さない。
 */

import { randomUUID } from 'node:crypto';
import type { Repository } from '../repository/types.js';
import type { LlmProvider } from '../llm/provider.js';
import { silentLogger, type Logger } from '../log/logger.js';
import { dateIn } from '../cards/service.js';
import { isClosure } from '../announcements/service.js';
import type { StoredAnnouncement } from '../announcements/store.js';
import type { InventoryService } from './service.js';
import type { EventRecord } from './store.js';
import { addDays, EVENT_KEEP_DAYS, eventItem, isCounted, isLive, measureEvent } from './events.js';
import { canRead, pickEventItems, readEvent, type KnownEvent } from './event-read.js';

/** お知らせから入れる行事を、さかのぼる日数（去年の同じ時期を含む）。 */
const SYNC_DAYS = 430;
/** 品目を選べなかったときに、次に試すまでの時間（30 分から倍にし、1 日まで）。 */
const retryAfter = (tries: number) => Math.min(24 * 3_600_000, 30 * 60_000 * 2 ** Math.max(0, tries - 1));
/** 1 度の見回りで推論に読ませる行事の数（初めて使う会社で、去年からのお知らせを少しずつ読む）。 */
const JUDGE_BATCH = 10;
/** 秘書に話せる行事の長さの上限（日）。 */
const EVENT_MAX_DAYS = 366;

/** 行事の処理に要るもの。 */
export interface InventoryEventsDeps {
  service: InventoryService;
  repo: Repository;
  llm?: (tenantId: string) => Promise<LlmProvider | null>;
  /** 承認したお知らせと、予約を取り消したお知らせのうち、期間のあるもの。無ければ、お知らせからは入れない。 */
  announcements?: { withPeriod(tenantId: string, since: string): Promise<StoredAnnouncement[]> };
  logger?: Logger;
}

/** 名前で行事を探した結果。 */
export type EventFound = { event: EventRecord } | {
  /** 名前の合う行事がいくつもあれば、その行事。1 つも無ければ、この先の行事。 */
  candidates: EventRecord[];
  /** 名前の合う行事があったか。 */
  matched: boolean;
};

const fold = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\s「」『』・]/g, '');
const validDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`));

/**
 * 会社の行事。
 *
 * @remarks テナント境界: どの処理も会社の ID で絞った置き場だけを読む（不変則 I-2）。
 * 呼ぶ前に、利用者が在庫管理を使えるかを確かめること（行事の名前と期間は、在庫管理を使える人に見える）
 */
export class InventoryEvents {
  private readonly log: Logger;

  constructor(private readonly deps: InventoryEventsDeps) {
    this.log = deps.logger ?? silentLogger;
  }

  private get store() { return this.deps.service.store; }

  private async on(tenantId: string): Promise<boolean> {
    const s = (await this.deps.repo.getTenantSettings(tenantId)).inventory;
    return s.enabled && s.features.forecast !== false;
  }

  /**
   * 1 社の行事を見直す。お知らせから入れる → 関わる品目を選ぶ → 終わった行事の実際を残す。
   *
   * @returns 変えた行事の数
   */
  async sweep(tenantId: string, now: Date = new Date()): Promise<number> {
    if (!(await this.on(tenantId))) return 0;
    const today = dateIn('Asia/Tokyo', now);
    let changed = await this.sync(tenantId, today, now);
    const llm = (await this.deps.llm?.(tenantId).catch(() => null)) ?? null;
    // 始まりの早い順に見る（前の行事の実際が出てから、次の行事を見立てるため）
    let events = await this.store.listEvents(tenantId, addDays(today, -EVENT_KEEP_DAYS));
    let read = 0;
    for (const id of events.map((x) => x.id)) {
      let e = events.find((x) => x.id === id);
      const before = changed;
      if (!e || !isLive(e)) continue;
      const wait = e.triedAt ? now.getTime() - Date.parse(e.triedAt) < retryAfter(e.judgeTries) : false;
      if (!e.judgedAt && canRead(llm) && !wait && read < JUDGE_BATCH) {
        e = await this.judge(tenantId, llm, e, events, now);
        read++;
        changed++;
      }
      if (e.kind === 'event' && isLive(e) && e.judgedAt && !e.measuredAt && e.endDate < today) {
        await this.measure(tenantId, e, events, now);
        changed++;
      }
      if (changed > before) events = await this.store.listEvents(tenantId, addDays(today, -EVENT_KEEP_DAYS));
    }
    return changed;
  }

  /** 全社の行事を見直す（ワーカーが呼ぶ）。1 社の失敗はほかの会社を止めない。 */
  async sweepAll(now: Date = new Date()): Promise<number> {
    let n = 0;
    for (const tenantId of await this.deps.repo.listTenantIds()) {
      n += await this.sweep(tenantId, now).catch((err) => { this.log.warn('会社の行事を見直せませんでした', { tenantId, error: String(err) }); return 0; });
    }
    return n;
  }

  /** 承認したお知らせを行事に入れ、予約を取り消したお知らせの行事を外す。 */
  private async sync(tenantId: string, today: string, now: Date): Promise<number> {
    const list = (await this.deps.announcements?.withPeriod(tenantId, addDays(today, -SYNC_DAYS))) ?? [];
    if (list.length === 0) return 0;
    const known = new Map((await this.store.listEvents(tenantId, addDays(today, -EVENT_KEEP_DAYS))).map((e) => [e.announcementId, e]));
    let n = 0;
    for (const a of list) {
      const old = known.get(a.id);
      if (a.status === 'cancelled') {
        // 人が「やる」と決め直した行事は、そのままにする
        if (old && old.status === 'active' && !old.statusBy) { await this.save(tenantId, { ...old, status: 'cancelled' }); n++; }
        continue;
      }
      if (old) continue;
      const closed = isClosure({ title: a.title, body: '' });
      // 始まりの無い知らせ（「31 日まで全品 1 割引」）は、出した日から。終わりの無い知らせは、続けて変わることなので行事にしない（休業の 1 日だけは除く）
      const from = a.startDate ?? dateIn('Asia/Tokyo', new Date(a.publishAt ?? a.publishedAt ?? a.createdAt));
      const end = a.endDate ?? (closed ? a.startDate : null);
      if (!end) continue;
      if (await this.save(tenantId, this.blank({
        name: a.title.slice(0, 100), detail: a.body.slice(0, 10_000), startDate: from <= end ? from : end, endDate: end, kind: closed ? 'closure' : 'event', source: 'announcement', announcementId: a.id, createdBy: 'system',
      }, now))) n++;
    }
    return n;
  }

  private blank(e: Pick<EventRecord, 'name' | 'detail' | 'startDate' | 'endDate' | 'kind' | 'source' | 'announcementId' | 'createdBy'>, now: Date): Omit<EventRecord, 'items'> {
    return { ...e, id: `iev-${randomUUID()}`, periodBy: null, status: 'active', statusBy: null, sameAs: null, judgedAt: null, judgeTries: 0, triedAt: null, measuredAt: null, createdAt: now.toISOString() };
  }

  private save(tenantId: string, e: Omit<EventRecord, 'items'> & { items?: unknown }): Promise<boolean> {
    const { items: _i, ...rest } = e;
    return this.store.saveEvent(tenantId, rest as Omit<EventRecord, 'items'>);
  }

  /** 行事を読み、前の同じ行事と、関わる品目を決める。うまく読めなければ、あとで試す。 */
  private async judge(tenantId: string, llm: LlmProvider, e: EventRecord, events: EventRecord[], now: Date): Promise<EventRecord> {
    const today = dateIn('Asia/Tokyo', now);
    const at = now.toISOString();
    const failed = async () => { const x = { ...e, judgeTries: e.judgeTries + 1, triedAt: at }; await this.save(tenantId, x); return x; };
    try {
      const others = events.filter((x) => x.id !== e.id && isLive(x) && x.kind === 'event');
      const known = (x: EventRecord): KnownEvent => ({ id: x.id, name: x.name, startDate: x.startDate, endDate: x.endDate });
      const past = others.filter((x) => x.endDate < e.startDate && x.endDate < today).slice(-60).map(known);
      // 先に入った行事か、もう読み終えた行事だけを見る（互いに相手を同じ回とみなして、両方が消えないようにする）
      const current = others.filter((x) => x.startDate <= e.endDate && x.endDate >= e.startDate && (x.judgedAt !== null || x.createdAt < e.createdAt)).map(known);
      const r = await readEvent(llm, e, past, current, today);
      if (!r) return await failed();
      // 秘書に話したものは、行事か休業か・名前・期間を、話したとおりにする
      const told = e.source === 'secretary';
      let next: EventRecord = { ...e, sameAs: r.sameAs, judgedAt: at, triedAt: at, ...(told ? {} : { kind: r.kind, name: r.name, ...(e.periodBy ? {} : { startDate: r.startDate, endDate: r.endDate }) }) };
      // 同じ回の行事がもう入っていれば、後から入れたほうを使わない（2 回見込まない）
      if (r.duplicateOf && next.kind === 'event') next = { ...next, kind: 'none', sameAs: r.duplicateOf };
      if (next.kind !== 'event') {
        await this.store.judgeEventItems(tenantId, e.id, []);
        await this.save(tenantId, next);
        return next;
      }
      const items = await this.store.listItems(tenantId);
      const prev = events.find((x) => x.id === r.sameAs);
      const measured = prev ? await measureEvent(this.store, tenantId, prev, events, items, await this.deps.service.openDayOf(tenantId)) : new Map<string, number>();
      const picked = await pickEventItems(llm, next, items, measured, today);
      if (!picked) return await failed();
      // 前の回で人が「関係ない」と言った品目は、次の回でも入れない
      for (const i of prev?.items ?? []) if (i.excluded) picked.delete(i.itemId);
      await this.store.judgeEventItems(tenantId, e.id, [...picked].map(([itemId, guess]) => (measured.has(itemId)
        ? { itemId, factor: measured.get(itemId)!, basis: 'past' as const } : { itemId, factor: guess, basis: 'guess' as const })));
      await this.save(tenantId, next);
      return (await this.store.listEvents(tenantId, e.endDate)).find((x) => x.id === e.id) ?? next;
    } catch (err) {
      this.log.warn('行事に関わる品目を選べませんでした', { tenantId, eventId: e.id, error: String(err) });
      return failed();
    }
  }

  /** 終わった行事の実際の倍率を残す。まだ始まっていない行事は、新しい実際を使って見立て直す。 */
  private async measure(tenantId: string, e: EventRecord, events: EventRecord[], now: Date): Promise<void> {
    const items = (await this.store.listItems(tenantId, { includeStopped: true })).filter((i) => eventItem(e, i.id));
    const actual = await measureEvent(this.store, tenantId, e, events.map((x) => (x.id === e.id ? e : x)), items, await this.deps.service.openDayOf(tenantId));
    if (actual.size) await this.store.setEventActuals(tenantId, e.id, actual);
    await this.save(tenantId, { ...e, measuredAt: now.toISOString() });
    const today = dateIn('Asia/Tokyo', now);
    for (const x of events) if (x.kind === 'event' && isLive(x) && x.judgedAt && x.startDate > today) await this.save(tenantId, { ...x, judgedAt: null, triedAt: null, judgeTries: 0 });
  }

  // ---- 秘書から ------------------------------------------------------------------------------

  /** この先の行事と、終わった行事（新しいものから）。 */
  async list(tenantId: string, now: Date = new Date()): Promise<EventRecord[]> {
    return (await this.store.listEvents(tenantId, addDays(dateIn('Asia/Tokyo', now), -EVENT_KEEP_DAYS))).filter((e) => e.kind !== 'none');
  }

  /**
   * 名前で行事を探す。この先の行事を先に見て、無ければ終わった行事を見る。
   *
   * @param query 行事の名前か、行事の ID
   * @param only 探す行事を絞る（中止にするときは、まだ中止でないものだけ、など）
   */
  async find(tenantId: string, query: string, now: Date = new Date(), only: (e: EventRecord) => boolean = () => true): Promise<EventFound> {
    const today = dateIn('Asia/Tokyo', now);
    const all = (await this.list(tenantId, now)).filter(only);
    const byId = all.find((e) => e.id === query);
    if (byId) return { event: byId };
    const q = fold(query);
    const ahead = all.filter((e) => e.endDate >= today);
    for (const list of [ahead, all.filter((e) => e.endDate < today).reverse()]) {
      const same = q ? list.filter((e) => fold(e.name) === q) : [];
      const hit = same.length ? same : q ? list.filter((e) => fold(e.name).includes(q) || q.includes(fold(e.name))) : [];
      if (hit.length === 1) return { event: hit[0]! };
      if (hit.length > 1) return { candidates: hit, matched: true };
    }
    return { candidates: ahead, matched: false };
  }

  /**
   * 秘書に話した行事を入れ、その場で関わる品目を選ぶ。
   *
   * @param input.about 何をする行事か（何が多く出そうかが分かる言葉）
   * @param input.closed 会社がまるごと休む期間か
   * @returns もう入っている行事なら `existed: true` で、その行事を返す
   * @remarks 危険度 `write-internal`。見込みの数え方を変えるだけで、承認を挟まない
   */
  async add(tenantId: string, userId: string, input: { name: string; startDate: string; endDate: string; about: string; closed: boolean }, now: Date = new Date()): Promise<{ event: EventRecord; existed: boolean } | { error: string }> {
    const name = input.name.trim().slice(0, 100);
    const bad = this.periodError(input.startDate, input.endDate, now);
    if (!name) return { error: '行事の名前がありません' };
    if (bad) return { error: bad };
    const overlap = (await this.list(tenantId, now)).filter((e) => e.startDate <= input.endDate && e.endDate >= input.startDate);
    const same = overlap.find((e) => isLive(e) && e.kind === (input.closed ? 'closure' : 'event') && (input.closed || fold(e.name) === fold(name)));
    if (same) return { event: same, existed: true };
    const at = now.toISOString();
    const e = this.blank({ name, detail: input.about.trim().slice(0, 10_000), startDate: input.startDate, endDate: input.endDate, kind: input.closed ? 'closure' : 'event', source: 'secretary', announcementId: null, createdBy: userId }, now);
    await this.save(tenantId, { ...e, ...(input.closed ? { judgedAt: at } : {}) });
    await this.audit(tenantId, userId, 'inventory.event.add', e.id, { name, startDate: e.startDate, endDate: e.endDate, kind: e.kind });
    const event = await this.rejudge(tenantId, e.id, now);
    return { event, existed: event.id !== e.id };
  }

  /** 行事を中止にする・やることに戻す。 */
  async stop(tenantId: string, userId: string, event: EventRecord, stop: boolean): Promise<void> {
    await this.save(tenantId, { ...event, status: stop ? 'cancelled' : 'active', statusBy: userId });
    await this.audit(tenantId, userId, stop ? 'inventory.event.stop' : 'inventory.event.restore', event.id, { name: event.name });
  }

  /** 行事の日にちを直す。 */
  async move(tenantId: string, userId: string, event: EventRecord, period: { startDate: string; endDate: string }, now: Date = new Date()): Promise<EventRecord | { error: string }> {
    const bad = this.periodError(period.startDate, period.endDate, now);
    if (bad) return { error: bad };
    const next = { ...event, ...period, periodBy: userId, measuredAt: null };
    await this.save(tenantId, next);
    await this.audit(tenantId, userId, 'inventory.event.move', event.id, { name: event.name, ...period });
    return next;
  }

  /**
   * 行事に関わる品目を、人が言ったとおりに直す。
   *
   * @param input.related 関わるか。`false` なら、次の同じ行事でも入れない
   * @param input.times 聞いた倍率。言われていなければ `null`（前の記録があれば、それを使う。推論の見立ては数に入れないので、無ければ尋ねる）
   */
  async setItem(tenantId: string, userId: string, event: EventRecord, itemId: string, input: { related: boolean; times: number | null }): Promise<{ factor: number | null } | { error: string }> {
    const old = event.items.find((i) => i.itemId === itemId);
    let factor = input.related ? input.times : old?.factor ?? null;
    let basis = old?.basis ?? 'told';
    if (input.related && input.times !== null) basis = 'told';
    else if (input.related) {
      const all = await this.store.listEvents(tenantId, addDays(event.startDate, -EVENT_KEEP_DAYS));
      const prev = all.find((x) => x.id === event.sameAs);
      const item = await this.store.getItem(tenantId, itemId);
      const measured = prev && item ? (await measureEvent(this.store, tenantId, prev, all, [item], await this.deps.service.openDayOf(tenantId))).get(itemId) : undefined;
      factor = measured ?? (old && isCounted(old) ? old.factor : null);
      if (measured !== undefined) basis = 'past';
      if (factor === null) return { error: 'この品目が何倍くらい出そうかが分かりません。「2 倍くらい」のように教えてください' };
    }
    await this.store.setEventItem(tenantId, event.id, { itemId, factor, basis, excluded: !input.related });
    await this.audit(tenantId, userId, 'inventory.event.item', event.id, { itemId, related: input.related, ...(input.times !== null ? { times: input.times } : {}) });
    return { factor: input.related ? factor : null };
  }

  /** その場で関わる品目を選ぶ。推論が使えなければ、見回りに任せる。 */
  private async rejudge(tenantId: string, id: string, now: Date): Promise<EventRecord> {
    const events = await this.store.listEvents(tenantId, addDays(dateIn('Asia/Tokyo', now), -EVENT_KEEP_DAYS));
    const e = events.find((x) => x.id === id)!;
    const llm = (await this.deps.llm?.(tenantId).catch(() => null)) ?? null;
    if (e.judgedAt || !canRead(llm)) return e;
    const judged = await this.judge(tenantId, llm, e, events, now);
    // 同じ回の行事がもう入っていたら、そちらを返す
    return judged.kind === 'none' ? events.find((x) => x.id === judged.sameAs) ?? judged : judged;
  }

  private periodError(start: string, end: string, now: Date): string | null {
    if (!validDay(start) || !validDay(end)) return '行事の日にちが分かりません（YYYY-MM-DD）';
    if (end < start) return '行事の終わりが始めより前です';
    if (end < dateIn('Asia/Tokyo', now)) return 'もう終わった日にちです';
    return addDays(start, EVENT_MAX_DAYS) < end ? '行事の期間が長すぎます（1 年まで）' : null;
  }

  private async audit(tenantId: string, userId: string, action: string, id: string, detail: Record<string, unknown>): Promise<void> {
    await this.deps.repo.appendAudit({ id: randomUUID(), tenantId, actorType: 'user', actorId: userId, action, targetType: 'inventory_event', targetId: id, detail, occurredAt: new Date().toISOString() });
  }
}
