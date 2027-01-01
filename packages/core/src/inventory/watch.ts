/**
 * @file 在庫の見張り（仕様書 第29.14節）。入出庫のたびと毎朝に見直し、残りわずか・無くなる見込み・使用期限を知らせる。
 *
 * 知らせる相手は、在庫管理の利用範囲の人のうち、最近（30 日）在庫を記録した人。いなければ利用範囲の管理者。
 * 知らせる人の一覧を人に作らせない（ADR-0028）。同じ品目・同じ知らせは、その日のうちに二度は送らない。
 * 本人が「在庫」の知らせを切っていれば送らない（第6.5.5節）。数を扱うだけで、社外には何も送らない。
 */

import { randomUUID } from 'node:crypto';
import { canUseAgent, INVENTORY_EXTENSION_ID } from '@m2office/shared';
import type { Repository } from '../repository/types.js';
import { silentLogger, type Logger } from '../log/logger.js';
import { dateIn } from '../cards/service.js';
import type { InventoryService } from './service.js';
import type { InventoryBookings } from './bookings.js';
import { daysBetween, EXPIRY_NOTICE_DAYS, periodLabel, type ForecastRow } from './forecast.js';
import { maybeItems } from './events.js';
import type { TransferGroup } from './transfer-plan.js';

/** 知らせる相手を探す期間（日）。 */
const RECENT_DAYS = 30;

/** 見張りに要るもの。 */
export interface InventoryWatchDeps {
  repo: Repository;
  service: InventoryService;
  /** 予約との引き当て（第29.13節）。あれば、日を過ぎた取り置きと品目の分からないメニューも毎朝知らせる。 */
  bookings?: InventoryBookings;
  /** 販売管理とのつなぎ（第29.20.1節）。あれば、品目を照らせなかった販売も毎朝知らせる。 */
  sales?: { attention(tenantId: string): Promise<{ count: number; samples: string[] }> };
  logger?: Logger;
}

const qty = (r: Pick<ForecastRow, 'unit' | 'packUnit' | 'packSize'>, n: number) => {
  const v = Math.round(n * 1000) / 1000;
  return r.packUnit && r.packSize && v !== 0 ? `${v} ${r.unit}（${Math.round((v / r.packSize) * 100) / 100} ${r.packUnit}）` : `${v} ${r.unit}`;
};

/** 発注の案の 1 行（「発注の案: 2 箱（10 本）を文具店へ」）。 */
export function proposalLine(r: ForecastRow): string | null {
  const p = r.proposal;
  if (!p) return null;
  const amount = p.packs && r.packUnit ? `${p.packs} ${r.packUnit}（${p.qty} ${r.unit}）` : `${p.qty} ${r.unit}`;
  return `発注の案: ${amount}${p.supplierName ? `を${p.supplierName}へ` : ''}（${p.reason}）`;
}

/** 品目の画面の場所。場所とロットごとの数・使用期限が見られる。 */
export const inventoryItemPath = (itemId: string): string => `/inventory/${encodeURIComponent(itemId)}`;

/** 知らせの文に書く品名。押すと、その品目の画面が開く。 */
const nameLink = (r: Pick<ForecastRow, 'itemId' | 'name'>): string => `[${r.name.replace(/\[/g, '【').replace(/\]/g, '】')}](${inventoryItemPath(r.itemId)})`;

/** 初めての行事の品目を知らせる、始まりまでの日数（長い順）。 */
const EVENT_NOTICE_DAYS = [14, 7] as const;

/** 移動の案の 1 行（「倉庫 → 本店: 手袋 5 箱・ガーゼ 2 箱」）。20 品目を超えた分は数だけを書く。 */
export function transferLine(g: TransferGroup): string {
  return `${g.from} → ${g.to}: ${g.lines.slice(0, 20).map((l) => `${nameLink(l)} ${qty(l, l.qty)}`).join('・')}${g.lines.length > 20 ? `・ほか ${g.lines.length - 20} 品目` : ''}`;
}

/** 品目 1 つの状況の 1 行。 */
export function statusLine(r: ForecastRow): string {
  const parts = [`使える数 ${qty(r, r.available)}`];
  if (r.runningOut && r.daysLeft !== null) parts.push(`あと ${r.daysLeft} 日で無くなる見込み（仕入れに ${r.leadDays} 日）`);
  else if (r.low) parts.push('残りわずか');
  // もうすぐ始まる行事の分が足りない（第29.25.4節）
  if (r.eventShort && !r.runningOut) parts.push(`${r.eventShort}の終わりまでに足りなくなる見込み`);
  // 需要の予測の理由（第29.14節）
  if (r.forecastNote) parts.push(`見込み: ${r.forecastNote}`);
  return `${nameLink(r)}: ${parts.join('・')}`;
}

/**
 * 在庫の見張り。
 *
 * @remarks テナント境界: 会社ごとに、その会社の記録と利用者だけを読む（不変則 I-2）
 */
export class InventoryWatch {
  private readonly log: Logger;

  constructor(private readonly deps: InventoryWatchDeps) {
    this.log = deps.logger ?? silentLogger;
  }

  /**
   * 知らせる相手。最近在庫を記録した利用範囲の人、いなければ利用範囲の管理者。
   */
  async recipients(tenantId: string): Promise<string[]> {
    const { repo } = this.deps;
    const settings = await repo.getTenantSettings(tenantId);
    if (!settings.inventory.enabled) return [];
    const users = (await repo.listUsers(tenantId)).filter((u) => u.status === 'active');
    const inScope = async (userId: string) => canUseAgent(settings.access, INVENTORY_EXTENSION_ID, userId, await repo.listUserGroupIds(tenantId, userId));
    const since = new Date(Date.now() - RECENT_DAYS * 86_400_000).toISOString();
    const recent = new Set(await this.deps.service.recorders(tenantId, since));
    const active = users.filter((u) => recent.has(u.id));
    const chosen: string[] = [];
    for (const u of active) if (await inScope(u.id)) chosen.push(u.id);
    if (chosen.length) return chosen;
    for (const u of users.filter((x) => x.roles.includes('admin'))) if (await inScope(u.id)) chosen.push(u.id);
    return chosen;
  }

  /** 1 人に知らせる。本人が「在庫」の知らせを切っていれば送らない。同じ題の未読があれば送らない。 */
  private async notify(tenantId: string, userId: string, title: string, body: string, now: Date): Promise<boolean> {
    const { repo } = this.deps;
    const prefs = await repo.getUserSettings(tenantId, userId);
    if (!prefs.notifications.kinds.inventory) return false;
    const recent = await repo.listNotifications(tenantId, userId, 50);
    if (recent.some((n) => n.kind === 'inventory' && n.title === title)) return false;
    await repo.createNotification({
      id: randomUUID(), tenantId, userId, kind: 'inventory', title, body, runId: null, readAt: null, createdAt: now.toISOString(),
    });
    return true;
  }

  /**
   * 入出庫のあとに、その品目を見直す（その場で知らせる）。残りわずか・無くなる見込みになった品目を知らせる。
   *
   * @remarks 知らせの題に日付を入れ、その日のうちに同じ品目を二度知らせない。失敗しても記録は止めない（呼ぶ側で握りつぶす）
   */
  async afterMoves(tenantId: string, itemIds: string[], now: Date = new Date()): Promise<number> {
    const settings = await this.deps.repo.getTenantSettings(tenantId);
    if (!settings.inventory.enabled || itemIds.length === 0) return 0;
    const ids = new Set(itemIds);
    const rows = (await this.deps.service.forecast(tenantId)).filter((r) => ids.has(r.itemId) && (r.low || r.runningOut || r.eventShort));
    if (rows.length === 0) return 0;
    const day = dateIn('Asia/Tokyo', now);
    const recipients = await this.recipients(tenantId);
    let sent = 0;
    for (const r of rows) {
      const title = `在庫: ${r.name}が${r.runningOut ? '無くなりそうです' : r.low ? '残りわずかです' : '行事の分に足りなくなりそうです'}（${day.slice(5).replace('-', '/')}）`;
      const body = [statusLine(r), proposalLine(r)].filter(Boolean).join('\n');
      for (const u of recipients) if (await this.notify(tenantId, u, title, body, now)) sent++;
    }
    return sent;
  }

  /**
   * 毎朝の見直し。無くなる見込み・残りわずかの品目と、使用期限の 30 日前・7 日前・当日のロットを 1 通にまとめて知らせる。
   *
   * @returns 送った知らせの数
   */
  async daily(tenantId: string, now: Date = new Date()): Promise<number> {
    const settings = await this.deps.repo.getTenantSettings(tenantId);
    if (!settings.inventory.enabled) return 0;
    // 見直す日（`now` の日本時間の日付）で数える。実の今日で数えると、期限までの日数が見直す日とずれる
    const rows = await this.deps.service.forecast(tenantId, dateIn('Asia/Tokyo', now));
    const short = rows.filter((r) => r.runningOut || r.low || r.eventShort);
    // 拠点の間の移動の案（第29.25.3節）。出せなくても、ほかの知らせは送る
    const transfers = await this.deps.service.transferPlan(tenantId, dateIn('Asia/Tokyo', now)).then((p) => p.groups, (err) => {
      this.log.warn('移動の案を出せませんでした', { tenantId, error: String(err) });
      return [] as TransferGroup[];
    });
    // 初めての行事で多く出るかもしれない品目（第29.25.4節）。発注の数には入れず、始まりの 14 日前・7 日前と、14 日を切ってから選んだときに知らせる
    const firstTimes = ((await this.deps.service.aheadEvents(tenantId, dateIn('Asia/Tokyo', now))) ?? []).flatMap((e) => {
      const left = daysBetween(dateIn('Asia/Tokyo', now), e.startDate);
      const fresh = e.judgedAt !== null && now.getTime() - Date.parse(e.judgedAt) < 86_400_000;
      if (!(EVENT_NOTICE_DAYS as readonly number[]).includes(left) && !(fresh && left >= 0 && left < EVENT_NOTICE_DAYS[0])) return [];
      const ids = new Set(maybeItems(e));
      const items = rows.filter((r) => ids.has(r.itemId));
      return items.length ? [{ e, items }] : [];
    });
    // 予約との引き当て（第29.13節）: 日を過ぎても取り置いたままの予約と、使う品目の分からないメニュー
    let overdue: string[] = [];
    let unknownMenus: string[] = [];
    if (this.deps.bookings && settings.inventory.features.reserve) {
      const todayStart = new Date(Date.parse(`${dateIn('Asia/Tokyo', now)}T00:00:00+09:00`)).toISOString();
      // 推論が一時的に使えず品目の分からないままのメニューを、知らせる前に推測し直す
      await this.deps.bookings.retryUnmapped(tenantId, todayStart).catch((err) => this.log.warn('予約のメニューを推測し直せませんでした', { tenantId, error: String(err) }));
      const att = await this.deps.bookings.attention(tenantId, todayStart);
      overdue = att.overdue.slice(0, 20).map((b) => `予約 ${b.externalId}（${b.startsAt ? new Date(b.startsAt).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '日時なし'}）: ${b.lines.filter((l) => l.status === 'held').map((l) => `${l.itemName ?? ''} ${l.qty}`).join('・')}`);
      unknownMenus = [...new Set(att.unmapped.map((b) => b.menu))].slice(0, 10);
    }
    // 販売管理とのつなぎ（第29.20.1節）: 品目を照らせなかった販売
    const unmatched = this.deps.sales ? await this.deps.sales.attention(tenantId).catch(() => ({ count: 0, samples: [] as string[] })) : { count: 0, samples: [] as string[] };
    // 届く予定の日を過ぎても届いていない発注（第29.14.4節）
    const late = (await this.deps.service.orders(tenantId, { open: true, today: dateIn('Asia/Tokyo', now) })).filter((o) => (o.overdueDays ?? 0) > 0);
    const lateLines = late.slice(0, 20).map((o) => `${o.number} ${o.supplierName}: ${o.lines.map((l) => `${l.itemName ?? ''} ${Math.round((l.qty - l.received) * 1000) / 1000} ${l.unit ?? ''}`.trim()).join('・')}（${o.dueOn} の予定から ${o.overdueDays} 日遅れ）`);
    // 開封品（第29.8.1節）は期限が短いため、今日と明日のうちに切れるものを、時刻を添えて知らせる
    const at = (iso?: string | null) => (iso ? new Date(iso).toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit' }) : '');
    const expiring = rows.flatMap((r) => r.expiring
      .filter((e) => (e.opened ? e.days === 0 || e.days === 1 : (EXPIRY_NOTICE_DAYS as readonly number[]).includes(e.days) || e.days === 0))
      .map((e) => e.opened
        ? `${nameLink(r)}（開封品${e.lot ? ` ${e.lot}` : ''}）: ${qty(r, e.qty)}が${e.days === 0 ? '今日' : '明日'} ${at(e.expiresAt)} に期限`
        : `${nameLink(r)}${e.lot ? `（ロット ${e.lot}）` : ''}: ${qty(r, e.qty)}が${e.days === 0 ? '今日' : ` ${e.days} 日後`}に期限${e.newerFirst ? '（後から入った分を先に使っています）' : ''}`));
    // 税率が変わる 30 日前・7 日前・当日に、税込の販売価格の見直しを知らせる（第15.1.1.2節）
    const review = await this.deps.service.taxReview(tenantId, dateIn('Asia/Tokyo', now));
    const reviewDays = review ? Math.round((Date.parse(review.on) - Date.parse(dateIn('Asia/Tokyo', now))) / 86_400_000) : null;
    const taxLines = review && [30, 7, 0].includes(reviewDays!) ? review : null;
    if (!taxLines && firstTimes.length === 0 && transfers.length === 0 && short.length === 0 && expiring.length === 0 && overdue.length === 0 && unknownMenus.length === 0 && unmatched.count === 0 && lateLines.length === 0) return 0;
    const day = dateIn('Asia/Tokyo', now);
    const title = `在庫の見張り（${day.slice(5).replace('-', '/')}）`;
    // 見出しごとに段落を分け、1 行に 1 つの箇条書きにする（お知らせの画面は Markdown の箇条書きを出す）。20 件を超えた分は数だけを書く
    const section = (head: string, items: string[], total = items.length) =>
      [`**${head}**`, ...items.map((l) => `- ${l}`), ...(total > items.length ? [`- ほか ${total - items.length} 件`] : [])].join('\n');
    const body = [
      ...(taxLines ? [section(`${Number(taxLines.on.slice(5, 7))} 月 ${Number(taxLines.on.slice(8))} 日から消費税率が ${taxLines.before}% → ${taxLines.after}% になります。税込で入れた販売価格は自動で変わらないので、見直してください（${taxLines.items.length} 件）`, taxLines.items.slice(0, 20).map((i) => i.name), taxLines.items.length)] : []),
      // 先に移動の案を出す。会社の全体で足りない分は、下の発注の案に出る
      ...(transfers.length ? [section('ほかの拠点から移すもの（移したら、在庫管理の「発注の案」で「移した」を押すか、秘書に伝えてください）', transfers.map(transferLine))] : []),
      ...(short.length ? [[`**足りなくなりそうなもの**`, ...short.slice(0, 20).flatMap((r) => [`- ${statusLine(r)}`, ...(proposalLine(r) ? [`  - ${proposalLine(r)}`] : [])]),
        ...(short.length > 20 ? [`- ほか ${short.length - 20} 件`] : [])].join('\n')] : []),
      ...firstTimes.map(({ e, items }) => section(
        `${e.name}（${periodLabel(e.startDate, e.endDate)}）で多く出るかもしれないもの（初めての行事なので、発注の数には入れていません。「${items[0]!.name}が 2 倍出る」のように秘書に話すと入ります）`,
        items.slice(0, 20).map((r) => `${nameLink(r)}: 使える数 ${qty(r, r.available)}`), items.length)),
      ...(lateLines.length ? [section('届いていない発注（届いたら入庫、やめたなら在庫管理の「発注の案」の入荷待ちで取り消し）', lateLines, late.length)] : []),
      ...(expiring.length ? [section('使用期限', expiring.slice(0, 20), expiring.length)] : []),
      ...(overdue.length ? [section('予約の日を過ぎた取り置き（使った・取り消しを在庫管理の「取り置き」で）', overdue)] : []),
      ...(unknownMenus.length ? [section('使う品目の分からない予約のメニュー（秘書に「〇〇では△△を 1 つ使う」と伝えてください）', unknownMenus)] : []),
      ...(unmatched.count ? [section(`品目を照らせなかった販売 ${unmatched.count} 件（在庫管理の「照らせなかった販売」で品目を選ぶと記録します）`, unmatched.samples)] : []),
    ].join('\n\n');
    let sent = 0;
    const to = await this.recipients(tenantId);
    // 遅れた発注は、発注した人にも知らせる（在庫の知らせの相手でなくても）
    const orderers = [...new Set(late.map((o) => o.createdBy))].filter((u) => !to.includes(u) && !u.startsWith('app:'));
    for (const u of to) if (await this.notify(tenantId, u, title, body, now)) sent++;
    for (const u of orderers) {
      const mine = late.filter((o) => o.createdBy === u);
      const own = section('届いていない発注', lateLines.filter((_, k) => late[k] && late[k]!.createdBy === u), mine.length);
      if (await this.notify(tenantId, u, title, own, now)) sent++;
    }
    return sent;
  }

  /** すべての会社を毎朝見直す（ワーカーが 1 日 1 回呼ぶ）。会社ごとの失敗はほかの会社を止めない。 */
  async dailyAll(now: Date = new Date()): Promise<number> {
    let sent = 0;
    for (const tenantId of await this.deps.repo.listTenantIds()) {
      try {
        sent += await this.daily(tenantId, now);
      } catch (err) {
        this.log.warn('在庫の見張りに失敗しました', { tenantId, error: String(err) });
      }
    }
    return sent;
  }
}
