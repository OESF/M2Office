/**
 * @file AI の受付の処理（仕様書 第56章）。段 1 の前半: 来訪の予定・QR と受付の番号・受付（来たことを知らせる）・担当者の返事・
 * 代わりの人への知らせ・来訪の記録・カレンダーからの予定の候補・記録の片付け。
 *
 * - 受付係は知らせるだけ。会うかどうかは担当者が決める（第56.2節 #4）
 * - 見られる人: 予定と記録は、相手の本人（と、知らせを受けた人）と受付の担当（管理者と代わりの人）だけ（第56.5節・第56.13節）
 * - QR の印と受付の番号は暗号にして持ち、画面と招待のメールに出し直せる。印を探すときはハッシュで引く（第56.6節）
 * - 担当者に知らせるのは社内への知らせであり、承認を挟まない（第56.14節）
 */

import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import {
  RECEPTION_EXTENSION_ID, RECEPTION_LIMITS, RECEPTION_CODE_PATTERN, VOICE_CHOICES, RECEPTIONIST_PRESETS, RECEPTIONIST_IMAGE, RECEPTION_LANGUAGE_LABELS, canUseAgent, receptionCheckinPath,
  type ReceptionCheckin, type ReceptionCheckinView, type ReceptionOutcome, type ReceptionPurpose, type ReceptionResponseKind,
  type ReceptionLanguage, type ReceptionSettings, type ReceptionSummary, type ReceptionVisit, type ReceptionVisitSource, type ReceptionVisitView, type User,
} from '@m2office/shared';
import type { Repository } from '../repository/types.js';
import type { CalendarConnector, CalendarEvent } from '../connectors/types.js';
import type { SecretBox } from '../secrets/box.js';
import { silentLogger, type Logger } from '../log/logger.js';
import { renderSheet } from '../files/sheet.js';
import {
  RECEPTION_EXPORT_COLUMNS, RECEPTION_SUMMARY_MONTHS, receptionExportRow, receptionMonthOf, receptionMonthRange, receptionMonths, receptionShiftMonth, summarizeReception,
} from './summary.js';
import type { CheckinQuery, ReceptionStore, StoredVisit, VisitPatch } from './store.js';
import type { ContactStore } from '../cards/store.js';
import type { ReservationStore } from '../reservations/store.js';

/** 操作する人。 */
export interface ReceptionActor {
  tenantId: string;
  userId: string;
}

/** 来訪者（カレンダーの参加者のアドレスから引く）。 */
export interface ReceptionVisitorCard {
  name: string;
  company: string;
  reading: string;
}

/** 処理に要るもの。 */
export interface ReceptionServiceDeps {
  store: ReceptionStore;
  repo: Repository;
  /** QR の印と受付の番号を暗号にする箱（ADR-0007） */
  box: Pick<SecretBox, 'encrypt' | 'decrypt'>;
  /** カレンダーの予定から来訪の予定の候補を作る（第56.5節）。無ければ作らない */
  calendar?: CalendarConnector;
  /** 来訪者のアドレスから名刺の名前と会社を引く（第27章）。無ければ引かない */
  cardOf?(tenantId: string, userId: string, emails: string[]): Promise<ReceptionVisitorCard | null>;
  /** 来訪を受ける場所（会議室の名前・会社の住所と名前）。カレンダーの予定の場所が会社の中かを見る */
  placesOf?(tenantId: string): Promise<string[]>;
  /** 会社の画面のオリジン（`https://a.m2office.net`）。QR のアドレスに使う（秘書の道具から） */
  originOf?(tenantId: string): Promise<string>;
  logger?: Logger;
  /** いまの時刻（テスト用） */
  now?(): Date;
}

/** 予定を入れる・直すときの値（画面と秘書から）。 */
export interface VisitInput {
  startAt?: unknown;
  visitorCompany?: unknown;
  visitorName?: unknown;
  visitorReading?: unknown;
  visitorEmail?: unknown;
  partySize?: unknown;
  hostUserIds?: unknown;
  instruction?: unknown;
  note?: unknown;
}

/** 受付をするときの値（受付係の端末・受付の担当の画面から）。 */
export interface CheckinInput {
  via: 'kiosk' | 'staff';
  /** 受けた受付の端末（端末から受けたとき） */
  deviceId?: string;
  /** 受付の担当が画面で受けたときの人 */
  actorUserId?: string;
  /** 予定として迎える（QR の印・受付の番号・予定の ID のどれか） */
  token?: string;
  code?: string;
  visitId?: string;
  visitorCompany?: string;
  visitorName?: string;
  partySize?: number;
  /** 約束が無いときの、会いたい人（社内の人の ID） */
  hostUserIds?: string[];
  purpose?: ReceptionPurpose;
  summary?: string;
}

/** 受付をした結果。 */
export type CheckinResult =
  | { error: string }
  | { checkin: ReceptionCheckinView; visit: ReceptionVisit | null; notified: string[] };

/** 返事をするときの値。 */
export interface ResponseInput {
  kind?: unknown;
  minutes?: unknown;
  note?: unknown;
}

const MINUTE = 60_000;
const DAY = 86_400_000;
const JST = 9 * 3_600_000;
/** 削除した利用者の名前の代わり。 */
const GONE = '（削除された利用者）';
/** 書き出しと振り返りで、1 度に読む記録の数。 */
const PAGE = 500;

/** 日本時間の日付（YYYY-MM-DD）。 */
export function receptionDayOf(d: Date): string {
  return new Date(d.getTime() + JST).toISOString().slice(0, 10);
}

/** 日本時間のその日の 0 時と翌日の 0 時（ISO）。 */
export function receptionDayRange(day: string): { from: string; to: string } {
  const from = Date.parse(`${day}T00:00:00+09:00`);
  return { from: new Date(from).toISOString(), to: new Date(from + DAY).toISOString() };
}

/** 日本時間の「14:00」。 */
export function receptionTimeLabel(iso: string): string {
  const d = new Date(Date.parse(iso) + JST);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

/** 日本時間の「12/20 14:00」。 */
export function receptionDateTimeLabel(iso: string): string {
  const d = new Date(Date.parse(iso) + JST);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${receptionTimeLabel(iso)}`;
}

/** QR の印のハッシュ（探すとき）。 */
export function receptionTokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** QR の印の形（24 バイトの乱数を base64url にした 32 字）。 */
export const RECEPTION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32}$/;

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** オンラインの会議と分かる言葉（カレンダーの予定の場所と件名）。 */
const ONLINE = /https?:\/\/|meet\.google|zoom|teams|webex|オンライン|ウェブ会議|web\s*会議|リモート|電話会議/i;

/** 来訪者の呼び方（「〇〇社 山田様」）。分からなければ「お客様」。 */
export function visitorLabel(company: string, name: string): string {
  const who = name ? `${name}様` : '';
  if (company && who) return `${company} ${who}`;
  return company ? `${company}の方` : who || 'お客様';
}

/**
 * AI の受付の処理（仕様書 第56章）。
 *
 * @remarks テナント境界: すべての読み書きは会社の ID で絞る（不変則 I-2）。来訪者の言葉はデータとして扱う（不変則 I-6）
 */
export class ReceptionService {
  private readonly log: Logger;
  private readonly now: () => Date;

  constructor(private readonly deps: ReceptionServiceDeps) {
    this.log = deps.logger ?? silentLogger;
    this.now = deps.now ?? (() => new Date());
  }

  // ---- 使えるか・受付の担当 ---------------------------------------------------------------------

  /** その人が受付を使えるか（会社で入れていて、利用範囲の中）。使えれば会社の設定。 */
  async access(tenantId: string, userId: string): Promise<ReceptionSettings | null> {
    const { repo } = this.deps;
    const settings = await repo.getTenantSettings(tenantId);
    if (!settings.reception.enabled) return null;
    const groups = await repo.listUserGroupIds(tenantId, userId);
    return canUseAgent(settings.access, RECEPTION_EXTENSION_ID, userId, groups) ? settings.reception : null;
  }

  /** 代わりの人（受付の担当）。決めていなければ会社の管理者。止めた人は除く（Q-515）。 */
  async deskUsers(tenantId: string): Promise<User[]> {
    const settings = (await this.deps.repo.getTenantSettings(tenantId)).reception;
    const users = (await this.deps.repo.listUsers(tenantId)).filter((u) => u.status === 'active');
    const chosen = users.filter((u) => settings.fallbackUserIds.includes(u.id));
    return chosen.length > 0 ? chosen : users.filter((u) => u.roles.includes('admin'));
  }

  /** その人が受付の担当（管理者か、代わりの人）か。 */
  async isDesk(tenantId: string, userId: string): Promise<boolean> {
    const user = await this.deps.repo.findUserById(tenantId, userId);
    if (!user || user.status !== 'active') return false;
    if (user.roles.includes('admin')) return true;
    return (await this.deskUsers(tenantId)).some((u) => u.id === userId);
  }

  private async names(tenantId: string): Promise<Map<string, string>> {
    return new Map((await this.deps.repo.listUsers(tenantId)).map((u) => [u.id, u.displayName]));
  }

  // ---- 来訪の予定（第56.5節） -----------------------------------------------------------------

  /** 新しい印と番号（同じ日の予定の番号と重ならない）。 */
  private async newSecrets(tenantId: string, startAt: string): Promise<Pick<StoredVisit, 'tokenHash' | 'tokenEnc' | 'codeEnc'>> {
    const token = randomBytes(24).toString('base64url');
    const taken = new Set((await this.deps.store.listVisits(tenantId, receptionDayRange(receptionDayOf(new Date(startAt)))))
      .map((v) => this.codeOf(v)));
    let code = '';
    for (let i = 0; i < 50 && (!code || taken.has(code)); i++) code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    return { tokenHash: receptionTokenHash(token), tokenEnc: this.deps.box.encrypt(token), codeEnc: this.deps.box.encrypt(code) };
  }

  private codeOf(v: StoredVisit): string {
    try { return this.deps.box.decrypt(v.codeEnc); } catch { return ''; }
  }

  private tokenOf(v: StoredVisit): string | null {
    try { return this.deps.box.decrypt(v.tokenEnc); } catch { return null; }
  }

  private toVisit(v: StoredVisit): ReceptionVisit {
    const { tokenHash: _h, tokenEnc: _t, codeEnc: _c, ...rest } = v;
    return { ...rest, code: this.codeOf(v) };
  }

  /** 社内の利用中の人だけに絞った相手（重なりを除き、5 人まで）。 */
  private async validHosts(tenantId: string, ids: unknown): Promise<string[]> {
    if (!Array.isArray(ids)) return [];
    const active = new Set((await this.deps.repo.listUsers(tenantId)).filter((u) => u.status === 'active').map((u) => u.id));
    return [...new Set(ids.map(String))].filter((id) => active.has(id)).slice(0, RECEPTION_LIMITS.hostMax);
  }

  /** 値を確かめて、予定の項目にする。 */
  private async parseVisit(tenantId: string, input: VisitInput, partial: boolean): Promise<{ error: string } | { patch: VisitPatch }> {
    const patch: VisitPatch = {};
    if (input.startAt !== undefined || !partial) {
      const t = typeof input.startAt === 'string' ? Date.parse(input.startAt) : NaN;
      if (!Number.isFinite(t)) return { error: '来訪の日時を入れてください' };
      patch.startAt = new Date(t).toISOString();
    }
    if (input.visitorCompany !== undefined) patch.visitorCompany = str(input.visitorCompany, RECEPTION_LIMITS.companyChars);
    if (input.visitorName !== undefined) patch.visitorName = str(input.visitorName, RECEPTION_LIMITS.nameChars);
    if (input.visitorReading !== undefined) patch.visitorReading = str(input.visitorReading, RECEPTION_LIMITS.readingChars);
    if (input.visitorEmail !== undefined) {
      const e = str(input.visitorEmail, RECEPTION_LIMITS.emailChars).toLowerCase();
      if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return { error: 'メールアドレスの形が違います' };
      patch.visitorEmail = e;
    }
    if (input.instruction !== undefined) patch.instruction = str(input.instruction, RECEPTION_LIMITS.instructionChars);
    if (input.note !== undefined) patch.note = str(input.note, RECEPTION_LIMITS.noteChars);
    if (input.partySize !== undefined) {
      const n = Number(input.partySize);
      if (!Number.isInteger(n) || n < 1 || n > RECEPTION_LIMITS.partyMax) return { error: `人数は 1〜${RECEPTION_LIMITS.partyMax} 人で入れてください` };
      patch.partySize = n;
    }
    if (input.hostUserIds !== undefined) {
      const hosts = await this.validHosts(tenantId, input.hostUserIds);
      if (hosts.length === 0) return { error: '相手（社内の人）が見つかりません' };
      patch.hostUserIds = hosts;
    }
    if (!partial && !patch.visitorCompany && !patch.visitorName) return { error: '来訪者の会社か名前を入れてください' };
    return { patch };
  }

  /** その人が予定を見られるか（相手・入れた人・受付の担当）。 */
  private async canSeeVisit(who: ReceptionActor, v: StoredVisit): Promise<boolean> {
    return v.hostUserIds.includes(who.userId) || v.createdBy === who.userId || (await this.isDesk(who.tenantId, who.userId));
  }

  /**
   * 来訪の予定を入れる（画面・秘書から）。相手を言わなければ本人。
   *
   * @returns 入れた予定、または断りの理由
   */
  async addVisit(who: ReceptionActor, input: VisitInput, source: Exclude<ReceptionVisitSource, 'calendar'> = 'screen'): Promise<{ error: string } | { visit: ReceptionVisitView }> {
    if (!(await this.access(who.tenantId, who.userId))) return { error: '受付は使えません（会社で切っているか、利用範囲の外です）' };
    const parsed = await this.parseVisit(who.tenantId, { ...input, hostUserIds: input.hostUserIds ?? [who.userId] }, false);
    if ('error' in parsed) return parsed;
    const p = parsed.patch;
    const day = receptionDayRange(receptionDayOf(new Date(p.startAt!)));
    if ((await this.deps.store.listVisits(who.tenantId, day)).length >= RECEPTION_LIMITS.visitsPerDay) {
      return { error: `1 日に入れられる来訪の予定は ${RECEPTION_LIMITS.visitsPerDay} 件までです` };
    }
    const v: StoredVisit = {
      id: `rcv-${randomUUID()}`, startAt: p.startAt!, visitorCompany: p.visitorCompany ?? '', visitorName: p.visitorName ?? '',
      visitorReading: p.visitorReading ?? '', visitorEmail: p.visitorEmail ?? '', partySize: p.partySize ?? 1, hostUserIds: p.hostUserIds!, instruction: p.instruction ?? '',
      source, calendarEventId: null, note: p.note ?? '', status: 'expected', arrivedAt: null, createdBy: who.userId,
      createdAt: this.now().toISOString(), ...(await this.newSecrets(who.tenantId, p.startAt!)),
    };
    await this.deps.store.createVisit(who.tenantId, v);
    return { visit: (await this.views(who.tenantId, [v]))[0]! };
  }

  /** 予定を直す（相手・入れた人・受付の担当）。 */
  async updateVisit(who: ReceptionActor, id: string, input: VisitInput): Promise<{ error: string } | { visit: ReceptionVisitView }> {
    if (!(await this.access(who.tenantId, who.userId))) return { error: '受付は使えません（会社で切っているか、利用範囲の外です）' };
    const v = await this.deps.store.getVisit(who.tenantId, id);
    if (!v || v.status === 'cancelled' || !(await this.canSeeVisit(who, v))) return { error: '来訪の予定が見つかりません' };
    const parsed = await this.parseVisit(who.tenantId, input, true);
    if ('error' in parsed) return parsed;
    await this.deps.store.updateVisit(who.tenantId, id, parsed.patch);
    const next = await this.deps.store.getVisit(who.tenantId, id);
    return { visit: (await this.views(who.tenantId, [next!]))[0]! };
  }

  /** 予定を消す（相手・入れた人・受付の担当）。来ていた記録は残る。 */
  async removeVisit(who: ReceptionActor, id: string): Promise<string | null> {
    if (!(await this.access(who.tenantId, who.userId))) return '受付は使えません（会社で切っているか、利用範囲の外です）';
    const v = await this.deps.store.getVisit(who.tenantId, id);
    if (!v || v.status === 'cancelled' || !(await this.canSeeVisit(who, v))) return '来訪の予定が見つかりません';
    // カレンダーから作った予定は、消しても次の見回りでまた作らないよう、取り消しの印を付けて残す（画面には出さない）
    if (v.source === 'calendar') await this.deps.store.updateVisit(who.tenantId, id, { status: 'cancelled' });
    else await this.deps.store.deleteVisit(who.tenantId, id);
    return null;
  }

  /** 予定に、相手の名前と今日の記録を添える。 */
  private async views(tenantId: string, list: StoredVisit[]): Promise<ReceptionVisitView[]> {
    const names = await this.names(tenantId);
    const latest = new Map((await this.deps.store.checkinsForVisits(tenantId, list.map((v) => v.id))).map((c) => [c.visitId!, c]));
    return list.map((v) => ({
      ...this.toVisit(v),
      hostNames: v.hostUserIds.map((id) => names.get(id) ?? GONE),
      checkinId: latest.get(v.id)?.id ?? null,
      outcome: latest.get(v.id)?.outcome ?? null,
    }));
  }

  /**
   * 期間の予定（受付の担当は全員分、ほかの人は自分が相手か、自分が入れた予定）。
   *
   * @param range 既定は今日（日本時間）
   */
  async visits(who: ReceptionActor, range?: { from: string; to: string }): Promise<ReceptionVisitView[] | null> {
    if (!(await this.access(who.tenantId, who.userId))) return null;
    const r = range ?? receptionDayRange(receptionDayOf(this.now()));
    const desk = await this.isDesk(who.tenantId, who.userId);
    const all = (await this.deps.store.listVisits(who.tenantId, r)).filter((v) => v.status !== 'cancelled');
    return this.views(who.tenantId, desk ? all : all.filter((v) => v.hostUserIds.includes(who.userId) || v.createdBy === who.userId));
  }

  /** 1 件の予定と、QR の印（画面の QR と招待のメールに使う）。見られなければ `null`。 */
  async invite(who: ReceptionActor, id: string): Promise<{ visit: ReceptionVisitView; token: string } | null> {
    if (!(await this.access(who.tenantId, who.userId))) return null;
    const v = await this.deps.store.getVisit(who.tenantId, id);
    if (!v || !(await this.canSeeVisit(who, v))) return null;
    const token = this.tokenOf(v);
    if (!token) return null;
    return { visit: (await this.views(who.tenantId, [v]))[0]!, token };
  }

  /**
   * QR のアドレス（`{会社の画面}/r/{印}`。第56.6節）。名前や日時は入れない。
   *
   * @param origin 会社の画面のオリジン。無ければ処理に渡したもの（無ければ道だけ）
   */
  async inviteLink(tenantId: string, token: string, origin?: string): Promise<string> {
    const base = origin ?? (await this.deps.originOf?.(tenantId).catch(() => '')) ?? '';
    // 末尾の / を除く（正規表現は使わない。/ が多い値で遅くならないよう）
    let end = base.length;
    while (end > 0 && base[end - 1] === '/') end -= 1;
    return `${base.slice(0, end)}/r/${token}`;
  }

  /**
   * QR のアドレスをスマホで開いたときに出すもの（来訪の日時と、会社の名前だけ。第56.6節）。ログインの無い口から呼ぶ。
   *
   * @returns 効かない印・受付を切った会社なら `null`
   */
  async invitePage(tenantId: string, token: string): Promise<{ startAt: string; visitorLabel: string; companyName: string } | null> {
    if (!RECEPTION_TOKEN_PATTERN.test(token)) return null;
    const settings = await this.deps.repo.getTenantSettings(tenantId);
    if (!settings.reception.enabled) return null;
    const v = await this.deps.store.visitByTokenHash(tenantId, receptionTokenHash(token));
    if (!v || v.status === 'cancelled') return null;
    const tenant = await this.deps.repo.findTenantById(tenantId);
    return {
      startAt: v.startAt, visitorLabel: visitorLabel(v.visitorCompany, v.visitorName),
      companyName: settings.company.legalName || settings.company.shortName || tenant?.name || '',
    };
  }

  /** QR の印・受付の番号から、今日（その日）の予定を引く。効かなければ `null`。 */
  async visitByPass(tenantId: string, pass: { token?: string; code?: string }): Promise<StoredVisit | null> {
    const now = this.now();
    const today = receptionDayOf(now);
    if (pass.token && RECEPTION_TOKEN_PATTERN.test(pass.token)) {
      const v = await this.deps.store.visitByTokenHash(tenantId, receptionTokenHash(pass.token));
      // 効くのは予定の日の 0 時から 24 時まで（第56.6節）
      return v && v.status !== 'cancelled' && receptionDayOf(new Date(v.startAt)) === today ? v : null;
    }
    if (pass.code && RECEPTION_CODE_PATTERN.test(pass.code)) {
      const list = await this.deps.store.listVisits(tenantId, receptionDayRange(today));
      return list.find((v) => v.status !== 'cancelled' && this.codeOf(v) === pass.code) ?? null;
    }
    return null;
  }

  // ---- 受付（第56.7節） ----------------------------------------------------------------------

  /**
   * 来訪者が来たことを受け付け、相手に知らせる。予定として迎えるとき（印・番号・予定の ID）は予定の相手、
   * 約束が無いときは会いたい人、分からなければ代わりの人に知らせる（第56.8節）。
   *
   * @remarks 社内への知らせであり、承認を挟まない（第56.14節）
   */
  async checkIn(tenantId: string, input: CheckinInput): Promise<CheckinResult> {
    const { store } = this.deps;
    const settings = await this.deps.repo.getTenantSettings(tenantId);
    if (!settings.reception.enabled) return { error: '受付を使っていません' };
    if (input.via === 'staff') {
      if (!input.actorUserId || !(await this.access(tenantId, input.actorUserId))) return { error: '受付は使えません（会社で切っているか、利用範囲の外です）' };
    }
    let visit: StoredVisit | null = null;
    if (input.visitId) {
      visit = await store.getVisit(tenantId, input.visitId);
      if (visit && input.via === 'staff' && !(await this.canSeeVisit({ tenantId, userId: input.actorUserId! }, visit))) visit = null;
      if (!visit) return { error: '来訪の予定が見つかりません' };
    } else if (input.token || input.code) {
      visit = await this.visitByPass(tenantId, { token: input.token, code: input.code });
      if (!visit) return { error: input.token ? 'この QR は今日の予定に使えません' : '受付の番号が見つかりません' };
    }
    const hosts = visit ? visit.hostUserIds : await this.validHosts(tenantId, input.hostUserIds ?? []);
    const now = this.now().toISOString();
    const purpose: ReceptionPurpose = visit ? 'appointment' : (input.purpose && input.purpose !== 'appointment' ? input.purpose : 'noAppointment');
    const checkin: ReceptionCheckin = {
      id: `rck-${randomUUID()}`, visitId: visit?.id ?? null, arrivedAt: now,
      visitorCompany: str(input.visitorCompany, RECEPTION_LIMITS.companyChars) || visit?.visitorCompany || '',
      visitorName: str(input.visitorName, RECEPTION_LIMITS.nameChars) || visit?.visitorName || '',
      partySize: Number.isInteger(input.partySize) && input.partySize! >= 1 ? Math.min(input.partySize!, RECEPTION_LIMITS.partyMax) : visit?.partySize ?? 1,
      hostUserIds: hosts, purpose, summary: str(input.summary, RECEPTION_LIMITS.summaryChars), via: input.via, outcome: 'pending', response: null,
      notifiedUserIds: [], escalatedAt: null, createdBy: input.actorUserId ?? null, deviceId: input.deviceId ?? null, transcript: null, leftAt: null,
    };
    // 相手が分からない・約束の無い配達などは、代わりの人に知らせる（第56.8節）
    const targets = hosts.length > 0 ? hosts : (await this.deskUsers(tenantId)).map((u) => u.id);
    if (hosts.length === 0) checkin.escalatedAt = now;
    await store.createCheckin(tenantId, checkin);
    if (visit) await store.updateVisit(tenantId, visit.id, { status: 'arrived', arrivedAt: now });
    const notified = await this.notifyAll(tenantId, checkin, visit, targets, false);
    await store.updateCheckin(tenantId, checkin.id, { notifiedUserIds: notified, escalatedAt: checkin.escalatedAt });
    const view = await this.checkinView(tenantId, { ...checkin, notifiedUserIds: notified });
    return { checkin: view, visit: visit ? this.toVisit(visit) : null, notified };
  }

  /** 知らせの題名（「受付: 〇〇社 山田様がお見えです（14:00 のお約束）」）。来訪者の会社と名前と約束の有無だけを載せる（第56.9節）。 */
  private title(c: ReceptionCheckin, visit: StoredVisit | null, escalated: boolean): string {
    const who = visitorLabel(c.visitorCompany, c.visitorName);
    const tail = visit ? `${receptionTimeLabel(visit.startAt)} のお約束` : c.purpose === 'delivery' ? '配達' : 'お約束なし';
    return `${escalated ? '受付（返事がありません）' : '受付'}: ${who}がお見えです（${tail}）`;
  }

  /** 何人かに知らせ、知らせた人を返す（「受付」の知らせを切った人・止めた人には送らない）。 */
  private async notifyAll(tenantId: string, c: ReceptionCheckin, visit: StoredVisit | null, userIds: string[], escalated: boolean): Promise<string[]> {
    const { repo } = this.deps;
    const sent: string[] = [];
    const names = await this.names(tenantId);
    const hostLine = c.hostUserIds.length > 0 ? `相手: ${c.hostUserIds.map((id) => names.get(id) ?? '').filter(Boolean).join('・')}` : '相手: 分かりません（代わりの人にお知らせしています）';
    const body = [
      `[返事をする](${receptionCheckinPath(c.id)})`,
      hostLine,
      c.summary ? `用件: ${c.summary}` : '',
      c.partySize > 1 ? `人数: ${c.partySize} 人` : '',
      escalated ? '担当の方から 2 分たっても返事がないため、代わりの人にもお知らせしています。' : '',
    ].filter(Boolean).join('\n');
    for (const userId of [...new Set(userIds)]) {
      const user = await repo.findUserById(tenantId, userId);
      if (!user || user.status !== 'active') continue;
      const prefs = await repo.getUserSettings(tenantId, userId).catch(() => null);
      if (prefs?.notifications.kinds.reception === false) continue;
      await repo.createNotification({
        id: randomUUID(), tenantId, userId, kind: 'reception', title: this.title(c, visit, escalated), body: body.slice(0, 400),
        runId: null, readAt: null, createdAt: this.now().toISOString(),
      });
      sent.push(userId);
    }
    return sent;
  }

  /** 記録に、相手と返事をした人の名前、予定の時刻と案内の指示を添える。 */
  private async checkinView(tenantId: string, c: ReceptionCheckin): Promise<ReceptionCheckinView> {
    return (await this.checkinViews(tenantId, [c]))[0]!;
  }

  /** {@link checkinView} を何件かまとめて（名前と予定は 1 度に引く）。 */
  private async checkinViews(tenantId: string, list: ReceptionCheckin[]): Promise<ReceptionCheckinView[]> {
    const names = await this.names(tenantId);
    const ids = [...new Set(list.flatMap((c) => (c.visitId ? [c.visitId] : [])))];
    const visits = new Map((await this.deps.store.visitsByIds(tenantId, ids)).map((v) => [v.id, v]));
    return list.map((c) => {
      const visit = c.visitId ? visits.get(c.visitId) : undefined;
      return {
        ...c,
        hostNames: c.hostUserIds.map((id) => names.get(id) ?? GONE),
        responderName: c.response ? names.get(c.response.by) ?? GONE : null,
        visitStartAt: visit?.startAt ?? null,
        instruction: visit?.instruction ?? '',
      };
    });
  }

  /** その人が記録を見られるか（相手・知らせを受けた人・受け付けた人・受付の担当）。 */
  private async canSeeCheckin(who: ReceptionActor, c: ReceptionCheckin): Promise<boolean> {
    if (c.hostUserIds.includes(who.userId) || c.notifiedUserIds.includes(who.userId) || c.createdBy === who.userId) return true;
    return this.isDesk(who.tenantId, who.userId);
  }

  /** 会社で受付を入れていて、その人が使える（相手として知らされた人は、利用範囲の外でも自分の記録を見られる）。 */
  private async enabledFor(who: ReceptionActor, c?: ReceptionCheckin): Promise<boolean> {
    if (await this.access(who.tenantId, who.userId)) return true;
    if (!c) return false;
    return (await this.deps.repo.getTenantSettings(who.tenantId)).reception.enabled && (c.hostUserIds.includes(who.userId) || c.notifiedUserIds.includes(who.userId));
  }

  /** 1 件の記録（返事の画面）。見られなければ `null`。 */
  async checkin(who: ReceptionActor, id: string): Promise<ReceptionCheckinView | null> {
    const c = await this.deps.store.getCheckin(who.tenantId, id);
    if (!c || !(await this.enabledFor(who, c)) || !(await this.canSeeCheckin(who, c))) return null;
    return this.checkinView(who.tenantId, c);
  }

  /**
   * 担当者の返事（第56.9節）。1 回押せばよく、あとから押し直せば置き換える。
   * 受付の担当が画面で受けた来訪なら、受けた人にも返事を知らせる。
   */
  async respond(who: ReceptionActor, id: string, input: ResponseInput): Promise<{ error: string } | { checkin: ReceptionCheckinView }> {
    const c = await this.deps.store.getCheckin(who.tenantId, id);
    if (!c || !(await this.enabledFor(who, c)) || !(await this.canSeeCheckin(who, c))) return { error: '来訪の記録が見つかりません' };
    const kinds: ReceptionResponseKind[] = ['coming', 'wait', 'room', 'proxy', 'decline'];
    const kind = kinds.find((k) => k === input.kind);
    if (!kind) return { error: '返事を選んでください' };
    const minutes = kind === 'wait' ? Math.max(1, Math.min(120, Math.round(Number(input.minutes) || 5))) : null;
    const at = this.now().toISOString();
    // 押し直しても、最初の返事の時刻は変えない（返事までの時間を数えるため。第56.30.2節）
    const response = { kind, minutes, note: str(input.note, RECEPTION_LIMITS.summaryChars), by: who.userId, at, firstAt: c.response?.firstAt ?? c.response?.at ?? at };
    const outcome: ReceptionOutcome = kind === 'wait' ? 'waiting' : kind === 'decline' ? 'declined' : 'handled';
    await this.deps.store.updateCheckin(who.tenantId, id, { response, outcome });
    const next = { ...c, response, outcome };
    if (c.via === 'staff' && c.createdBy && c.createdBy !== who.userId) {
      const names = await this.names(who.tenantId);
      const visit = c.visitId ? await this.deps.store.getVisit(who.tenantId, c.visitId) : null;
      const label = visitorLabel(c.visitorCompany, c.visitorName);
      await this.deps.repo.createNotification({
        id: randomUUID(), tenantId: who.tenantId, userId: c.createdBy, kind: 'reception',
        title: `受付: ${label}への返事（${names.get(who.userId) ?? ''}）`,
        body: [`[記録を開く](${receptionCheckinPath(c.id)})`, responseText(next.response, visit?.instruction ?? '')].join('\n').slice(0, 400),
        runId: null, readAt: null, createdAt: this.now().toISOString(),
      });
    }
    return { checkin: await this.checkinView(who.tenantId, next) };
  }

  /**
   * 来訪の記録（受付の担当は全員分、ほかの人は自分が相手か知らされた記録）。新しい順。
   */
  async checkins(who: ReceptionActor, q: CheckinQuery = {}): Promise<{ checkins: ReceptionCheckinView[]; total: number } | null> {
    if (!(await this.access(who.tenantId, who.userId))) return null;
    const desk = await this.isDesk(who.tenantId, who.userId);
    const query: CheckinQuery = { ...this.todayIfInside(q), userId: desk ? undefined : who.userId, limit: Math.min(q.limit ?? 50, 200) };
    const [list, total] = await Promise.all([this.deps.store.listCheckins(who.tenantId, query), this.deps.store.countCheckins(who.tenantId, query)]);
    return { checkins: await this.checkinViews(who.tenantId, list), total };
  }

  /** 「いま社内にいるお客様」は、今日来た人だけを見る（第56.30.3節）。 */
  private todayIfInside(q: CheckinQuery): CheckinQuery {
    return q.inside ? { ...q, from: receptionDayRange(receptionDayOf(this.now())).from, to: undefined } : q;
  }

  /** 条件に合う記録を、すべて読む（新しい順）。 */
  private async allCheckins(tenantId: string, q: CheckinQuery): Promise<ReceptionCheckin[]> {
    const out: ReceptionCheckin[] = [];
    for (;;) {
      const page = await this.deps.store.listCheckins(tenantId, { ...q, limit: PAGE, offset: out.length });
      out.push(...page);
      if (page.length < PAGE || out.length >= RECEPTION_LIMITS.exportMax) return out;
    }
  }

  /**
   * 来訪の記録を CSV にする（第56.30.1節）。見られる範囲は一覧（{@link checkins}）と同じ。受付の会話は入れない。
   *
   * @returns 使えない人なら `null`
   *
   * @remarks 監査ログには件数だけを残す（来訪者の名前と、絞り込んだ言葉は残さない）
   */
  async exportCheckins(who: ReceptionActor, q: CheckinQuery = {}): Promise<{ error: string } | { csv: Uint8Array; count: number } | null> {
    if (!(await this.access(who.tenantId, who.userId))) return null;
    const desk = await this.isDesk(who.tenantId, who.userId);
    const now = this.now().toISOString();
    // 読んでいる間に増えた記録で、頁がずれないようにする
    const query: CheckinQuery = { ...this.todayIfInside(q), userId: desk ? undefined : who.userId };
    query.to = query.to && query.to < now ? query.to : new Date(Date.parse(now) + 1).toISOString();
    if ((await this.deps.store.countCheckins(who.tenantId, query)) > RECEPTION_LIMITS.exportMax) {
      return { error: `一度に書き出せるのは ${RECEPTION_LIMITS.exportMax.toLocaleString('ja-JP')} 件までです。期間を絞ってください` };
    }
    const list = await this.checkinViews(who.tenantId, await this.allCheckins(who.tenantId, query));
    const csv = await renderSheet('来訪の記録', RECEPTION_EXPORT_COLUMNS, list.map(receptionExportRow), 'csv');
    await this.deps.repo.appendAudit({
      id: randomUUID(), tenantId: who.tenantId, actorType: 'user', actorId: who.userId, action: 'reception.export',
      targetType: 'tenant', targetId: who.tenantId, detail: { count: list.length }, occurredAt: now,
    });
    return { csv, count: list.length };
  }

  /**
   * 来訪の数の振り返り（第56.30.2節）。見られる範囲は一覧と同じ。
   *
   * @param month 中身を出す月（YYYY-MM）。無い・並べていない月なら、いちばん新しい月
   * @returns 使えない人なら `null`
   */
  async summary(who: ReceptionActor, month?: string): Promise<ReceptionSummary | null> {
    const settings = await this.access(who.tenantId, who.userId);
    if (!settings) return null;
    const userId = (await this.isDesk(who.tenantId, who.userId)) ? undefined : who.userId;
    const now = this.now();
    const first = receptionMonthRange(receptionShiftMonth(receptionMonthOf(now), 1 - RECEPTION_SUMMARY_MONTHS)).from;
    const rows = await this.deps.store.monthlyCheckins(who.tenantId, { from: first, userId });
    const months = receptionMonths(rows, now, new Date(now.getTime() - (settings.retentionDays || 365) * DAY));
    const shown = months.find((m) => m.month === month)?.month ?? months.at(-1)?.month ?? receptionMonthOf(now);
    const [list, names] = await Promise.all([this.allCheckins(who.tenantId, { ...receptionMonthRange(shown), userId }), this.names(who.tenantId)]);
    return summarizeReception(shown, months, list, (id) => names.get(id) ?? GONE);
  }

  /**
   * お客様が帰った時刻を残す・取り消す（社内の画面から。第56.30.3節）。時刻を後から推測で埋めないよう、今日来た記録だけを受ける。
   *
   * @param left 帰ったなら true、間違いの取り消しなら false
   */
  async setLeft(who: ReceptionActor, id: string, left: boolean): Promise<{ error: string } | { checkin: ReceptionCheckinView }> {
    const c = await this.deps.store.getCheckin(who.tenantId, id);
    if (!c || !(await this.enabledFor(who, c)) || !(await this.canSeeCheckin(who, c))) return { error: '来訪の記録が見つかりません' };
    if (receptionDayOf(new Date(c.arrivedAt)) !== receptionDayOf(this.now())) return { error: 'お帰りの時刻は、来られた日のうちだけ残せます' };
    const leftAt = left ? c.leftAt ?? this.now().toISOString() : null;
    await this.deps.store.updateCheckin(who.tenantId, id, { leftAt });
    return { checkin: await this.checkinView(who.tenantId, { ...c, leftAt }) };
  }

  // ---- 設定（第56.15節） ----------------------------------------------------------------------

  /** 代わりの人・案内・記録を残す日数を変える（管理者と受付の担当）。 */
  async updateSettings(who: ReceptionActor, input: {
    fallbackUserIds?: unknown; guidance?: unknown; retentionDays?: unknown; voice?: unknown; speakingStyle?: unknown; dailyVoiceLimit?: unknown; persona?: unknown;
    language?: unknown; farewell?: unknown;
  }): Promise<{ error: string } | { settings: ReceptionSettings }> {
    if (!(await this.access(who.tenantId, who.userId)) || !(await this.isDesk(who.tenantId, who.userId))) {
      return { error: '受付の設定を変えられるのは、管理者と受付の担当だけです' };
    }
    const { repo } = this.deps;
    const current = (await repo.getTenantSettings(who.tenantId)).reception;
    const next: ReceptionSettings = { ...current, guidance: { ...current.guidance } };
    if (input.fallbackUserIds !== undefined) {
      next.fallbackUserIds = Array.isArray(input.fallbackUserIds) ? await this.validHosts(who.tenantId, input.fallbackUserIds) : [];
    }
    if (input.guidance && typeof input.guidance === 'object') {
      const g = input.guidance as Record<string, unknown>;
      for (const k of ['waiting', 'directions', 'fallback'] as const) {
        if (g[k] !== undefined) next.guidance[k] = typeof g[k] === 'string' ? (g[k] as string).trim().slice(0, RECEPTION_LIMITS.guidanceChars) : '';
      }
      if (g['extension'] !== undefined) next.guidance.extension = str(g['extension'], RECEPTION_LIMITS.extensionChars);
    }
    if (input.retentionDays !== undefined) {
      const d = Math.round(Number(input.retentionDays));
      if (!Number.isFinite(d) || d < RECEPTION_LIMITS.retentionMinDays || d > RECEPTION_LIMITS.retentionMaxDays) {
        return { error: `記録を残す日数は ${RECEPTION_LIMITS.retentionMinDays}〜${RECEPTION_LIMITS.retentionMaxDays} 日で入れてください` };
      }
      next.retentionDays = d;
    }
    if (input.voice !== undefined) {
      // 知らない声の名前は入れない（空なら既定の声。第56.10節）
      const v = typeof input.voice === 'string' ? input.voice.trim() : '';
      if (v && !VOICE_CHOICES.some((c) => c.name === v)) return { error: 'その声は選べません' };
      next.voice = v;
    }
    if (input.speakingStyle !== undefined) {
      next.speakingStyle = typeof input.speakingStyle === 'string' ? input.speakingStyle.trim().slice(0, RECEPTION_LIMITS.styleChars) : '';
    }
    if (input.dailyVoiceLimit !== undefined) {
      const n = Math.round(Number(input.dailyVoiceLimit));
      if (!Number.isFinite(n) || n < 0 || n > RECEPTION_LIMITS.dailyVoiceMax) return { error: `1 日に声で受ける回数は 0〜${RECEPTION_LIMITS.dailyVoiceMax} 回で入れてください` };
      next.dailyVoiceLimit = n;
    }
    if (input.persona !== undefined) {
      // 用意した人物と、登録した会社の絵だけを選べる（任意の絵の URL を出させない。第56.10節・第56.31.2節）
      const own = input.persona === RECEPTIONIST_IMAGE.id && current.imageFileId !== null;
      if (typeof input.persona !== 'string' || !(own || RECEPTIONIST_PRESETS.some((p) => p.id === input.persona))) return { error: 'その受付係は選べません' };
      next.persona = input.persona;
    }
    if (input.language !== undefined) {
      if (typeof input.language !== 'string' || !Object.hasOwn(RECEPTION_LANGUAGE_LABELS, input.language)) return { error: 'その言葉は選べません' };
      next.language = input.language as ReceptionLanguage;
    }
    if (input.farewell !== undefined) next.farewell = input.farewell === true;
    await repo.saveTenantSettings(who.tenantId, 'reception', next, who.userId);
    await repo.appendAudit({
      id: randomUUID(), tenantId: who.tenantId, actorType: 'user', actorId: who.userId, action: 'reception.settings',
      targetType: 'tenant', targetId: who.tenantId,
      detail: {
        fallback: next.fallbackUserIds.length, retentionDays: next.retentionDays, guidance: Object.values(next.guidance).filter(Boolean).length,
        voice: next.voice || null, dailyVoiceLimit: next.dailyVoiceLimit, persona: next.persona,
        language: next.language, farewell: next.farewell,
      },
      occurredAt: this.now().toISOString(),
    });
    return { settings: next };
  }

  /**
   * 会社が用意した絵を受付係にする（管理者と受付の担当。第56.31.2節）。`null` なら絵をやめ、既定の人物に戻す。
   *
   * @param fileId 保存したファイル（呼ぶ側が、画像であることと、絵の権利・写っている人の同意の印を確かめてから保存する）
   * @returns 新しい設定と、使わなくなった前の絵（呼ぶ側が消す）
   */
  async setImage(who: ReceptionActor, fileId: string | null): Promise<{ error: string } | { settings: ReceptionSettings; previous: string | null }> {
    if (!(await this.access(who.tenantId, who.userId)) || !(await this.isDesk(who.tenantId, who.userId))) {
      return { error: '受付の設定を変えられるのは、管理者と受付の担当だけです' };
    }
    const { repo } = this.deps;
    const current = (await repo.getTenantSettings(who.tenantId)).reception;
    const persona = fileId ? RECEPTIONIST_IMAGE.id : current.persona === RECEPTIONIST_IMAGE.id ? RECEPTIONIST_PRESETS[0]!.id : current.persona;
    const next: ReceptionSettings = { ...current, imageFileId: fileId, persona };
    await repo.saveTenantSettings(who.tenantId, 'reception', next, who.userId);
    await repo.appendAudit({
      id: randomUUID(), tenantId: who.tenantId, actorType: 'user', actorId: who.userId, action: fileId ? 'reception.image' : 'reception.image_delete',
      targetType: 'tenant', targetId: who.tenantId, detail: fileId ? { fileId, rightsConfirmed: true } : {}, occurredAt: this.now().toISOString(),
    });
    return { settings: next, previous: current.imageFileId };
  }

  // ---- 見回り（ワーカーから） ---------------------------------------------------------------

  /**
   * 返事の無い受付の見回り（第56.9節）。2 分で代わりの人にも知らせ、5 分で「応答なし」と残す（返事が来れば置き換わる）。
   *
   * @returns 代わりの人に知らせた数と、「応答なし」にした数
   */
  async sweep(tenantId: string, now: Date = this.now()): Promise<{ escalated: number; noResponse: number }> {
    const { store } = this.deps;
    let escalated = 0;
    let noResponse = 0;
    if (!(await this.deps.repo.getTenantSettings(tenantId)).reception.enabled) return { escalated, noResponse };
    for (const c of await store.openCheckins(tenantId)) {
      const waited = now.getTime() - Date.parse(c.arrivedAt);
      if (!c.escalatedAt && waited >= RECEPTION_LIMITS.escalateMinutes * MINUTE) {
        const desk = (await this.deskUsers(tenantId)).map((u) => u.id).filter((id) => !c.notifiedUserIds.includes(id));
        const visit = c.visitId ? await store.getVisit(tenantId, c.visitId) : null;
        const sent = await this.notifyAll(tenantId, c, visit, desk, true);
        await store.updateCheckin(tenantId, c.id, { escalatedAt: now.toISOString(), notifiedUserIds: [...c.notifiedUserIds, ...sent] });
        escalated++;
      }
      if (waited >= RECEPTION_LIMITS.noResponseMinutes * MINUTE) {
        await store.updateCheckin(tenantId, c.id, { outcome: 'noResponse' });
        noResponse++;
      }
    }
    return { escalated, noResponse };
  }

  /**
   * 記録を残す日数を過ぎた記録と予定を消す（第56.12節。Q-513）。
   *
   * @returns 消した数
   */
  async purge(tenantId: string, now: Date = this.now()): Promise<number> {
    const days = (await this.deps.repo.getTenantSettings(tenantId)).reception.retentionDays || 365;
    // 聞き取った文と受付係の言葉は 30 日で消す（Q-513）
    const cleared = await this.deps.store.clearTranscripts(tenantId, new Date(now.getTime() - RECEPTION_LIMITS.transcriptDays * DAY).toISOString());
    return cleared + await this.deps.store.purge(tenantId, new Date(now.getTime() - days * DAY).toISOString());
  }

  /**
   * カレンダーの予定から、来訪の予定の候補を作る（第56.5節。Q-508）。今日と明日の、社外の参加者がいて、オンラインの会議でなく、
   * 場所が空か会社の中（会議室の名前・会社の住所と名前を含む）の予定。本人の確かめは求めない。
   *
   * @returns 作った数と消した数
   */
  async syncCalendar(tenantId: string, now: Date = this.now()): Promise<{ added: number; removed: number }> {
    const { calendar, repo, store } = this.deps;
    let added = 0;
    let removed = 0;
    if (!calendar) return { added, removed };
    const settings = await repo.getTenantSettings(tenantId);
    if (!settings.reception.enabled) return { added, removed };
    const users = (await repo.listUsers(tenantId)).filter((u) => u.status === 'active');
    const internal = new Set(users.map((u) => u.email.split('@')[1]?.toLowerCase()).filter(Boolean) as string[]);
    const places = (await this.deps.placesOf?.(tenantId).catch(() => []) ?? []).map((p) => p.trim()).filter((p) => p.length >= 2);
    const today = receptionDayOf(now);
    const range = { from: receptionDayRange(today).from, to: new Date(Date.parse(receptionDayRange(today).to) + DAY).toISOString() };
    // 同じ会議は参加者のどのカレンダーでも同じ予定の ID なので、先に作った人の予定に相手を足す（1 つの来訪を 2 つに並べない）
    const existing = await store.listVisits(tenantId, range);
    const byEvent = new Map(existing.filter((v) => v.calendarEventId).map((v) => [v.calendarEventId!, v]));
    // 画面や秘書で入れた予定（同じ相手で、前後 30 分のもの）があれば、カレンダーからは作らない（同じ来訪を 2 つに並べない）
    const manual = existing.filter((v) => v.source !== 'calendar' && v.status !== 'cancelled');
    const typedIn = (userId: string, start: string) =>
      manual.some((m) => m.hostUserIds.includes(userId) && Math.abs(Date.parse(m.startAt) - Date.parse(start)) <= 30 * MINUTE);
    for (const u of users) {
      if (!(await this.access(tenantId, u.id))) continue;
      let events: CalendarEvent[];
      try {
        events = await calendar.list({ tenantId, userId: u.id }, range);
      } catch {
        // Google とつないでいない人・読めなかった人は飛ばす（次の見回りでもう一度）
        continue;
      }
      const keep: string[] = [];
      for (const ev of events) {
        if (!isVisitEvent(ev, internal, places) || typedIn(u.id, ev.start)) continue;
        const guests = ev.attendees.map((a) => a.toLowerCase()).filter((a) => !internal.has(a.split('@')[1] ?? ''));
        keep.push(ev.id);
        const other = byEvent.get(ev.id);
        if (other && other.hostUserIds[0] !== u.id) {
          if (!other.hostUserIds.includes(u.id) && other.hostUserIds.length < RECEPTION_LIMITS.hostMax) {
            other.hostUserIds = [...other.hostUserIds, u.id];
            await store.updateVisit(tenantId, other.id, { hostUserIds: other.hostUserIds });
          }
          continue;
        }
        const mine = other && other.hostUserIds[0] === u.id ? other : null;
        // 名刺は初めて作るときだけ引く（作った予定は、空の項目だけを埋め直す）
        const card = mine && mine.visitorName ? null : await this.deps.cardOf?.(tenantId, u.id, guests).catch(() => null) ?? null;
        const v: StoredVisit = {
          id: `rcv-${randomUUID()}`, startAt: new Date(Date.parse(ev.start)).toISOString(),
          visitorCompany: (card?.company || guests[0]?.split('@')[1] || '').slice(0, RECEPTION_LIMITS.companyChars),
          visitorName: (card?.name ?? '').slice(0, RECEPTION_LIMITS.nameChars), visitorReading: (card?.reading ?? '').slice(0, RECEPTION_LIMITS.readingChars),
          visitorEmail: (guests[0] ?? '').slice(0, RECEPTION_LIMITS.emailChars),
          partySize: Math.max(1, Math.min(guests.length, RECEPTION_LIMITS.partyMax)), hostUserIds: [u.id], instruction: '', source: 'calendar',
          calendarEventId: ev.id, note: ev.title.slice(0, RECEPTION_LIMITS.noteChars), status: 'expected', arrivedAt: null, createdBy: u.id,
          createdAt: now.toISOString(),
          // 作ってある予定は印を変えない（送った QR を効かなくしない）。新しく作るときだけ印と番号を用意する
          ...(mine ? { tokenHash: mine.tokenHash, tokenEnc: mine.tokenEnc, codeEnc: mine.codeEnc } : await this.newSecrets(tenantId, ev.start)),
        };
        try {
          if (await store.upsertCalendarVisit(tenantId, v)) {
            added++;
            byEvent.set(ev.id, v);
          }
        } catch (err) {
          this.log.warn('カレンダーの予定から来訪の予定を作れませんでした', { tenantId, err });
        }
      }
      removed += await store.pruneCalendarVisits(tenantId, u.id, range, keep);
    }
    return { added, removed };
  }
}

/** カレンダーの予定が来訪の予定の候補か（第56.5節）。 */
export function isVisitEvent(ev: CalendarEvent, internalDomains: Set<string>, places: string[]): boolean {
  if (ev.allDay) return false;
  const guests = ev.attendees.filter((a) => !internalDomains.has(a.split('@')[1]?.toLowerCase() ?? ''));
  if (guests.length === 0) return false;
  if (ONLINE.test(ev.title) || ONLINE.test(ev.location ?? '')) return false;
  const where = (ev.location ?? '').trim();
  if (!where) return true;
  return places.some((p) => where.includes(p) || p.includes(where));
}

/** 返事を、受付係・受けた人に伝える文にする。 */
export function responseText(r: { kind: ReceptionResponseKind; minutes: number | null; note: string } | null, instruction: string): string {
  if (!r) return '返事はまだありません';
  const base = r.kind === 'coming' ? 'すぐに参ります'
    : r.kind === 'wait' ? `${r.minutes ?? 5} 分ほどお待ちいただきます`
      : r.kind === 'room' ? `会議室へご案内します${instruction ? `（${instruction}）` : ''}`
        : r.kind === 'proxy' ? '代わりの者が参ります' : '本日はお会いできません（伝言を承ります）';
  return r.note ? `${base}。ひとこと: ${r.note}` : base;
}

/**
 * 来訪者のアドレスから、名刺の名前・会社・読みを引く口（名刺管理を使える人だけ。会社で共有の名刺を先、次に本人の名刺）。
 *
 * @param access 名刺管理を使えるか（`cardsAccess(repo)`）
 */
export function receptionCardOf(
  store: Pick<ContactStore, 'findByEmails'>, access: (tenantId: string, userId: string) => Promise<unknown>,
): NonNullable<ReceptionServiceDeps['cardOf']> {
  return async (tenantId, userId, emails) => {
    if (emails.length === 0 || !(await access(tenantId, userId))) return null;
    const who = { tenantId, userId };
    const hit = (await store.findByEmails(who, 'company', emails))[0] ?? (await store.findByEmails(who, 'personal', emails))[0];
    return hit ? { name: hit.name, company: hit.company, reading: hit.nameKana } : null;
  };
}

/**
 * 来訪者の会社の所在地を、会社で共有の名刺から引く口（第56.28節。受付係の一声に都道府県だけを使う）。
 * 来訪の相手の人が名刺管理を使えるときだけ、その人から見える会社で共有の名刺を引く。
 *
 * @param access 名刺管理を使えるか（`cardsAccess(repo)`）
 */
export function receptionAddressOf(
  store: Pick<ContactStore, 'findByEmails'>, access: (tenantId: string, userId: string) => Promise<unknown>,
): (tenantId: string, visit: StoredVisit) => Promise<string | null> {
  return async (tenantId, visit) => {
    if (!visit.visitorEmail) return null;
    for (const userId of visit.hostUserIds.slice(0, 3)) {
      if (!(await access(tenantId, userId))) continue;
      const hit = (await store.findByEmails({ tenantId, userId }, 'company', [visit.visitorEmail]))[0];
      if (hit?.address) return hit.address;
    }
    return null;
  };
}

/**
 * 来訪を受ける場所の名前（予約の会議室・会社の住所・会社の名前）を引く口。カレンダーの予定の場所が会社の中かを見る（第56.5節）。
 */
export function receptionPlacesOf(repo: Pick<Repository, 'getTenantSettings'>, rooms?: Pick<ReservationStore, 'listItems'>): NonNullable<ReceptionServiceDeps['placesOf']> {
  return async (tenantId) => {
    const company = (await repo.getTenantSettings(tenantId)).company;
    const items = rooms ? await rooms.listItems(tenantId).catch(() => []) : [];
    return [
      ...items.filter((i) => i.kind === 'room' && i.status === 'active').flatMap((i) => [i.name, i.location]),
      company.address, company.legalName, company.shortName,
    ].filter((p): p is string => typeof p === 'string' && p.trim().length >= 2);
  };
}
