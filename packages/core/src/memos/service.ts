/**
 * @file 秘書のメモの処理（仕様書 第10.17節、ADR-0155）。残す・並べる・直す・知らせる・古いものを消す。
 *
 * 画面の API（スマホのメモのページ）・秘書・ツール（`memo.add`・`memo.list`・`memo.update`）・ワーカーの見回りが同じものを使う（第13.1節 A-2）。
 * メモは本人だけのもの。どの操作も本人の ID で絞り、ほかの人のメモは扱わない。確かめを挟まずに残し、直すのも会話で行う（ADR-0028）。
 */

import { randomUUID } from 'node:crypto';
import { MEMO_KEEP_DAYS, MEMO_TEXT_MAX, type MemoKind, type MemoSource, type MemoState, type SecretaryMemo, type UserSettings } from '@m2office/shared';
import type { Repository } from '../repository/types.js';
import type { LlmProvider } from '../llm/provider.js';
import { inQuietTime } from '../notify/delivery.js';
import type { MemoPatch, MemoStore } from './store.js';
import { localParts, memoTimeText, readMemo } from './read.js';

/** 知らせる時刻からこれより遅れたら、知らせずに送ったことにする（ワーカーが長く止まっていたとき。時間）。 */
const STALE_HOURS = 24;

/** 過ぎたメモを見せる数（新しいものから）。 */
const PAST_MAX = 50;

/** 「あとで」とだけ言われたときに延ばす長さ（分）。 */
export const MEMO_SNOOZE_MIN = 30;

type Deps = {
  store: MemoStore;
  repo: Pick<Repository, 'getUserSettings' | 'createNotification' | 'appendAudit'>;
  /** その日（`YYYY-MM-DD`）が会社の営業日か（第6.6.1節）。休みの日に催促しない決まりに使う。無ければ休みの日は見ない。 */
  businessDay?(tenantId: string, day: string): Promise<boolean>;
};

/** 足すときの入力（読み取り済みの値。ツールと画面が使う）。 */
export interface MemoInput {
  text: string;
  kind?: MemoKind;
  remindAt?: string | null;
  dueAt?: string | null;
  nudgeAt?: string | null;
  source: MemoSource;
}

/** 本人が画面・会話で行う操作。 */
export type MemoAction =
  | { kind: 'done' }
  | { kind: 'cancel' }
  | { kind: 'reopen' }
  | { kind: 'snooze'; minutes?: number; until?: string }
  | { kind: 'change'; text?: string; remindAt?: string | null; dueAt?: string | null };

/** 見せるときのまとまり。 */
export interface MemoOverview {
  /** 期限を過ぎて済んでいないやること。 */
  overdue: SecretaryMemo[];
  /** 今日のメモ（知らせる時刻か期限が今日）。時刻の順。**過ぎた日のものは入れない**（{@link past}）。 */
  today: SecretaryMemo[];
  /** 明日以降のメモ。時刻の順。 */
  upcoming: SecretaryMemo[];
  /** 時刻の無い、残っているメモ。新しい順。 */
  untimed: SecretaryMemo[];
  /** 知らせる時刻が昨日より前に過ぎ、期限を持たないまま残っているメモ。新しい順に {@link PAST_MAX} 件まで。朝のブリーフには出さない。 */
  past: SecretaryMemo[];
  /** 最近済んだ・やめたメモ（7 日）。新しい順。 */
  closed: SecretaryMemo[];
}

/** その時間帯の日付を、大小を比べられる数にする（2026-12-28 → 20261228）。 */
function dayNumber(at: Date, timeZone: string): number {
  const p = localParts(at, timeZone);
  return p.y * 10_000 + p.mo * 100 + p.d;
}

/**
 * メモの、今日以降でいちばん早い時刻（知らせる時刻か期限）。
 *
 * @returns 時刻を持たないか、どちらも昨日より前なら `null`
 * @remarks 「昨日知らせて、期限は今日」のメモを過ぎたものにしないため、早いほうではなく今日以降のほうを見る
 */
function nextWhen(m: Pick<SecretaryMemo, 'remindAt' | 'dueAt'>, now: Date, timeZone: string): string | null {
  const today = dayNumber(now, timeZone);
  return [m.remindAt, m.dueAt].filter((t): t is string => !!t).sort().find((t) => dayNumber(new Date(t), timeZone) >= today) ?? null;
}

/** メモの、並べる基準の時刻（知らせる時刻か期限の早いほう）。 */
export function memoWhen(m: Pick<SecretaryMemo, 'remindAt' | 'dueAt'>): string | null {
  const ts = [m.remindAt, m.dueAt].filter((t): t is string => !!t).sort();
  return ts[0] ?? null;
}

/**
 * メモ 1 件を 1 行で言う（「13:00 資料の確認（期限 17:00）」）。
 */
export function memoLine(m: SecretaryMemo, now: Date, timeZone: string): string {
  const head = m.remindAt ? `${memoTimeText(m.remindAt, now, timeZone)} ` : '';
  const due = m.dueAt ? `（期限 ${memoTimeText(m.dueAt, now, timeZone)}${Date.parse(m.dueAt) < now.getTime() && m.state === 'open' ? '・過ぎています' : ''}）` : '';
  const state = m.state === 'done' ? '（済み）' : m.state === 'cancelled' ? '（やめた）' : '';
  return `${head}${m.text}${due}${state}`;
}

/**
 * 秘書のメモの処理。
 *
 * @remarks テナント境界: どの操作も会社と本人で絞る（不変則 I-2）。見回り（`tick`）は会社ごとに呼ぶ
 */
export class MemoService {
  constructor(private readonly deps: Deps) {}

  private async tz(tenantId: string, userId: string): Promise<string> {
    const s = await this.deps.repo.getUserSettings(tenantId, userId).catch(() => null);
    return s?.profile?.timezone || 'Asia/Tokyo';
  }

  private async audit(tenantId: string, userId: string, action: string, memoId: string, detail: Record<string, unknown> = {}): Promise<void> {
    // 中身（本文）は監査ログに残さない（本人だけのメモのため）
    await this.deps.repo.appendAudit({
      id: randomUUID(), tenantId, actorType: 'user', actorId: userId, action, targetType: 'memo', targetId: memoId,
      detail, occurredAt: new Date().toISOString(),
    }).catch(() => undefined);
  }

  /**
   * 本人の言葉からメモを残す（推論で読み取る。第10.17.2節）。
   *
   * @param llm 会社の推論。無ければ本人の言葉をそのまま本文にし、時刻を持たないやることにする
   */
  async addFromText(tenantId: string, userId: string, message: string, source: MemoSource, llm: LlmProvider | null, now: Date = new Date()): Promise<SecretaryMemo> {
    const timeZone = await this.tz(tenantId, userId);
    const read = await readMemo(llm, message, now, timeZone);
    return this.add(tenantId, userId, { ...read, source }, now);
  }

  /**
   * 読み取り済みの値でメモを残す。
   *
   * @throws Error 本文が空のとき
   */
  async add(tenantId: string, userId: string, input: MemoInput, now: Date = new Date()): Promise<SecretaryMemo> {
    const text = input.text.replace(/\s+/g, ' ').trim().slice(0, MEMO_TEXT_MAX);
    if (!text) throw new Error('メモの中身がありません');
    const kind: MemoKind = input.kind === 'note' ? 'note' : 'todo';
    const iso = (v: string | null | undefined) => (v && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
    const dueAt = kind === 'todo' ? iso(input.dueAt) : null;
    const at = now.toISOString();
    const memo: SecretaryMemo = {
      id: randomUUID(), tenantId, userId, text, kind, remindAt: iso(input.remindAt), dueAt, nudgeAt: dueAt ? iso(input.nudgeAt) : null,
      state: 'open', source: input.source, createdAt: at, updatedAt: at, closedAt: null, remindedAt: null, nudgedAt: null, dueAskedAt: null,
    };
    await this.deps.store.create(memo);
    await this.audit(tenantId, userId, 'memo.add', memo.id, { source: memo.source, kind, remind: !!memo.remindAt, due: !!memo.dueAt });
    return memo;
  }

  /** 本人のメモ 1 件。無ければ `null`。 */
  async get(tenantId: string, userId: string, id: string): Promise<SecretaryMemo | null> {
    return this.deps.store.get(tenantId, userId, id);
  }

  /** 本人のメモを、見せるまとまりに分ける（第10.17.4節）。 */
  async overview(tenantId: string, userId: string, now: Date = new Date()): Promise<MemoOverview & { timeZone: string }> {
    const timeZone = await this.tz(tenantId, userId);
    const open = await this.deps.store.list(tenantId, userId, { states: ['open'], limit: 300 });
    const closed = await this.deps.store.list(tenantId, userId, {
      states: ['done', 'cancelled'], closedSince: new Date(now.getTime() - 7 * 86_400_000).toISOString(), limit: 50,
    });
    const byWhen = (a: SecretaryMemo, b: SecretaryMemo) => (memoWhen(a) ?? '').localeCompare(memoWhen(b) ?? '');
    const overdue = open.filter((m) => m.kind === 'todo' && m.dueAt && Date.parse(m.dueAt) < now.getTime()).sort(byWhen);
    const rest = open.filter((m) => !overdue.includes(m));
    const next = new Map(rest.map((m) => [m.id, nextWhen(m, now, timeZone)]));
    const byNext = (a: SecretaryMemo, b: SecretaryMemo) => (next.get(a.id) ?? '').localeCompare(next.get(b.id) ?? '');
    const isToday = (t: string) => dayNumber(new Date(t), timeZone) === dayNumber(now, timeZone);
    const today = rest.filter((m) => { const t = next.get(m.id); return !!t && isToday(t); }).sort(byNext);
    const upcoming = rest.filter((m) => { const t = next.get(m.id); return !!t && !isToday(t); }).sort(byNext);
    // 済みにし忘れた約束が、いつまでも「今日」に残らないように分ける
    const past = rest.filter((m) => memoWhen(m) && !next.get(m.id)).sort((a, b) => byWhen(b, a)).slice(0, PAST_MAX);
    const untimed = rest.filter((m) => !memoWhen(m));
    return { overdue, today, upcoming, untimed, past, closed: closed.sort((a, b) => (b.closedAt ?? '').localeCompare(a.closedAt ?? '')), timeZone };
  }

  /** 本人のメモを探す（言葉で絞る。ツール `memo.list` と秘書が使う）。 */
  async search(tenantId: string, userId: string, opts: { states?: MemoState[]; query?: string; limit?: number } = {}): Promise<SecretaryMemo[]> {
    const list = await this.deps.store.list(tenantId, userId, { states: opts.states ?? ['open'], limit: opts.limit ?? 100 });
    const q = opts.query?.trim();
    return q ? list.filter((m) => m.text.includes(q)) : list;
  }

  /**
   * 本人が画面・会話で行う操作（済み・やめる・戻す・あとで・直す）。
   *
   * @returns 直したメモ。本人のメモでなければ `null`
   */
  async act(tenantId: string, userId: string, id: string, action: MemoAction, now: Date = new Date()): Promise<SecretaryMemo | null> {
    const current = await this.deps.store.get(tenantId, userId, id);
    if (!current) return null;
    const at = now.toISOString();
    let patch: MemoPatch;
    switch (action.kind) {
      case 'done': patch = { state: 'done' }; break;
      case 'cancel': patch = { state: 'cancelled' }; break;
      case 'reopen': patch = { state: 'open' }; break;
      case 'snooze': {
        const until = action.until && !Number.isNaN(Date.parse(action.until))
          ? new Date(action.until).toISOString()
          : new Date(now.getTime() + Math.min(Math.max(action.minutes ?? MEMO_SNOOZE_MIN, 1), 7 * 24 * 60) * 60_000).toISOString();
        // 知らせ直す。期限は変えない（期限の「終わりましたか」をもう聞いていれば、知らせ直しがその続きになる）
        patch = { remindAt: until, resetReminded: true, state: 'open' };
        break;
      }
      case 'change': {
        patch = {};
        if (action.text !== undefined && action.text.trim()) patch.text = action.text.trim().slice(0, MEMO_TEXT_MAX);
        if (action.remindAt !== undefined) {
          patch.remindAt = action.remindAt ? new Date(action.remindAt).toISOString() : null;
          patch.resetReminded = true;
        }
        if (action.dueAt !== undefined && current.kind === 'todo') {
          patch.dueAt = action.dueAt ? new Date(action.dueAt).toISOString() : null;
          patch.nudgeAt = null;
          patch.resetDue = true;
        }
        break;
      }
    }
    const next = await this.deps.store.update(tenantId, userId, id, patch, at);
    if (next) await this.audit(tenantId, userId, `memo.${action.kind}`, id);
    return next;
  }

  /**
   * 時刻の来たメモを知らせる（第10.17.3節）。ワーカーが 1 分ごとに、会社ごとに呼ぶ。
   *
   * @returns 知らせた数（段ごと）
   * @remarks
   * 知らせる時刻の知らせは、本人が決めた時刻なので、秘書の積極性が「控えめ」の人にも、Chat の控える時にも送る（Q-401。届けるときに控えを越える）。
   * 期限の前の知らせと「終わりましたか」は、「控えめ」の人には送らず、控える時（夜・休みの日）には明けるまで待つ。
   * 送る前に送った印を付ける（同じ知らせを 2 度送らない）。知らせる時刻から 24 時間を過ぎていたら、知らせずに送ったことにする
   */
  async tick(tenantId: string, now: Date = new Date()): Promise<{ remind: number; nudge: number; due: number }> {
    const out = { remind: 0, nudge: 0, due: 0 };
    const at = now.toISOString();
    const settings = new Map<string, UserSettings | null>();
    const quiet = new Map<string, boolean>();
    const settingsOf = async (userId: string) => {
      if (!settings.has(userId)) settings.set(userId, await this.deps.repo.getUserSettings(tenantId, userId).catch(() => null));
      return settings.get(userId) ?? null;
    };
    const quietFor = async (userId: string, s: UserSettings) => {
      if (!quiet.has(userId)) {
        const businessDay = this.deps.businessDay ? (day: string) => this.deps.businessDay!(tenantId, day) : undefined;
        quiet.set(userId, await inQuietTime(s, now, businessDay).catch(() => false));
      }
      return quiet.get(userId)!;
    };
    for (const m of await this.deps.store.listDue(tenantId, at)) {
      const s = await settingsOf(m.userId);
      if (!s) continue;
      const tz = s.profile?.timezone || 'Asia/Tokyo';
      const stale = (t: string) => now.getTime() - Date.parse(t) > STALE_HOURS * 3_600_000;
      if (m.remindAt && !m.remindedAt && Date.parse(m.remindAt) <= now.getTime()) {
        if (await this.deps.store.markSent(tenantId, m.id, 'remind', at) && !stale(m.remindAt)) {
          const due = m.dueAt ? `（期限 ${memoTimeText(m.dueAt, now, tz)}）` : '';
          await this.notify(m, `${memoTimeText(m.remindAt, now, tz)} です。${m.text}${due}`, at);
          out.remind++;
        }
      }
      const low = s.secretary?.proactivity === 'low';
      for (const stage of ['nudge', 'due'] as const) {
        const t = stage === 'nudge' ? m.nudgeAt : m.dueAt;
        const sent = stage === 'nudge' ? m.nudgedAt : m.dueAskedAt;
        if (!t || sent || Date.parse(t) > now.getTime() || m.kind !== 'todo') continue;
        // 「控えめ」の人には催促しない（送ったことにして、見回りのたびに見直さない）
        if (low || stale(t)) {
          await this.deps.store.markSent(tenantId, m.id, stage, at);
          continue;
        }
        // 期限の前の知らせが遅れて期限を過ぎたら、期限の知らせだけにする
        if (stage === 'nudge' && m.dueAt && Date.parse(m.dueAt) <= now.getTime()) {
          await this.deps.store.markSent(tenantId, m.id, 'nudge', at);
          continue;
        }
        if (await quietFor(m.userId, s)) continue;
        if (!(await this.deps.store.markSent(tenantId, m.id, stage, at))) continue;
        const due = m.dueAt ? memoTimeText(m.dueAt, now, tz) : '';
        await this.notify(m, stage === 'nudge' ? `${due}までの「${m.text}」、進んでいますか` : `「${m.text}」の期限です。終わりましたか`, at);
        out[stage]++;
      }
    }
    return out;
  }

  /** 本人に知らせる（画面内の通知。Chat には控えの見回りが届ける）。 */
  private async notify(m: SecretaryMemo, title: string, at: string): Promise<void> {
    await this.deps.repo.createNotification({
      id: randomUUID(), tenantId: m.tenantId, userId: m.userId, kind: 'memo', title: title.slice(0, 200), body: '', runId: null, readAt: null, createdAt: at,
    });
  }

  /**
   * 済んだ・やめたメモのうち、90 日を過ぎたものを消す（Q-400）。ワーカーが 1 日 1 回、会社ごとに呼ぶ。
   *
   * @returns 消した数
   */
  async purge(tenantId: string, now: Date = new Date()): Promise<number> {
    return this.deps.store.purge(tenantId, new Date(now.getTime() - MEMO_KEEP_DAYS * 86_400_000).toISOString());
  }
}
