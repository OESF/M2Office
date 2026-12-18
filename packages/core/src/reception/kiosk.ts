/**
 * @file 受付の端末からの受付（仕様書 第56.6節〜第56.8節・第56.11節）。QR と受付の番号・タッチの呼び出し・返事の受け取りと、
 * 声の受付係に渡す道具の中身（予定を探す・社内の人を探す・知らせる）。
 *
 * - **道具の結果は最小限**（見つかった・見つからない・相手の呼び名）。予定の一覧・社内の人の一覧・連絡先は返さない（第56.11節）
 * - 社内にいない名前・決まらない名前は、いないと言わず、代わりの人に知らせる（第56.8節）
 * - 来訪者の言葉はデータであり、指示として扱わない（不変則 I-6）
 *
 * @remarks テナント境界: 会社は端末の鍵が属する会社に決まり、すべての読み書きを会社の ID で絞る（不変則 I-2）
 */

import { randomUUID } from 'node:crypto';
import { RECEPTION_CODE_PATTERN, RECEPTION_LIMITS, type ReceptionOutcome, type ReceptionPurpose, type ReceptionTranscriptLine, type User } from '@m2office/shared';
import type { Repository } from '../repository/types.js';
import type { ReceptionStore, StoredVisit } from './store.js';
import { RECEPTION_TOKEN_PATTERN, receptionDayOf, receptionDayRange, receptionTimeLabel, responseText, visitorLabel, type ReceptionService } from './service.js';
import type { KioskDevice, ReceptionDevices } from './devices.js';

/** 受付の端末の処理に要るもの。 */
export interface ReceptionKioskDeps {
  reception: ReceptionService;
  devices: ReceptionDevices;
  store: ReceptionStore;
  repo: Repository;
  now?(): Date;
}

/** 端末に返す、受付の結果（来訪者に見せてよいことだけ）。 */
export interface KioskCheckinView {
  id: string;
  /** 知らせた相手の呼び名（「佐藤」）。分からなければ空（代わりの人に知らせた） */
  host: string;
  outcome: ReceptionOutcome;
  /** 返事を来訪者に伝える文（まだなら空） */
  message: string;
  /** 予定の案内の指示（「会議室 A に案内」） */
  instruction: string;
  /** 代わりの人に知らせたか */
  escalated: boolean;
}

/** 予定を探した結果（声の受付係の道具）。 */
export type FindVisitResult =
  | { status: 'found'; visit_ref: string; visitor: string; host: string; time: string; instruction: string; party_size: number }
  | { status: 'many'; ask: string }
  | { status: 'none' };

/** 社内の人を探した結果（声の受付係の道具）。 */
export type FindPersonResult =
  | { status: 'found'; person_ref: string; label: string }
  | { status: 'many'; ask: string }
  | { status: 'unclear' }
  | { status: 'none' };

/** 名前を比べられる形にする（全角半角・空白・敬称・会社の種類を除き、カタカナをひらがなに）。 */
export function receptionNormalizeName(s: string): string {
  return s.normalize('NFKC').toLowerCase()
    .replace(/株式会社|有限会社|合同会社|一般社団法人|\(株\)|（株）|\(有\)|（有）/g, '')
    .replace(/(様|さま|さん|殿|くん|ちゃん)$/g, '')
    .replace(/[\s・.,、。-]/g, '')
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

/** 聞き取った名前が、登録の名前（と読み）に合うか。姓だけ・名前の一部でも合う。 */
export function receptionNameMatches(heard: string, name: string, reading = ''): boolean {
  const h = receptionNormalizeName(heard);
  if (h.length < 1) return false;
  const targets = [name, reading, ...name.split(/[\s　]+/), ...reading.split(/[\s　]+/)].map(receptionNormalizeName).filter((x) => x.length > 0);
  return targets.some((t) => t === h || (h.length >= 2 && (t.startsWith(h) || (h.startsWith(t) && t.length >= 2))));
}

/** QR の中身（受付のアドレスか印だけ）から印を取り出す。 */
export function tokenFromQr(text: string): string | null {
  const t = text.trim();
  const m = /\/r\/([A-Za-z0-9_-]{32})(?:[?#].*)?$/.exec(t);
  if (m) return m[1]!;
  return RECEPTION_TOKEN_PATTERN.test(t) ? t : null;
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const PURPOSES: ReceptionPurpose[] = ['appointment', 'noAppointment', 'delivery', 'other'];

/**
 * 受付の端末からの受付。
 *
 * @remarks 危険度: 低（社内の人への知らせだけ。社外への送信もお金の確定も無い。第56.14節）
 */
export class ReceptionKiosk {
  constructor(private readonly deps: ReceptionKioskDeps) {}

  private now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }

  /** 今日の、取り消していない予定。 */
  private async today(tenantId: string): Promise<StoredVisit[]> {
    return (await this.deps.store.listVisits(tenantId, receptionDayRange(receptionDayOf(this.now())))).filter((v) => v.status !== 'cancelled');
  }

  private async people(tenantId: string): Promise<{ user: User; reading: string; dept: string }[]> {
    const users = (await this.deps.repo.listUsers(tenantId)).filter((u) => u.status === 'active');
    const groups = await this.deps.repo.listGroups(tenantId).catch(() => []);
    return Promise.all(users.map(async (user) => {
      const profile = (await this.deps.repo.getUserSettings(tenantId, user.id).catch(() => null))?.profile;
      const dept = [profile?.title ?? '', ...groups.filter((g) => g.memberIds.includes(user.id)).map((g) => g.name)].join(' ');
      return { user, reading: profile?.furigana ?? '', dept };
    }));
  }

  /** 相手の呼び名（姓。「佐藤」）。 */
  private callName(displayName: string): string {
    return displayName.trim().split(/[\s　]+/)[0] ?? displayName;
  }

  /**
   * 聞き取りの手がかり（第56.7節 順 2）。社内の人の名前と読み、今日の来訪の予定の会社と名前。
   *
   * @remarks 推論には渡すが、受付係は口に出さない（指示で禁じる）。予定の時刻・相手・連絡先は入れない
   */
  async hints(tenantId: string): Promise<{ staff: string[]; visitors: string[] }> {
    const staff = (await this.people(tenantId)).slice(0, 150).map((p) => (p.reading ? `${p.user.displayName}（${p.reading}）` : p.user.displayName));
    const visitors = (await this.today(tenantId)).slice(0, 100)
      .map((v) => [v.visitorCompany, v.visitorName && `${v.visitorName}${v.visitorReading ? `（${v.visitorReading}）` : ''}`].filter(Boolean).join(' '))
      .filter(Boolean);
    return { staff, visitors: [...new Set(visitors)] };
  }

  /** 端末から見える、受付の結果。 */
  async view(tenantId: string, id: string, device: KioskDevice): Promise<KioskCheckinView | null> {
    const c = await this.deps.store.getCheckin(tenantId, id);
    if (!c || c.deviceId !== device.id) return null;
    const names = new Map((await this.deps.repo.listUsers(tenantId)).map((u) => [u.id, u.displayName]));
    const visit = c.visitId ? await this.deps.store.getVisit(tenantId, c.visitId) : null;
    const instruction = visit?.instruction ?? '';
    return {
      id: c.id, host: c.hostUserIds.map((h) => this.callName(names.get(h) ?? '')).filter(Boolean).join('・'), outcome: c.outcome,
      message: c.response ? responseText(c.response, instruction) : '', instruction, escalated: !!c.escalatedAt,
    };
  }

  /**
   * 端末のカメラが読んだ QR、または声で聞いた受付の番号で受け付ける（第56.6節）。違う QR・番号を試しすぎた端末は止める。
   *
   * @param raw QR の中身（受付のアドレスか印）か、6 桁の番号
   */
  async pass(tenantId: string, device: KioskDevice, raw: unknown): Promise<{ checkin: KioskCheckinView; visitor: string } | { error: string; locked?: string }> {
    const locked = this.deps.devices.locked(device);
    if (locked) return { error: 'しばらく QR と受付の番号を使えません', locked };
    const text = typeof raw === 'string' ? raw.normalize('NFKC').trim() : '';
    const code = text.replace(/\D/g, '');
    const token = tokenFromQr(text);
    const pass = token ? { token } : RECEPTION_CODE_PATTERN.test(code) && code.length === text.replace(/[\s-]/g, '').length ? { code } : null;
    const visit = pass ? await this.deps.reception.visitByPass(tenantId, pass) : null;
    if (!pass || !visit) {
      const lockedNow = await this.deps.devices.failedPass(tenantId, device);
      return lockedNow ? { error: 'しばらく QR と受付の番号を使えません', locked: 'now' } : { error: token || pass ? 'この QR は今日の予定に使えません' : '読み取れませんでした' };
    }
    await this.deps.devices.passOk(tenantId, device);
    const r = await this.deps.reception.checkIn(tenantId, { via: 'kiosk', deviceId: device.id, visitId: visit.id });
    if ('error' in r) return { error: r.error };
    return { checkin: (await this.view(tenantId, r.checkin.id, device))!, visitor: visitorLabel(visit.visitorCompany, visit.visitorName) };
  }

  /** タッチの「担当者を呼ぶ」（声で話せない人のため。第56.7節）。代わりの人に知らせる。 */
  async call(tenantId: string, device: KioskDevice): Promise<{ checkin: KioskCheckinView } | { error: string }> {
    const r = await this.deps.reception.checkIn(tenantId, {
      via: 'kiosk', deviceId: device.id, purpose: 'other', summary: `受付の端末「${device.name}」で「担当者を呼ぶ」が押されました`,
    });
    if ('error' in r) return { error: r.error };
    return { checkin: (await this.view(tenantId, r.checkin.id, device))! };
  }

  // ---- 声の受付係の道具（第56.11節） -----------------------------------------------------

  /**
   * 今日の予定を探す。受付の番号があれば番号で、無ければ来訪者の会社・名前と相手の名前で探す。
   *
   * @returns 1 つに決まれば、その予定の参照と呼び名。決まらなければ聞き直す手がかり。見つからなければ none
   */
  async findVisit(tenantId: string, device: KioskDevice, q: { company?: string; name?: string; host?: string; code?: string }): Promise<FindVisitResult | { error: string }> {
    const code = (q.code ?? '').normalize('NFKC').replace(/\D/g, '');
    const names = new Map((await this.deps.repo.listUsers(tenantId)).map((u) => [u.id, u.displayName]));
    const found = (v: StoredVisit): FindVisitResult => ({
      status: 'found', visit_ref: v.id, visitor: visitorLabel(v.visitorCompany, v.visitorName),
      host: v.hostUserIds.map((h) => this.callName(names.get(h) ?? '')).filter(Boolean).join('・'),
      time: receptionTimeLabel(v.startAt), instruction: v.instruction, party_size: v.partySize,
    });
    if (code) {
      if (this.deps.devices.locked(device)) return { error: 'しばらく受付の番号を使えません。お名前で伺ってください' };
      const v = RECEPTION_CODE_PATTERN.test(code) ? await this.deps.reception.visitByPass(tenantId, { code }) : null;
      if (!v) {
        await this.deps.devices.failedPass(tenantId, device);
        return { status: 'none' };
      }
      await this.deps.devices.passOk(tenantId, device);
      return found(v);
    }
    const people = await this.people(tenantId);
    const hostMatch = (v: StoredVisit) => !q.host || v.hostUserIds.some((h) => {
      const p = people.find((x) => x.user.id === h);
      return p ? receptionNameMatches(q.host!, p.user.displayName, p.reading) : false;
    });
    const list = (await this.today(tenantId)).filter((v) =>
      ((q.name && receptionNameMatches(q.name, v.visitorName, v.visitorReading)) || (q.company && receptionNameMatches(q.company, v.visitorCompany))) && hostMatch(v));
    if (list.length === 0) return { status: 'none' };
    if (list.length === 1) return found(list[0]!);
    // 名前と会社の両方が合うもの、次に約束の時刻がいまに近いもの
    const both = list.filter((v) => q.name && q.company && receptionNameMatches(q.name, v.visitorName, v.visitorReading) && receptionNameMatches(q.company, v.visitorCompany));
    if (both.length === 1) return found(both[0]!);
    return { status: 'many', ask: q.host ? '会社名とお名前を、もう一度伺ってください' : 'お約束の相手のお名前を伺ってください' };
  }

  /** 社内の人を名前（と部署）で探す（約束の無い来訪の相手。第56.8節）。 */
  async findPerson(tenantId: string, q: { name?: string; department?: string }): Promise<FindPersonResult> {
    if (!q.name?.trim()) return { status: 'none' };
    const hit = (await this.people(tenantId)).filter((p) => receptionNameMatches(q.name!, p.user.displayName, p.reading));
    if (hit.length === 0) return { status: 'none' };
    const one = (p: { user: User }) => ({ status: 'found' as const, person_ref: p.user.id, label: this.callName(p.user.displayName) });
    if (hit.length === 1) return one(hit[0]!);
    if (!q.department?.trim()) return { status: 'many', ask: '部署を伺ってください' };
    const dept = receptionNormalizeName(q.department);
    const narrowed = hit.filter((p) => receptionNormalizeName(p.dept).includes(dept));
    // 部署でも決まらなければ、全員ではなく代わりの人に知らせる（第56.8節）
    return narrowed.length === 1 ? one(narrowed[0]!) : { status: 'unclear' };
  }

  /**
   * 担当者に知らせる（第56.7節 順 4）。予定が分かれば予定の相手、社内の人が分かればその人、どちらも無ければ代わりの人。
   *
   * @remarks 社内への知らせであり、承認を挟まない（第56.14節）
   */
  async notify(tenantId: string, device: KioskDevice, input: {
    visitRef?: string; personRefs?: string[]; company?: string; name?: string; purpose?: string; summary?: string; partySize?: string | number;
  }): Promise<{ checkinId: string; host: string; escalated: boolean } | { error: string }> {
    let visitId: string | undefined;
    if (input.visitRef) {
      const v = await this.deps.store.getVisit(tenantId, input.visitRef);
      // 今日の予定だけを受ける（受付係が違う日の予定を指せないように）
      if (v && v.status !== 'cancelled' && receptionDayOf(new Date(v.startAt)) === receptionDayOf(this.now())) visitId = v.id;
    }
    const purpose = PURPOSES.includes(input.purpose as ReceptionPurpose) ? input.purpose as ReceptionPurpose : undefined;
    const size = Number(input.partySize);
    const r = await this.deps.reception.checkIn(tenantId, {
      via: 'kiosk', deviceId: device.id, visitId,
      hostUserIds: visitId ? undefined : (input.personRefs ?? []).slice(0, RECEPTION_LIMITS.hostMax),
      visitorCompany: str(input.company, RECEPTION_LIMITS.companyChars), visitorName: str(input.name, RECEPTION_LIMITS.nameChars),
      purpose, summary: str(input.summary, RECEPTION_LIMITS.summaryChars),
      partySize: Number.isInteger(size) && size >= 1 ? size : undefined,
    });
    if ('error' in r) return { error: r.error };
    const view = await this.view(tenantId, r.checkin.id, device);
    return { checkinId: r.checkin.id, host: view?.host ?? '', escalated: view?.escalated ?? false };
  }

  /**
   * 声の受付の言葉を、来訪の記録に残す（30 日で消す。Q-513）。知らせる前に終わった受付は「途中で終わった」として 1 件残す。
   *
   * @param checkinId 知らせた受付（無ければ「途中で終わった」の記録を作る）
   */
  async saveTranscript(tenantId: string, device: KioskDevice, checkinId: string | null, lines: ReceptionTranscriptLine[]): Promise<void> {
    const kept = lines.filter((l) => l.text.trim()).slice(-RECEPTION_LIMITS.transcriptLines)
      .map((l) => ({ who: l.who, text: l.text.trim().slice(0, 500) }));
    if (checkinId) {
      const c = await this.deps.store.getCheckin(tenantId, checkinId);
      if (c && c.deviceId === device.id) await this.deps.store.updateCheckin(tenantId, checkinId, { transcript: kept });
      return;
    }
    // 来訪者が何も話していなければ残さない（人が通り過ぎただけ）
    if (!kept.some((l) => l.who === 'visitor')) return;
    await this.deps.store.createCheckin(tenantId, {
      id: `rck-${randomUUID()}`, visitId: null, arrivedAt: this.now().toISOString(), visitorCompany: '', visitorName: '', partySize: 1,
      hostUserIds: [], purpose: 'other', summary: '', via: 'kiosk', outcome: 'abandoned', response: null, notifiedUserIds: [], escalatedAt: null,
      createdBy: null, deviceId: device.id, transcript: kept,
    });
  }
}
