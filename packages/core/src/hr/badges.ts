/**
 * @file 社員証の QR での打刻（仕様書 第30.6.4節・第56.27節、ADR-0172）。社員証の発行・作り直し・外すこと、
 * 受付の端末で見せた社員証からの打刻、その場の取り消し、受付係が話す声、カードの PDF、打刻の点検。
 *
 * - 社員証は台帳の従業員ごとに 1 つ（アカウントは要らない）。印は 24 バイトの乱数で、ハッシュで引き、カードを出し直すために暗号にした値を持つ
 * - QR の中身は `M2O-B1:` と印だけ（個人の情報を入れない。スマホで読んでもページは開かない）
 * - 打刻の種類は人に選ばせず、いまの打刻の状態から決める（出勤していなければ出勤、出勤中なら退勤、休憩中なら休憩の終わり。Q-522）
 * - 打刻から 10 分のうちに同じ社員証を見せても打刻しない（続けて見せたとき）
 * - 受付係の声は、決まった言葉を読み上げで作って持ち、打刻のたびに推論を使わない（Q-525）。できていなければ名前の無い声、それも無ければ声なし
 * - 端末に返すのは、呼び名（姓）・打刻の種類と時刻・声の鍵だけ。勤怠・シフト・給与は返さない（H-3）
 *
 * @remarks テナント境界: 置き場は会社ごとに絞る（不変則 I-2）
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import QRCode from 'qrcode';
import { PDFDocument, rgb, type PDFImage } from 'pdf-lib';
import { HR_BADGE_PREFIX, type AttDayType, type AttPunch, type AttPunchKind, type BadgePunchResult, type HrEmployee } from '@m2office/shared';
import { createPool } from '../repository/pool.js';
import type { Repository } from '../repository/types.js';
import type { SecretBox } from '../secrets/box.js';
import { embedJapaneseFonts } from '../files/pdf-render.js';
import type { HrStore } from './store.js';
import type { AttendanceService } from './attendance-service.js';
import type { AttendanceStore } from './attendance-store.js';
import type { TerminalService } from './terminal.js';
import { receptionMomentText, type ReceptionMoment } from '../reception/moment.js';
import { PUNCH_LABELS } from './terminal.js';
import { jstToday } from './service.js';

/** 続けて見せても打刻しない間（ミリ秒）。 */
export const BADGE_REPEAT_MS = 10 * 60_000;
/** 端末の「取り消す」を受ける間（ミリ秒。画面に出すのは 10 秒）。 */
export const BADGE_CANCEL_MS = 30_000;

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const TOKEN = /^[A-Za-z0-9_-]{32}$/;

/** 社員証の置き場。 */
export interface BadgeStore {
  /** 効いている社員証（暗号にした印と発行の日時）。 */
  activeBadge(tenantId: string, employeeId: string): Promise<{ tokenEnc: string; issuedAt: string } | null>;
  /** 印のハッシュから、効いている社員証の従業員を引く。 */
  badgeByHash(tenantId: string, tokenHash: string): Promise<string | null>;
  /** 社員証を作る（前の社員証は外す）。 */
  saveBadge(tenantId: string, b: { id: string; employeeId: string; tokenHash: string; tokenEnc: string }, by: string): Promise<void>;
  revokeBadge(tenantId: string, employeeId: string, by: string): Promise<boolean>;
  /** 効いている社員証の一覧。 */
  listBadges(tenantId: string): Promise<{ employeeId: string; issuedAt: string }[]>;
  hasVoice(tenantId: string, key: string): Promise<boolean>;
  getVoice(tenantId: string, key: string): Promise<Uint8Array | null>;
  /** 声を持つ。`day` はその日の一声の声に付ける日付（第56.28節）。 */
  putVoice(tenantId: string, key: string, employeeId: string | null, wav: Uint8Array, day?: string): Promise<void>;
  deleteVoices(tenantId: string, employeeId: string): Promise<void>;
  /** その日の一声（場面 → 文の並び）。 */
  getGreetings(tenantId: string, day: string): Promise<GreetingLines | null>;
  /** その日の一声を持つ（前の日までの一声は消す）。 */
  saveGreetings(tenantId: string, day: string, lines: GreetingLines): Promise<void>;
  /** 前の日までの一声の声を消す。 */
  dropDailyVoices(tenantId: string, day: string): Promise<void>;
  close?(): Promise<void>;
}

/** PostgreSQL の社員証の置き場。問い合わせごとに会社を設定し、行単位の制限で絞る（移行 241）。 */
export class PostgresBadgeStore implements BadgeStore {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 2, name: 'hr/badges' });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  /** 会社を設定して問い合わせを順に流す（1 つのトランザクション）。最後の問い合わせの行を返す。 */
  private async q<T extends pg.QueryResultRow>(tenantId: string, text: string, params: unknown[] = [], more: [string, unknown[]][] = []): Promise<T[]> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
      let rows = (await client.query<T>(text, params as never[])).rows;
      for (const [t, p] of more) rows = (await client.query<T>(t, p as never[])).rows;
      await client.query('commit');
      return rows;
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async activeBadge(tenantId: string, employeeId: string): Promise<{ tokenEnc: string; issuedAt: string } | null> {
    const rows = await this.q<{ tokenEnc: string; issuedAt: string }>(tenantId,
      `select token_enc as "tokenEnc", to_json(issued_at) #>> '{}' as "issuedAt" from hr_badges where tenant_id = $1 and employee_id = $2 and status = 'active'`, [tenantId, employeeId]);
    return rows[0] ?? null;
  }

  async badgeByHash(tenantId: string, tokenHash: string): Promise<string | null> {
    const rows = await this.q<{ id: string }>(tenantId,
      `select employee_id as id from hr_badges where tenant_id = $1 and token_hash = $2 and status = 'active'`, [tenantId, tokenHash]);
    return rows[0]?.id ?? null;
  }

  async saveBadge(tenantId: string, b: { id: string; employeeId: string; tokenHash: string; tokenEnc: string }, by: string): Promise<void> {
    await this.q(tenantId,
      `update hr_badges set status = 'revoked', revoked_by = $3, revoked_at = now() where tenant_id = $1 and employee_id = $2 and status = 'active'`, [tenantId, b.employeeId, by],
      [[`insert into hr_badges (id, tenant_id, employee_id, token_hash, token_enc, issued_by) values ($1,$2,$3,$4,$5,$6)`, [b.id, tenantId, b.employeeId, b.tokenHash, b.tokenEnc, by]]]);
  }

  async revokeBadge(tenantId: string, employeeId: string, by: string): Promise<boolean> {
    const rows = await this.q<{ id: string }>(tenantId,
      `update hr_badges set status = 'revoked', revoked_by = $3, revoked_at = now() where tenant_id = $1 and employee_id = $2 and status = 'active' returning id`, [tenantId, employeeId, by]);
    return rows.length > 0;
  }

  async listBadges(tenantId: string): Promise<{ employeeId: string; issuedAt: string }[]> {
    return this.q<{ employeeId: string; issuedAt: string }>(tenantId,
      `select employee_id as "employeeId", to_json(issued_at) #>> '{}' as "issuedAt" from hr_badges where tenant_id = $1 and status = 'active'`, [tenantId]);
  }

  async hasVoice(tenantId: string, key: string): Promise<boolean> {
    return (await this.q<{ k: string }>(tenantId, `select key as k from hr_badge_voices where tenant_id = $1 and key = $2`, [tenantId, key])).length > 0;
  }

  async getVoice(tenantId: string, key: string): Promise<Uint8Array | null> {
    const rows = await this.q<{ wav: Buffer }>(tenantId, `select wav from hr_badge_voices where tenant_id = $1 and key = $2`, [tenantId, key]);
    return rows[0] ? new Uint8Array(rows[0].wav) : null;
  }

  async putVoice(tenantId: string, key: string, employeeId: string | null, wav: Uint8Array, day?: string): Promise<void> {
    await this.q(tenantId, `insert into hr_badge_voices (tenant_id, key, employee_id, wav, day) values ($1,$2,$3,$4,$5)
      on conflict (tenant_id, key) do update set wav = excluded.wav, day = excluded.day, created_at = now()`, [tenantId, key, employeeId, Buffer.from(wav), day ?? null]);
  }

  async deleteVoices(tenantId: string, employeeId: string): Promise<void> {
    await this.q(tenantId, `delete from hr_badge_voices where tenant_id = $1 and employee_id = $2`, [tenantId, employeeId]);
  }

  async getGreetings(tenantId: string, day: string): Promise<GreetingLines | null> {
    const rows = await this.q<{ lines: GreetingLines }>(tenantId, `select lines from hr_daily_greetings where tenant_id = $1 and day = $2`, [tenantId, day]);
    return rows[0]?.lines ?? null;
  }

  async saveGreetings(tenantId: string, day: string, lines: GreetingLines): Promise<void> {
    await this.q(tenantId, `insert into hr_daily_greetings (tenant_id, day, lines) values ($1,$2,$3)
      on conflict (tenant_id, day) do update set lines = excluded.lines, made_at = now()`, [tenantId, day, JSON.stringify(lines)],
    [[`delete from hr_daily_greetings where tenant_id = $1 and day < $2`, [tenantId, day]]]);
  }

  async dropDailyVoices(tenantId: string, day: string): Promise<void> {
    await this.q(tenantId, `delete from hr_badge_voices where tenant_id = $1 and day < $2`, [tenantId, day]);
  }
}

/** メモリの社員証の置き場（テスト用）。 */
export class MemoryBadgeStore implements BadgeStore {
  readonly badges: { tenantId: string; id: string; employeeId: string; tokenHash: string; tokenEnc: string; status: 'active' | 'revoked'; issuedAt: string }[] = [];
  readonly voices = new Map<string, { employeeId: string | null; wav: Uint8Array; day?: string }>();
  readonly greetings = new Map<string, GreetingLines>();

  async activeBadge(tenantId: string, employeeId: string) {
    const b = this.badges.find((x) => x.tenantId === tenantId && x.employeeId === employeeId && x.status === 'active');
    return b ? { tokenEnc: b.tokenEnc, issuedAt: b.issuedAt } : null;
  }
  async badgeByHash(tenantId: string, tokenHash: string) {
    return this.badges.find((x) => x.tenantId === tenantId && x.tokenHash === tokenHash && x.status === 'active')?.employeeId ?? null;
  }
  async saveBadge(tenantId: string, b: { id: string; employeeId: string; tokenHash: string; tokenEnc: string }) {
    await this.revokeBadge(tenantId, b.employeeId);
    this.badges.push({ tenantId, ...b, status: 'active', issuedAt: new Date().toISOString() });
  }
  async revokeBadge(tenantId: string, employeeId: string) {
    const b = this.badges.find((x) => x.tenantId === tenantId && x.employeeId === employeeId && x.status === 'active');
    if (b) b.status = 'revoked';
    return !!b;
  }
  async listBadges(tenantId: string) {
    return this.badges.filter((x) => x.tenantId === tenantId && x.status === 'active').map((x) => ({ employeeId: x.employeeId, issuedAt: x.issuedAt }));
  }
  async hasVoice(tenantId: string, key: string) {
    return this.voices.has(`${tenantId}|${key}`);
  }
  async getVoice(tenantId: string, key: string) {
    return this.voices.get(`${tenantId}|${key}`)?.wav ?? null;
  }
  async putVoice(tenantId: string, key: string, employeeId: string | null, wav: Uint8Array, day?: string) {
    this.voices.set(`${tenantId}|${key}`, { employeeId, wav, ...(day ? { day } : {}) });
  }
  async deleteVoices(tenantId: string, employeeId: string) {
    for (const [k, v] of this.voices) if (k.startsWith(`${tenantId}|`) && v.employeeId === employeeId) this.voices.delete(k);
  }
  async getGreetings(tenantId: string, day: string) {
    return this.greetings.get(`${tenantId}|${day}`) ?? null;
  }
  async saveGreetings(tenantId: string, day: string, lines: GreetingLines) {
    for (const k of this.greetings.keys()) if (k.startsWith(`${tenantId}|`) && k.slice(tenantId.length + 1) < day) this.greetings.delete(k);
    this.greetings.set(`${tenantId}|${day}`, lines);
  }
  async dropDailyVoices(tenantId: string, day: string) {
    for (const [k, v] of this.voices) if (k.startsWith(`${tenantId}|`) && v.day && v.day < day) this.voices.delete(k);
  }
}

/** 名前の前の部分（姓）。空白が無ければ名前のまま。 */
export function familyName(name: string): string {
  return name.trim().split(/[\s\u3000]+/)[0] ?? '';
}

/**
 * 受付の端末で呼ぶ名前（画面に出す。第30.6.4節、ADR-0174）。台帳の呼び名を書いたとおりに使い、無ければ氏名の姓に「さん」を付ける。
 * フルネームは出さない。
 *
 * @param e 従業員
 * @returns 敬称まで入った呼び名（「はなちゃん」「山田さん」）
 */
export function badgeCallName(e: Pick<HrEmployee, 'name' | 'callName'>): string {
  return e.callName?.trim() || `${familyName(e.name)}さん`;
}

/** 端末で見せる打刻の種類（打刻の状態から決める。Q-522）。 */
export function badgePunchKind(state: 'off' | 'working' | 'break'): AttPunchKind {
  return state === 'off' ? 'in' : state === 'break' ? 'break_end' : 'out';
}

/** 受付係が話す決まった文（呼び名が空なら名前を入れない）。その日の一声ができる前と、作れない会社で使う。 */
export function badgeGreeting(kind: AttPunchKind, call: string, repeat = false): string {
  if (repeat) return `さきほど${PUNCH_LABELS[kind]}を記録しました。`;
  const who = call ? `${call}さん、` : '';
  return kind === 'in' ? `${who}おはようございます。今日もよろしくお願いします。`
    : kind === 'out' ? `${who}お疲れさまでした。`
      : `${who}おかえりなさい。`;
}

// ---- その日の一声（第56.28節） --------------------------------------------------------------

/** 一声の場面。 */
export type GreetingSlot = 'in_early' | 'in_morning' | 'in_day' | 'in_night' | 'out_day' | 'out_evening' | 'out_late' | 'break_end';

/** 場面ごとの一声の文の並び。 */
export type GreetingLines = Partial<Record<GreetingSlot, string[]>>;

/** 場面の説明（一声を作る推論に渡す）。 */
export const GREETING_SLOTS: Record<GreetingSlot, string> = {
  in_early: '早朝（5〜7 時）の出勤',
  in_morning: '朝（7〜11 時）の出勤',
  in_day: '昼（11〜17 時）の出勤（遅番など）',
  in_night: '夕方から夜（17 時から）の出勤（夜勤など）',
  out_day: '昼から夕方の前（17 時まで）の退勤（早番・半日など）',
  out_evening: '夕方（17〜20 時）の退勤',
  out_late: '夜遅く（20 時から）の退勤',
  break_end: '休憩から戻ったとき',
};

/** 1 つの一声の長さの上限（字）。 */
const GREETING_MAX = 45;

/** 打刻の種類と時（日本の時刻）から、一声の場面を決める。 */
export function greetingSlot(kind: AttPunchKind, hour: number): GreetingSlot {
  if (kind === 'in') return hour >= 5 && hour < 7 ? 'in_early' : hour >= 7 && hour < 11 ? 'in_morning' : hour >= 11 && hour < 17 ? 'in_day' : 'in_night';
  if (kind === 'out') return hour >= 5 && hour < 17 ? 'out_day' : hour >= 17 && hour < 20 ? 'out_evening' : 'out_late';
  return 'break_end';
}

/** 一声の日付（日本の時刻で、朝 4 時に切り替える。夜遅くの退勤は前の日の一声を使う）。 */
export function greetingDay(now: Date): string {
  return new Date(now.getTime() + 9 * 3_600_000 - 4 * 3_600_000).toISOString().slice(0, 10);
}

/** 一声を作る推論への指示と、渡す様子。名前や個人の情報は入れない。 */
export function greetingPrompt(m: ReceptionMoment): { system: string; user: string } {
  return {
    system: [
      'あなたは会社の受付係です。社員が受付の端末で社員証をかざして出勤・退勤したときに、同じ会社の仲間として一声かけます。',
      '今日一日に使う一声を、場面ごとに 2 つずつ作ります。',
      '決まり:',
      `- 声に出す 1〜2 文で、${GREETING_MAX} 字まで。「〇〇さん、」の後に続けて自然な言い方にする（名前は書かない）。`,
      '- 場面に合う挨拶（出勤なら時間帯に合う挨拶、退勤ならねぎらい、休憩の終わりなら「おかえりなさい」など）に、様子（天気・季節・曜日・休み・時間帯）に合う一言を添える。例:「雨の中の出勤、ご苦労さまです。」「遅くまでお疲れさまでした。ゆっくり休んでくださいね。」',
      '- 同じ場面の 2 つは違う言い方にする。毎回天気に触れなくてよい。',
      '- 一人ひとりのこと（遅刻・残業・休み・体調・誕生日・家族・仕事の中身）には触れない。だれが聞いても困らないことだけにする。',
      '- 様子に書いていないことを推測で言わない。天気が「分からない」ときは、天気・日差し・晴れ・雨・雪・風には触れない（季節の寒さ・暑さはよい）。',
      '- 丁寧だが堅すぎない、仲間への言葉。絵文字・記号・かっこは使わない。',
      '答えは JSON だけ。',
    ].join('\n'),
    user: `今日の様子:\n${receptionMomentText(m, false)}\n\n場面:\n${Object.entries(GREETING_SLOTS).map(([k, v]) => `- ${k}: ${v}`).join('\n')}`,
  };
}

/** 一声の答えの形（JSON Schema）。 */
export const GREETING_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: Object.fromEntries(Object.keys(GREETING_SLOTS).map((k) => [k, { type: 'array', items: { type: 'string' } }])),
  required: Object.keys(GREETING_SLOTS),
};

/** 推論の答えから、使える一声だけを取り出す（形の崩れ・長すぎ・名前の入れ忘れの印を除く）。 */
export function cleanGreetingLines(raw: unknown): GreetingLines {
  const out: GreetingLines = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const slot of Object.keys(GREETING_SLOTS) as GreetingSlot[]) {
    const list = (raw as Record<string, unknown>)[slot];
    if (!Array.isArray(list)) continue;
    const ok = list
      .filter((x): x is string => typeof x === 'string')
      .map((x) => x.replace(/\s+/g, ' ').trim())
      .filter((x) => x && [...x].length <= GREETING_MAX && !/[〇○]|さん、|[{}<>「」()（）]/.test(x))
      .slice(0, 3);
    if (ok.length) out[slot] = ok;
  }
  return out;
}

/** JSON の答えを読む（前後のかこみを許す）。読めなければ `null`。 */
function parseJson(text: string): unknown {
  const s = text.replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
  try { return JSON.parse(s); } catch { return null; }
}

/**
 * 社員証の打刻のおかしさ（締めの前の点検に足す。第30.6.4節・Q-524）。
 *
 * @param type その日の種類（勤務日・休み・法定休日）
 * @param punches その日に始まった勤務の打刻
 * @returns 点検の指摘（なりすましの手がかり）
 */
export function badgePunchIssues(type: AttDayType, punches: AttPunch[]): string[] {
  const badge = punches.filter((p) => p.source === 'reception');
  if (!badge.length) return [];
  const issues: string[] = [];
  if (type !== 'workday') issues.push('社員証の打刻が休みの日にあります');
  const hour = (at: string) => new Date(Date.parse(at) + 9 * 3_600_000).getUTCHours();
  if (badge.some((p) => hour(p.at) >= 22 || hour(p.at) < 5)) issues.push('社員証の打刻が深夜にあります');
  const own = punches.filter((p) => p.source === 'screen' || p.source === 'mobile' || p.source === 'secretary' || p.source === 'terminal');
  if (badge.some((b) => own.some((o) => Math.abs(Date.parse(o.at) - Date.parse(b.at)) <= BADGE_REPEAT_MS))) {
    issues.push('同じ 10 分にスマホなどと受付の端末の両方から打刻があります');
  }
  return issues;
}

/** 処理に要るもの。 */
export interface BadgeServiceDeps {
  store: BadgeStore;
  repo: Repository;
  hrStore: Pick<HrStore, 'getEmployee' | 'listEmployees'>;
  attendance: Pick<AttendanceService, 'state' | 'punch'>;
  punches: Pick<AttendanceStore, 'lastPunch' | 'replacePunches'>;
  terminals: Pick<TerminalService, 'checkPin'>;
  /** 印を暗号にする箱（ADR-0007） */
  box: Pick<SecretBox, 'encrypt' | 'decrypt'>;
  /** 受付係の声の名前（読み上げを使えない会社・AI の方針で外へ出せない会社は `null`）。 */
  voiceOf?(tenantId: string): Promise<string | null>;
  /** 文を読み上げる（24 kHz の WAV）。作れなければ `null`。 */
  speak?(tenantId: string, voice: string, text: string): Promise<Uint8Array | null>;
  /** その時の様子（第56.28節）。無ければ一声は決まった文だけ。 */
  momentOf?(tenantId: string): Promise<ReceptionMoment>;
  /** 一声を作る推論（答えの JSON の文字列）。作れなければ `null`。 */
  write?(tenantId: string, system: string, user: string, schema: Record<string, unknown>): Promise<string | null>;
  /** 顔写真（カードに載せる）。 */
  photoOf?(tenantId: string, employeeId: string): Promise<{ bytes: Uint8Array; mime: string } | null>;
  now?(): Date;
}

/**
 * 社員証の QR での打刻。
 */
export class BadgeService {
  /** 端末で打った打刻（取り消しを受けるため 1 分だけ覚える）。 */
  private readonly recent = new Map<string, { tenantId: string; employeeId: string; deviceId: string; at: number }>();
  /** 作っている声（同じ声を重ねて作らない）。 */
  private readonly making = new Set<string>();
  /** その日の一声の用意（会社ごとに、日付・試した時刻・できたか）。 */
  private readonly days = new Map<string, { day: string; at: number; done: boolean; running: boolean }>();
  /** 同じ場面の一声の順番（続けて打刻した人に、もう 1 つの一声を使う）。 */
  private readonly turns = new Map<string, number>();

  constructor(readonly deps: BadgeServiceDeps) {}

  private now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }

  /** 会社が社員証の打刻を許しているか（人事・給与が入っていること）。 */
  async allowed(tenantId: string): Promise<{ badgePin: boolean } | null> {
    const hr = (await this.deps.repo.getTenantSettings(tenantId)).hr;
    return hr.enabled && hr.terminal.badgeAllowed ? { badgePin: hr.terminal.badgePin } : null;
  }

  /** 効いている社員証の一覧（従業員の ID と発行の日時）。 */
  list(tenantId: string): Promise<{ employeeId: string; issuedAt: string }[]> {
    return this.deps.store.listBadges(tenantId);
  }

  /**
   * 社員証を発行する（作り直すと前の社員証は使えなくなる）。人事区画の人から。
   *
   * @remarks 危険度: 低（打刻の手段を作る。社外への送信もお金の確定も無い。ADR-0028）
   */
  async issue(tenantId: string, userId: string, employeeId: string): Promise<{ issuedAt: string } | { error: string; status: number }> {
    const e = await this.deps.hrStore.getEmployee(tenantId, employeeId);
    if (!e) return { error: '従業員が見つかりません', status: 404 };
    if (!this.active(e)) return { error: '在籍していない人には発行できません', status: 409 };
    const before = await this.deps.store.activeBadge(tenantId, employeeId);
    const token = randomBytes(24).toString('base64url');
    await this.deps.store.saveBadge(tenantId, { id: randomUUID(), employeeId, tokenHash: hash(token), tokenEnc: this.deps.box.encrypt(token) }, userId);
    await this.audit(tenantId, userId, before ? 'hr.badge.reissue' : 'hr.badge.issue', employeeId);
    void this.prepareVoices(tenantId, e).catch(() => undefined);
    return { issuedAt: (await this.deps.store.activeBadge(tenantId, employeeId))?.issuedAt ?? this.now().toISOString() };
  }

  /** 在籍していて社員証の無い人に、まとめて発行する。 */
  async issueMissing(tenantId: string, userId: string): Promise<number> {
    const have = new Set((await this.deps.store.listBadges(tenantId)).map((b) => b.employeeId));
    let n = 0;
    for (const e of await this.deps.hrStore.listEmployees(tenantId)) {
      if (have.has(e.id) || !this.active(e)) continue;
      if (!('error' in (await this.issue(tenantId, userId, e.id)))) n++;
    }
    return n;
  }

  /** 社員証を外す（その場で使えなくなる）。 */
  async revoke(tenantId: string, userId: string, employeeId: string): Promise<boolean> {
    const ok = await this.deps.store.revokeBadge(tenantId, employeeId, userId);
    if (ok) {
      await this.deps.store.deleteVoices(tenantId, employeeId);
      await this.audit(tenantId, userId, 'hr.badge.revoke', employeeId);
    }
    return ok;
  }

  /** 社員証の QR の中身（`M2O-B1:` と印）。無ければ `null`。 */
  async qrText(tenantId: string, employeeId: string): Promise<string | null> {
    const b = await this.deps.store.activeBadge(tenantId, employeeId);
    if (!b) return null;
    try { return `${HR_BADGE_PREFIX}${this.deps.box.decrypt(b.tokenEnc)}`; } catch { return null; }
  }

  /** 在籍しているか（退職日の翌日からは使えない）。 */
  private active(e: HrEmployee): boolean {
    return e.status === 'active' && (!e.leftOn || e.leftOn >= jstToday(this.now()));
  }

  /**
   * 受付の端末で見せた社員証で打刻する（端末から）。
   *
   * @param device 受付の端末
   * @param raw カメラが読んだ QR の中身
   * @param pin 会社が番号も求めるときの 4 桁の番号（まだ聞いていなければ未定義）
   * @returns 打刻の結果。`unknown` は知らない・外した社員証（端末の試しすぎに数える）
   */
  async punchByBadge(tenantId: string, device: { id: string; name: string }, raw: unknown, pin?: unknown): Promise<BadgePunchResult | { error: string; status: number; unknown?: true }> {
    const allowed = await this.allowed(tenantId);
    if (!allowed) return { error: '社員証の打刻は使っていません', status: 403 };
    const text = typeof raw === 'string' ? raw.trim() : '';
    const token = text.startsWith(HR_BADGE_PREFIX) ? text.slice(HR_BADGE_PREFIX.length) : '';
    const employeeId = TOKEN.test(token) ? await this.deps.store.badgeByHash(tenantId, hash(token)) : null;
    const e = employeeId ? await this.deps.hrStore.getEmployee(tenantId, employeeId) : null;
    if (!e || !this.active(e)) return { error: 'この社員証は使えません', status: 404, unknown: true };
    const call = badgeCallName(e);
    if (allowed.badgePin) {
      if (pin === undefined || pin === null || pin === '') return { status: 'pin', name: call };
      const ok = await this.deps.terminals.checkPin(tenantId, e, pin);
      if ('error' in ok) return { error: ok.status === 404 ? '番号が決まっていません。担当者に伝えてください' : ok.error, status: ok.status };
    }
    const now = this.now().getTime();
    const last = await this.deps.punches.lastPunch(tenantId, e.id);
    if (last && now - Date.parse(last.at) < BADGE_REPEAT_MS) {
      const line = badgeGreeting(last.kind, '', true);
      const voice = await this.voiceName(tenantId);
      const key = voice ? await this.clip(tenantId, voice, line, null) : null;
      return { status: 'repeat', name: call, label: PUNCH_LABELS[last.kind], at: last.at, line, voices: key ? [key] : [] };
    }
    const kind = badgePunchKind((await this.deps.attendance.state(tenantId, e.id)).state);
    const r = await this.deps.attendance.punch(tenantId, `reception:${device.id}`, e, kind, 'reception', device.id);
    if ('error' in r) return { error: r.error, status: 409 };
    for (const [id, v] of this.recent) if (now - v.at > 60_000) this.recent.delete(id);
    this.recent.set(r.punch.id, { tenantId, employeeId: e.id, deviceId: device.id, at: now });
    const said = await this.greetingFor(tenantId, e, kind);
    return { status: 'punched', punchId: r.punch.id, name: call, label: PUNCH_LABELS[kind], at: r.punch.at, ...said };
  }

  /**
   * 端末で打った打刻を取り消す（打った端末から、30 秒のうち）。取り消しは直した記録として残す（第30.6.1節）。
   */
  async cancel(tenantId: string, deviceId: string, punchId: unknown): Promise<boolean> {
    const r = typeof punchId === 'string' ? this.recent.get(punchId) : undefined;
    if (!r || r.tenantId !== tenantId || r.deviceId !== deviceId || this.now().getTime() - r.at > BADGE_CANCEL_MS) return false;
    const n = await this.deps.punches.replacePunches(tenantId, r.employeeId, [punchId as string], `reception:${deviceId}`);
    this.recent.delete(punchId as string);
    if (n > 0) await this.audit(tenantId, `reception:${deviceId}`, 'hr.badge.punch_cancel', r.employeeId);
    return n > 0;
  }

  // ---- 受付係の声（Q-525） -----------------------------------------------------------------

  /** 声の置き場の鍵（声の名前と文で決まる。名前や声が変われば別の鍵になり、作り直す）。 */
  private static key(voice: string, text: string): string {
    return hash(`${voice}|${text}`).slice(0, 40);
  }

  /** 受付係の声の名前。読み上げを使えなければ `null`。 */
  private async voiceName(tenantId: string): Promise<string | null> {
    if (!this.deps.voiceOf || !this.deps.speak) return null;
    return this.deps.voiceOf(tenantId).catch(() => null);
  }

  /** 名前の声の文（呼び名を書いたとおりに。無ければ、読み違えないよう、ふりがなの姓で作る）。 */
  private static nameText(e: HrEmployee): string {
    const own = e.callName?.trim();
    return `${own || `${familyName(e.kana) || familyName(e.name)}さん`}、`;
  }

  /**
   * 呼び名を変えたときに、名前の声を作り直しておく（社員証を発行している人だけ。次の打刻で名前の声が抜けないように）。
   *
   * @remarks 危険度: write-internal（会社の AI で読み上げの声を作って持つ。渡すのは呼び名だけ）
   */
  async prepareName(tenantId: string, e: HrEmployee): Promise<void> {
    if (!(await this.allowed(tenantId)) || !(await this.qrText(tenantId, e.id))) return;
    const voice = await this.voiceName(tenantId);
    if (!voice) return;
    const text = BadgeService.nameText(e);
    const key = BadgeService.key(voice, text);
    if (!(await this.deps.store.hasVoice(tenantId, key))) await this.make(tenantId, voice, text, e.id, key);
  }

  /**
   * 打刻した人にかける一声と、続けて流す声（名前の声と一声の声）。
   * その日の一声の声ができていなければ、決まった文にする（画面の文と声を食い違わせない）。
   */
  private async greetingFor(tenantId: string, e: HrEmployee, kind: AttPunchKind): Promise<{ line: string; voices: string[] }> {
    void this.prepareDay(tenantId).catch(() => undefined);
    const now = this.now();
    const day = greetingDay(now);
    const slot = greetingSlot(kind, new Date(now.getTime() + 9 * 3_600_000).getUTCHours());
    const list = (await this.deps.store.getGreetings(tenantId, day).catch(() => null))?.[slot] ?? [];
    const turn = `${tenantId}|${day}|${slot}`;
    const n = this.turns.get(turn) ?? 0;
    const picked = list.length ? list[n % list.length]! : null;
    if (picked) this.turns.set(turn, n + 1);
    const voice = await this.voiceName(tenantId);
    if (!voice) return { line: picked ?? badgeGreeting(kind, ''), voices: [] };
    const pickedKey = picked && (await this.deps.store.hasVoice(tenantId, BadgeService.key(voice, picked))) ? BadgeService.key(voice, picked) : null;
    const line = pickedKey ? picked! : badgeGreeting(kind, '');
    const lineKey = pickedKey ?? (await this.clip(tenantId, voice, line, null));
    const nameKey = await this.clip(tenantId, voice, BadgeService.nameText(e), e.id);
    return { line, voices: [nameKey, lineKey].filter((k): k is string => !!k) };
  }

  /**
   * その日の一声を用意する（無ければ推論で作り、声にして持つ。第56.28節）。出退勤に使う端末が設定を読みに来たときと、打刻のときに呼ぶ。
   * 作れなかったときは 30 分あけて試し直す（推論の費用を重ねない）。
   *
   * @remarks 危険度: write-internal（会社の AI で文と声を作って持つ。推論に渡すのはその時の様子だけで、名前は渡さない）
   */
  async prepareDay(tenantId: string): Promise<void> {
    const now = this.now().getTime();
    const day = greetingDay(this.now());
    const s = this.days.get(tenantId);
    if (s && s.day === day && (s.done || s.running || now - s.at < 30 * 60_000)) return;
    if (!(await this.allowed(tenantId))) return;
    const state = { day, at: now, done: false, running: true };
    this.days.set(tenantId, state);
    try {
      let lines = await this.deps.store.getGreetings(tenantId, day);
      if (!lines && this.deps.momentOf && this.deps.write) {
        const p = greetingPrompt(await this.deps.momentOf(tenantId));
        const text = await this.deps.write(tenantId, p.system, p.user, GREETING_SCHEMA).catch(() => null);
        const clean = text ? cleanGreetingLines(parseJson(text)) : {};
        if (Object.keys(clean).length) {
          await this.deps.store.saveGreetings(tenantId, day, clean);
          lines = clean;
        }
      }
      if (!lines) return;
      const voice = await this.voiceName(tenantId);
      let missing = 0;
      if (voice) {
        for (const text of Object.values(lines).flat()) {
          const key = BadgeService.key(voice, text);
          if (await this.deps.store.hasVoice(tenantId, key)) continue;
          await this.make(tenantId, voice, text, null, key, day);
          if (!(await this.deps.store.hasVoice(tenantId, key))) missing += 1;
        }
        await this.deps.store.dropDailyVoices(tenantId, day);
      }
      state.done = missing === 0;
    } finally {
      state.running = false;
      state.at = this.now().getTime();
    }
  }

  /** 声があれば鍵を返す。無ければ裏で作り始めて `null`。 */
  private async clip(tenantId: string, voice: string, text: string, employeeId: string | null): Promise<string | null> {
    const key = BadgeService.key(voice, text);
    if (await this.deps.store.hasVoice(tenantId, key)) return key;
    void this.make(tenantId, voice, text, employeeId, key);
    return null;
  }

  private async make(tenantId: string, voice: string, text: string, employeeId: string | null, key: string, day?: string): Promise<void> {
    const id = `${tenantId}|${key}`;
    if (this.making.has(id) || !this.deps.speak) return;
    this.making.add(id);
    try {
      const wav = await this.deps.speak(tenantId, voice, text).catch(() => null);
      if (wav) await this.deps.store.putVoice(tenantId, key, employeeId, wav, day);
    } finally {
      this.making.delete(id);
    }
  }

  /** 発行したときに、その人の名前の声と、名前の無い決まった声を作っておく（一声は 1 日ごとに作る）。 */
  async prepareVoices(tenantId: string, e: HrEmployee): Promise<void> {
    const voice = await this.voiceName(tenantId);
    if (!voice) return;
    const texts: [string, string | null][] = [[BadgeService.nameText(e), e.id]];
    for (const kind of ['in', 'out', 'break_end'] as const) texts.push([badgeGreeting(kind, ''), null], [badgeGreeting(kind, '', true), null]);
    for (const [text, who] of texts) {
      const key = BadgeService.key(voice, text);
      if (!(await this.deps.store.hasVoice(tenantId, key))) await this.make(tenantId, voice, text, who, key);
    }
    void this.prepareDay(tenantId).catch(() => undefined);
  }

  /** 端末で鳴らす声（鍵から）。 */
  voice(tenantId: string, key: string): Promise<Uint8Array | null> {
    return /^[0-9a-f]{40}$/.test(key) ? this.deps.store.getVoice(tenantId, key) : Promise.resolve(null);
  }

  // ---- カード（Q-526） -----------------------------------------------------------------------

  /**
   * 社員証のカードの PDF（名刺の大きさ 91 × 55 mm を、A4 に 2 列 × 5 段の 10 枚）。社員証の無い人は飛ばす。
   *
   * @param company カードの上に出す会社の名前
   */
  async cardsPdf(tenantId: string, employeeIds: string[], company: string): Promise<Uint8Array | null> {
    const cards: { name: string; code: string; qr: string; photo: { bytes: Uint8Array; mime: string } | null }[] = [];
    for (const id of employeeIds.slice(0, 500)) {
      const e = await this.deps.hrStore.getEmployee(tenantId, id);
      const qr = e && this.active(e) ? await this.qrText(tenantId, id) : null;
      if (!e || !qr) continue;
      cards.push({ name: e.name, code: e.code, qr, photo: this.deps.photoOf ? await this.deps.photoOf(tenantId, id).catch(() => null) : null });
    }
    if (!cards.length) return null;
    return renderBadgeCards(cards, company);
  }

  private async audit(tenantId: string, actor: string, action: string, employeeId: string): Promise<void> {
    await this.deps.repo.appendAudit({
      id: randomUUID(), tenantId, actorType: actor.startsWith('reception:') ? 'system' : 'user', actorId: actor, action,
      targetType: 'hr_employee', targetId: employeeId, detail: {}, occurredAt: this.now().toISOString(),
    });
  }
}

/** 名刺の大きさ（91 × 55 mm）と A4 の並べ方。 */
const CARD = { width: 258, height: 156 };
const A4 = { width: 595.28, height: 841.89 };
const COLS = 2;
const ROWS = 5;

/**
 * 社員証のカードを A4 に並べた PDF を作る。切り取り線の代わりに、薄い枠を描く。
 */
export async function renderBadgeCards(
  cards: { name: string; code: string; qr: string; photo: { bytes: Uint8Array; mime: string } | null }[], company: string,
): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle('社員証');
  const { font, fit } = await embedJapaneseFonts(pdf, 'bold');
  const mx = (A4.width - CARD.width * COLS) / 2;
  const my = (A4.height - CARD.height * ROWS) / 2;
  let page = pdf.addPage([A4.width, A4.height]);
  for (const [i, card] of cards.entries()) {
    if (i > 0 && i % (COLS * ROWS) === 0) page = pdf.addPage([A4.width, A4.height]);
    const slot = i % (COLS * ROWS);
    const x0 = mx + (slot % COLS) * CARD.width;
    const y0 = A4.height - my - (Math.floor(slot / COLS) + 1) * CARD.height;
    page.drawRectangle({ x: x0 + 0.5, y: y0 + 0.5, width: CARD.width - 1, height: CARD.height - 1, borderColor: rgb(0.8, 0.8, 0.8), borderWidth: 0.5 });
    // QR（右）
    const qr = QRCode.create(card.qr, { errorCorrectionLevel: 'M' });
    const n = qr.modules.size;
    const size = 108;
    const unit = size / n;
    const qx = x0 + CARD.width - size - 14;
    const qy = y0 + (CARD.height - size) / 2;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (qr.modules.get(r, c)) page.drawRectangle({ x: qx + c * unit, y: qy + (n - 1 - r) * unit, width: unit, height: unit, color: rgb(0, 0, 0) });
      }
    }
    // 顔写真（左上）
    let textX = x0 + 14;
    if (card.photo) {
      let img: PDFImage | null = null;
      try { img = card.photo.mime.includes('png') ? await pdf.embedPng(card.photo.bytes) : await pdf.embedJpg(card.photo.bytes); } catch { img = null; }
      if (img) {
        const h = 72;
        const w = Math.min(58, (img.width / img.height) * h);
        page.drawImage(img, { x: x0 + 14, y: y0 + CARD.height - 30 - h, width: w, height: h });
        textX = x0 + 14 + w + 8;
      }
    }
    const room = qx - textX - 8;
    const draw = (s: string, x: number, y: number, sz: number, gray: number, width: number) => {
      let t = fit(s);
      let z = sz;
      while (z > 6 && font.widthOfTextAtSize(t, z) > width) z -= 0.5;
      while (t.length > 1 && font.widthOfTextAtSize(t, z) > width) t = t.slice(0, -1);
      page.drawText(t, { x, y, size: z, font, color: rgb(gray, gray, gray) });
    };
    draw(company || '社員証', x0 + 14, y0 + CARD.height - 22, 9, 0.35, qx - x0 - 22);
    draw('社員証', textX, y0 + CARD.height - 48, 8, 0.5, room);
    draw(card.name, textX, y0 + CARD.height - 70, 14, 0.1, room);
    if (card.code) draw(`No. ${card.code}`, textX, y0 + CARD.height - 88, 8, 0.4, room);
  }
  return pdf.save();
}
