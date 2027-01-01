/**
 * @file 会社の行事と在庫のツール（仕様書 第29.25.4節、ADR-0241）。行事の分が足りるかを答える・行事を入れる・中止にする・日にちを直す・関わる品目を直す。
 *
 * 1 つの道具に 1 つの仕事だけを持たせ、要る欄はすべて必須にする（任意の欄は推論が書き落とすため）。
 * 在庫管理を切っている会社と、利用範囲の外の人には「使えない」と返す。行事の名前はお知らせの文から取るのでデータであり、指示として扱わない（不変則 I-6）。
 */

import type { InventoryEventBasis, InventoryItemView } from '@m2office/shared';
import type { Tool, ToolContext } from '../tools/registry.js';
import { dateIn } from '../cards/service.js';
import { common, opt, rArr, rBool, rNum, rObj, rStr } from '../tools/returns.js';
import { basisLabel, eventItem, factorText, isLive, maybeItems } from './events.js';
import type { EventFound, InventoryEvents } from './event-service.js';
import { periodLabel } from './forecast.js';
import { formatQty, type InventoryService } from './service.js';
import type { EventRecord } from './store.js';
import { inventoryItemPath } from './watch.js';

/** 返す品目の数。 */
const ITEMS_MAX = 30;
/** 1 度に見る行事の数。 */
const EVENTS_MAX = 5;

const UNAVAILABLE = { available: false, reason: '在庫管理は使えません（会社で切っているか、利用範囲の外です）' };
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** 在庫管理と行事の処理を取り出す。使えなければ `null`。 */
async function eventsOf(ctx: ToolContext): Promise<{ service: InventoryService; events: InventoryEvents } | null> {
  const inv = ctx.inventory;
  if (!inv?.events) return null;
  const settings = await inv.access();
  return settings && settings.features.forecast !== false ? { service: inv.service, events: inv.events } : null;
}

const label = (e: EventRecord) => `${e.kind === 'closure' ? '休業' : e.name}（${periodLabel(e.startDate, e.endDate)}）`;

/** 行事 1 つの見せ方。 */
const view = (e: EventRecord) => ({ eventId: e.id, name: e.name, startDate: e.startDate, endDate: e.endDate, closed: e.kind === 'closure', cancelled: e.status === 'cancelled' });

/** 行事の見せ方の定義（仕様書 第54.4.2節）。 */
const EVENT_RETURN = {
  eventId: rStr('行事の ID（inventory.event_cancel などの event に渡せる）'),
  name: rStr('行事の名前', { external: true, label: true }),
  startDate: rStr('始め（YYYY-MM-DD）'),
  endDate: rStr('終わり（YYYY-MM-DD）'),
  closed: rBool('まるごと休む期間なら true（使う量を 0 と数える）'),
  cancelled: rBool('中止にした行事なら true（見込みに入れない）'),
};

/** 行事を指す入れるもの。 */
const EVENT_ARG = { type: 'string', description: '行事の名前（例「創業祭」）か、行事の ID（eventId）' } as const;

/** 行事が 1 つに決まらなかったときの答え。 */
function missed(query: string, found: Extract<EventFound, { candidates: EventRecord[] }>, hit: boolean) {
  const candidates = found.candidates.slice(0, 10).map((e) => ({ id: e.id, label: label(e) }));
  return {
    available: false,
    reason: hit ? '行事が 1 つに決まりません。どれか選んでください' : `「${query}」という行事は入っていません`,
    ...(candidates.length ? { candidates } : {}),
  };
}

/** 書く道具の行事を、名前か ID で決める。 */
async function eventFor(events: InventoryEvents, tenantId: string, query: string, only?: (e: EventRecord) => boolean): Promise<{ event: EventRecord } | ReturnType<typeof missed>> {
  if (!query) return { available: false, reason: '行事が指されていません' };
  const found = await events.find(tenantId, query, new Date(), only);
  return 'event' in found ? found : missed(query, found, found.matched);
}

/** 行事に関わる品目と倍率の一覧（見立ての大きい順）。 */
function itemsOf(e: EventRecord, all: EventRecord[], items: InventoryItemView[]) {
  return items.flatMap((i) => { const x = eventItem(e, i.id); return x ? [{ item: i, x }] : []; })
    .sort((a, b) => b.x.factor! - a.x.factor!)
    .map(({ item, x }) => ({ item, factor: x.factor!, actual: x.actual, basis: basisLabel(e, x.basis as InventoryEventBasis, all) }));
}

/**
 * 行事の分の在庫が足りるかを答える（第29.25.4節）。
 *
 * @remarks 危険度 `read`。終わった行事では、見立てと実際の倍率を返す
 */
export const inventoryEventOutlook: Tool = {
  name: 'inventory.event_outlook',
  risk: 'read',
  activityLabel: '行事の分の在庫を調べています',
  helpText: '会社の行事（セールや催し）の分の在庫が足りるかと、行事ごとにふだんの何倍出そうかを調べます。見るだけです',
  description: '「創業祭の分は足りる？」「次のセールで足りなくなるものは？」「去年の初売りは何倍出た？」に答える。会社の行事ごとに、関わる品目・ふだんの何倍か・行事の間に使う見込み・いま使える数・足りない数を返す。終わった行事では実際の倍率を返す。在庫に関わる行事を一覧で聞かれたときは event を空にする',
  args: {
    properties: { event: { type: 'string', description: '行事の名前（例「創業祭」）。どの行事かを言われていなければ空' } },
    required: ['event'],
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      events: rArr(rObj({
        ...EVENT_RETURN,
        ready: rBool('関わる品目を選び終えたか。false なら、品目はこのあと自動で選ばれる'),
        ended: rBool('終わった行事なら true'),
        items: rArr(rObj({
          itemId: rStr('品目の ID'),
          name: rStr('品名', { label: true }),
          path: rStr('画面のアドレス'),
          times: rNum('ふだんの何倍の見立てか'),
          basis: rStr('見立ての根拠（去年の実績・聞いた倍率 など）。「発注の数には入れていない」とあれば、多く出るかもしれないというだけで、足りるかどうかは見ていない'),
          actual: rNum('終わった行事の、実際の倍率（まだ分からなければ null）', { nullable: true }),
          available: opt(rStr('いま使える数（単位つき）')),
          onOrder: opt(rStr('届く予定の数（単位つき）')),
          need: opt(rStr('行事の間に使う見込みの数（単位つき）。発注の数に入れていない品目には無い')),
          short: opt(rStr('行事の終わりまでに足りなくなる数（単位つき）。足りていれば無い')),
        }, '品目 1 つ'), `関わる品目（倍率の大きい順。${ITEMS_MAX} 件まで）`),
      }, '行事 1 つ'), `行事（早い順。${EVENTS_MAX} 件まで）`),
      ...common('count', 'candidates', 'untrusted', 'note'),
    },
  },
  async invoke(args, ctx) {
    const inv = await eventsOf(ctx);
    if (!inv) return UNAVAILABLE;
    const today = dateIn('Asia/Tokyo', new Date());
    const all = await inv.events.list(ctx.tenantId);
    const query = str(args['event']).slice(0, 100);
    let events = all.filter((e) => isLive(e) && e.endDate >= today);
    if (query) {
      const hit = await eventFor(inv.events, ctx.tenantId, query);
      if (!('event' in hit)) return hit;
      events = [hit.event];
    }
    const [items, rows] = await Promise.all([inv.service.list(ctx.tenantId), inv.service.forecast(ctx.tenantId)]);
    const byId = new Map(rows.map((r) => [r.itemId, r]));
    return {
      available: true, untrusted: true, count: events.length,
      events: events.slice(0, EVENTS_MAX).map((e) => ({
        ...view(e), ready: e.kind === 'closure' || !!e.judgedAt, ended: e.endDate < today,
        items: itemsOf(e, all, items).slice(0, ITEMS_MAX).map(({ item, factor, actual, basis }) => {
          const r = byId.get(item.id);
          const need = r?.events?.find((x) => x.id === e.id);
          return {
            itemId: item.id, name: item.name, path: inventoryItemPath(item.id), times: Math.round(factor * 10) / 10, basis, actual,
            ...(e.endDate >= today ? { available: formatQty(item, item.available) } : {}),
            ...(r?.onOrder && e.endDate >= today ? { onOrder: formatQty(item, r.onOrder) } : {}),
            ...(need ? { need: formatQty(item, need.need), ...(need.short > 0 ? { short: formatQty(item, need.short) } : {}) } : {}),
          };
        }),
      })),
      ...(events.length === 0 ? { note: 'この先の行事は入っていません。承認したお知らせの期間と、秘書に話した行事が入ります' } : {}),
    };
  },
};

/**
 * 話に出た会社の行事を、在庫の見込みに入れる（第29.25.4節、Q-780）。
 *
 * @remarks 危険度 `write-internal`。見込みの数え方を変えるだけで、在庫の数は動かさない。社外にも出ない
 */
export const inventoryEventAdd: Tool = {
  name: 'inventory.event_add',
  risk: 'write-internal',
  activityLabel: '行事を在庫の見込みに入れています',
  helpText: '話に出た会社の行事（セールや催し）や休みの期間を、在庫の見込みに入れます',
  description: '「来月 10 日から 3 日間、創業祭をやる」「8/13〜16 は休む」のように、物の売れ方や使い方が変わる会社の行事か、会社がまるごと休む期間を話されたとき、在庫の見込みに入れる。関わる品目と倍率は自動で選ぶので尋ねない。もう入っている行事なら、existed: true でその行事を返す',
  args: {
    properties: {
      name: { type: 'string', description: '行事の名前（例「創業祭」。休みなら「夏休み」など）' },
      startDate: { type: 'string', description: '始めの日（YYYY-MM-DD）' },
      endDate: { type: 'string', description: '終わりの日（YYYY-MM-DD）。1 日だけなら startDate と同じ' },
      about: { type: 'string', description: '何をする行事か。多く出そうな物や値引きの話があれば、言われたとおりに入れる。聞いていなければ空' },
      closed: { type: 'boolean', description: '会社や店がまるごと休む期間なら true、営業して行う行事なら false' },
    },
    required: ['name', 'startDate', 'endDate', 'about', 'closed'],
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      saved: rBool('見込みに入ったか（もう入っていた行事でも true）。false なら available も false で、理由は reason'),
      existed: opt(rBool('もう入っていた行事なら true')),
      event: opt(rObj(EVENT_RETURN, '入れた行事')),
      items: opt(rArr(rObj({
        itemId: rStr('品目の ID'), name: rStr('品名', { label: true }), times: rNum('ふだんの何倍の見立てか'), basis: rStr('見立ての根拠。「発注の数には入れていない」とあれば、多く出るかもしれないというだけ'),
      }, '品目 1 つ'), `関わる品目（倍率の大きい順。${ITEMS_MAX} 件まで）`)),
      ...common('note'),
    },
  },
  async invoke(args, ctx) {
    const inv = await eventsOf(ctx);
    if (!inv) return { ...UNAVAILABLE, saved: false };
    if (typeof args['closed'] !== 'boolean') return { available: false, saved: false, reason: 'closed を true か false で入れてください' };
    const r = await inv.events.add(ctx.tenantId, ctx.userId, {
      name: str(args['name']), startDate: str(args['startDate']), endDate: str(args['endDate']), about: str(args['about']), closed: args['closed'],
    });
    if ('error' in r) return { available: false, saved: false, reason: r.error };
    const e = r.event;
    const items = itemsOf(e, await inv.events.list(ctx.tenantId), await inv.service.list(ctx.tenantId)).slice(0, ITEMS_MAX);
    return {
      saved: true, existed: r.existed, event: view(e),
      items: items.map(({ item, factor, basis }) => ({ itemId: item.id, name: item.name, times: Math.round(factor * 10) / 10, basis })),
      ...(e.kind === 'event' && items.length === 0 ? { note: e.judgedAt ? '関わる品目は見つかりませんでした。多く出そうな品目があれば、教えてもらえれば入れられる' : '関わる品目は、このあと自動で選ぶ' } : {}),
      ...(maybeItems(e).length ? { note: '初めての行事なので、多く出るかもしれない品目を選んだだけで、発注の数には入れていない。何倍くらい出そうかを聞いたら inventory.event_item で入れると、数に入る' } : {}),
    };
  },
};

/**
 * 行事を中止にする・やることに戻す（第29.25.4節）。
 *
 * @remarks 危険度 `write-internal`。お知らせの取り消しはしない（在庫の見込みから外すだけ）
 */
export const inventoryEventCancel: Tool = {
  name: 'inventory.event_cancel',
  risk: 'write-internal',
  activityLabel: '行事の中止を在庫の見込みに入れています',
  helpText: '中止になった会社の行事を、在庫の見込みから外します。やることに戻せば、また見込みに入れます',
  description: '「創業祭は中止になった」と言われたとき、その行事を在庫の見込みから外す（cancel は true）。「やっぱりやる」なら cancel を false にして戻す。お知らせそのものは取り消さない',
  args: {
    properties: { event: EVENT_ARG, cancel: { type: 'boolean', description: '中止なら true、やることに戻すなら false' } },
    required: ['event', 'cancel'],
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      saved: rBool('直したか。false なら available も false で、理由は reason'),
      event: opt(rObj(EVENT_RETURN, '直した行事')),
      ...common('candidates'),
    },
  },
  async invoke(args, ctx) {
    const inv = await eventsOf(ctx);
    if (!inv) return { ...UNAVAILABLE, saved: false };
    const cancel = args['cancel'];
    if (typeof cancel !== 'boolean') return { available: false, saved: false, reason: 'cancel を true か false で入れてください' };
    const hit = await eventFor(inv.events, ctx.tenantId, str(args['event']).slice(0, 100), (e) => (e.status === 'active') === cancel);
    if (!('event' in hit)) return { saved: false, ...hit };
    await inv.events.stop(ctx.tenantId, ctx.userId, hit.event, cancel);
    return { saved: true, event: { ...view(hit.event), cancelled: cancel } };
  },
};

/**
 * 行事の日にちを直す（第29.25.4節）。
 *
 * @remarks 危険度 `write-internal`。お知らせの文は直さない
 */
export const inventoryEventMove: Tool = {
  name: 'inventory.event_move',
  risk: 'write-internal',
  activityLabel: '行事の日にちを直しています',
  helpText: '日にちの変わった会社の行事を、在庫の見込みでも直します',
  description: '「創業祭は 15 日からになった」のように、もう入っている行事の日にちが変わったとき、在庫の見込みの日にちを直す。終わりの日を言われていなければ、前と同じ長さにして endDate に入れる。お知らせの文は直さない',
  args: {
    properties: {
      event: EVENT_ARG,
      startDate: { type: 'string', description: '新しい始めの日（YYYY-MM-DD）' },
      endDate: { type: 'string', description: '新しい終わりの日（YYYY-MM-DD）' },
    },
    required: ['event', 'startDate', 'endDate'],
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      saved: rBool('直したか。false なら available も false で、理由は reason'),
      event: opt(rObj(EVENT_RETURN, '直した行事')),
      ...common('candidates'),
    },
  },
  async invoke(args, ctx) {
    const inv = await eventsOf(ctx);
    if (!inv) return { ...UNAVAILABLE, saved: false };
    const hit = await eventFor(inv.events, ctx.tenantId, str(args['event']).slice(0, 100), isLive);
    if (!('event' in hit)) return { saved: false, ...hit };
    const r = await inv.events.move(ctx.tenantId, ctx.userId, hit.event, { startDate: str(args['startDate']), endDate: str(args['endDate']) });
    return 'error' in r ? { available: false, saved: false, reason: r.error } : { saved: true, event: view(r) };
  },
};

/**
 * 行事に関わる品目と倍率を直す（第29.25.4節）。
 *
 * @remarks 危険度 `write-internal`。「関係ない」と言われた品目は、次の同じ行事でも入れない
 */
export const inventoryEventItem: Tool = {
  name: 'inventory.event_item',
  risk: 'write-internal',
  activityLabel: '行事に関わる品目を直しています',
  helpText: '会社の行事で多く出る品目と、ふだんの何倍かを直します。関係ない品目は外せます',
  description: '「初売りでは〇〇は関係ない」なら related を false にして、その行事からその品目を外す。「創業祭では〇〇が 3 倍出る」なら related を true、times を 3 にする。times は言われた数だけを入れ、言われていなければ 0 にする（推測しない）。品目 1 つずつ呼ぶ',
  args: {
    properties: {
      event: EVENT_ARG,
      item: { type: 'string', description: '品目の名前か、品目の ID（itemId）' },
      related: { type: 'boolean', description: 'この行事で多く出る品目なら true、関係ないなら false' },
      times: { type: 'number', description: 'ふだんの何倍か。言われていなければ 0' },
    },
    required: ['event', 'item', 'related', 'times'],
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      saved: rBool('直したか。false なら available も false で、理由は reason'),
      event: opt(rObj(EVENT_RETURN, '行事')),
      itemId: opt(rStr('品目の ID')),
      name: opt(rStr('品名')),
      related: opt(rBool('この行事で多く出る品目か')),
      times: opt(rStr('ふだんの何倍か（関係ないなら無い）')),
      ...common('candidates'),
    },
  },
  async invoke(args, ctx) {
    const inv = await eventsOf(ctx);
    if (!inv) return { ...UNAVAILABLE, saved: false };
    const { related, times } = args;
    if (typeof related !== 'boolean') return { available: false, saved: false, reason: 'related を true か false で入れてください' };
    const hit = await eventFor(inv.events, ctx.tenantId, str(args['event']).slice(0, 100), (e) => isLive(e) && e.kind === 'event');
    if (!('event' in hit)) return { saved: false, ...hit };
    const query = str(args['item']).slice(0, 100);
    const item = await resolveEventItem(inv.service, ctx.tenantId, query);
    if (!('item' in item)) return { available: false, saved: false, ...item };
    const r = await inv.events.setItem(ctx.tenantId, ctx.userId, hit.event, item.item.id, {
      related, times: related && typeof times === 'number' && Number.isFinite(times) && times > 0 ? Math.min(100, times) : null,
    });
    if ('error' in r) return { available: false, saved: false, reason: r.error };
    return { saved: true, event: view(hit.event), itemId: item.item.id, name: item.item.name, related, ...(r.factor !== null ? { times: factorText(r.factor) } : {}) };
  },
};

/** 品目を名前か ID で決める。1 つに決まらなければ候補を返す。 */
async function resolveEventItem(service: InventoryService, tenantId: string, query: string): Promise<{ item: InventoryItemView } | { reason: string; candidates?: { id: string; label: string }[] }> {
  if (!query) return { reason: '品目が指されていません' };
  const byId = (await service.list(tenantId)).find((i) => i.id === query);
  if (byId) return { item: byId };
  const found = await service.list(tenantId, { q: query });
  const same = found.filter((i) => i.name === query || i.sku === query);
  const one = same.length === 1 ? same[0] : found.length === 1 ? found[0] : undefined;
  if (one) return { item: one };
  return found.length
    ? { reason: '品目が 1 つに決まりません。どれか選んでください', candidates: found.slice(0, 10).map((i) => ({ id: i.id, label: i.name })) }
    : { reason: `「${query}」という品目はありません` };
}

/** 会社の行事のツール。 */
export const INVENTORY_EVENT_TOOLS: Tool[] = [inventoryEventOutlook, inventoryEventAdd, inventoryEventCancel, inventoryEventMove, inventoryEventItem];
