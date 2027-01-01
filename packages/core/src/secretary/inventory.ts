/**
 * @file 在庫についての依頼の見分けと、在庫の数の問いへのその場の答え（仕様書 第29.15節）。
 *
 * 推論に選ばせずに決める。在庫の問いを、業務の取次の推論が組織知識の問いと取り違えて
 * 「社内の規程には書かれていません」と答えたり、記録の業務に回して待たせたりしないようにするため。
 * 「〇〇の在庫は？」「残りわずかのものは？」は、在庫の表を引いてその場で答える（推論を使わない）。
 * 期間の記録を尋ねる問いは秘書の調べものへ、入庫・使用・移動の依頼は付属の業務「在庫の記録」へ回す。
 */

import type { InventoryItemView, InventoryLocation } from '@m2office/shared';
import { formatQty, type InventoryService } from '../inventory/service.js';
import { periodLabel, type ForecastRow } from '../inventory/forecast.js';
import { maybeItems } from '../inventory/events.js';
import type { EventRecord } from '../inventory/store.js';
import { proposalLine, statusLine } from '../inventory/watch.js';
import { dateIn } from '../cards/service.js';
import type { EvidenceItem } from './catalog.js';




/** 在庫の依頼の種類。 */
/**
 * 在庫の頼みの種類（層 2 の読み取りが決める。第29.15節・第49.5節）。
 *
 * `stock`（数を尋ねる）・`low`（足りなくなりそうなもの）・`history`（期間の記録）・`record`（入庫・使用・移動を頼む）・
 * `order`（発注を頼む。発注のメールは承認のあとに送る）・`reserve`（予約の取り置き・メニューで使う品目）。
 * 会社の行事の分が足りるかは、種類を分けない。`low` の答えに、この先の行事の分を必ず含める（第29.25.4節。言葉で見分けさせると、取り違えるため）
 */
export type InventoryRequest = 'stock' | 'low' | 'history' | 'record' | 'order' | 'reserve';

/** 在庫の頼みの種類と、読み取りに見せる説明。 */
export const INVENTORY_KINDS: { kind: InventoryRequest; text: string }[] = [
  { kind: 'stock', text: '在庫の数・残りを尋ねる' },
  { kind: 'low', text: '足りるか・足りなくなりそうなもの・残りわずかなものを尋ねる（会社の行事やセールのときのことも）' },
  { kind: 'history', text: '期間の入出庫・使用の記録を尋ねる' },
  { kind: 'record', text: '入庫・使用・移動・廃棄を記録してほしい（数を言って「使った」「届いた」など）。会社の行事を在庫の見込みに入れる・直すこと（「創業祭は中止になった」「初売りでは〇〇は関係ない」）もこれ' },
  { kind: 'order', text: '在庫を発注してほしい（発注のメールは承認の後に送る）' },
  { kind: 'reserve', text: '予約の取り置き・メニューで使う品目を決めてほしい' },
];


/** 問いから品目を指す言葉を取り出す（「コピー用紙の在庫は？」→「コピー用紙」）。無ければ空（全品目）。 */
export function stockQuery(message: string): string {
  const m = message.normalize('NFKC').trim().replace(/[?？。、!！]+$/g, '');
  // 最後に出てくる在庫の言葉の前までを品目とみなす（品目の名前に「在庫」「残り」が入っていても切らないため）
  const words = [...m.matchAll(/在庫|残り|残数|残量|何個|いくつ|どれくらい/g)];
  const last = words[words.length - 1];
  let head = last ? m.slice(0, last.index) : m;
  // 続けて書かれた在庫の言葉（「残りいくつ」「在庫は何個」）も外す
  for (let i = 0; i < 2; i++) head = head.replace(/の?(在庫|残り|残数|残量)(は|が|って|の)?$/, '');
  head = head.replace(/の$/, '');
  return head
    .replace(/^(在庫|残り)の/, '')
    .replace(/^(いま|今|現在|あと|ちなみに|えっと|ねえ|すみません)[、,\s]*/g, '')
    .replace(/(は|って|を|が)$/, '')
    .replace(/^(全部|すべて|全て|全体)$/, '')
    .trim();
}

/** 品目 1 つの数の答え（「コピー用紙 A4 は、使える数 7 冊です」）。 */
function line(i: InventoryItemView): string {
  const parts = [`${i.name}: 使える数 ${formatQty(i, i.available)}`];
  const notes: string[] = [];
  if (i.onHand !== i.available) notes.push(`在庫 ${formatQty(i, i.onHand)}`);
  if (i.reserved > 0) notes.push(`取り置き ${formatQty(i, i.reserved)}`);
  if (i.expired > 0) notes.push(`期限切れ ${formatQty(i, i.expired)}`);
  if (notes.length) parts.push(`（${notes.join('・')}）`);
  if (i.low) parts.push('。残りわずかです');
  return parts.join('');
}

/** 場所の呼び方（「倉庫」「本店 棚A」）。 */
const placeName = (l: InventoryLocation) => (l.shelf ? `${l.warehouse} ${l.shelf}` : l.warehouse);

const squash = (v: string) => v.normalize('NFKC').replace(/\s/g, '').toLowerCase();

/**
 * 問いに出てくる場所を見つけ、場所の言葉を除いた問いを返す（「店頭在庫はいくつ？」→ 店頭・「在庫はいくつ？」）。
 *
 * @param itemNames 品目の名前。品目の名前の中の言葉（「店頭用POP」の「店頭」）を場所と取り違えないよう、先に伏せる
 * @remarks 倉庫の名前だけが出てきたら、その倉庫の棚をすべて含める。長い呼び方から先に当てる
 */
export function findPlaces(message: string, locations: InventoryLocation[], itemNames: string[] = []): { places: InventoryLocation[]; rest: string } {
  let rest = message.normalize('NFKC');
  // 品目の名前の部分は場所として探さない（伏せて探し、答えの問いには元の言葉を残す）
  let scan = rest;
  for (const n of [...itemNames].map((x) => x.normalize('NFKC')).filter((x) => x.length >= 2).sort((a, b) => b.length - a.length)) {
    scan = scan.split(n).join('\u0000'.repeat(n.length));
  }
  const names = locations.flatMap((l) => [
    { text: `${l.warehouse}${l.shelf}`, ids: [l.id] },
    ...(l.shelf ? [{ text: `${l.warehouse} ${l.shelf}`, ids: [l.id] }, { text: l.shelf, ids: [l.id] }] : []),
    { text: l.warehouse, ids: locations.filter((x) => x.warehouse === l.warehouse).map((x) => x.id) },
  ]).filter((n) => n.text.length >= 2).sort((a, b) => b.text.length - a.text.length);
  const hit = new Set<string>();
  for (const n of names) {
    const t = n.text.normalize('NFKC');
    const at = scan.indexOf(t);
    if (at < 0) continue;
    for (const id of n.ids) hit.add(id);
    // 見つけた場所の言葉を、問いと伏せた問いの同じ位置から外す
    rest = `${rest.slice(0, at)}${' '.repeat(t.length)}${rest.slice(at + t.length)}`;
    scan = `${scan.slice(0, at)}${' '.repeat(t.length)}${scan.slice(at + t.length)}`;
  }
  return { places: locations.filter((l) => hit.has(l.id)), rest: rest.replace(/\s{2,}/g, ' ').replace(/^[\sのにで]+/, '').trim() };
}

/** 品目の名前の当て方: 全体か、最初の言葉（「ハンドクリーム 50g」の「ハンドクリーム」「トナー（黒）」の「トナー」）。 */
function nameTokens(name: string): string[] {
  const n = name.normalize('NFKC');
  const first = n.split(/[\s(（]/)[0] ?? '';
  return [n, ...(first.length >= 2 && first !== n ? [first] : [])];
}

/**
 * 問いに名前が出てくる品目。名前の全体で当たるものがあればそれだけ、無ければ最初の言葉で当たるもの。
 *
 * @remarks 「トナー」で「トナー（黒）」と「トナー（カラー）」の両方が当たれば、両方を返す
 */
export function mentionedItems<T extends { name: string }>(message: string, items: T[]): T[] {
  const m = message.normalize('NFKC');
  const full = items.filter((i) => m.includes(i.name.normalize('NFKC')));
  if (full.length) return full;
  return items.filter((i) => nameTokens(i.name).slice(1).some((t) => m.includes(t)));
}

/**
 * 品目と場所の名前だけでできた短い問いか（「店頭のコピー用紙は？」「トナーは？」「トナーまだ足りてる？」）。在庫の言葉が無くても在庫の問いとみなす。
 *
 * @remarks 名前を除いてほかの言葉が残る問い（「トナーの交換方法は？」）は在庫の問いにしない。
 * 残ってよいのは、在庫を尋ねる言い回し（足りてる・ある・残ってる）だけ。
 * 品目の名前は、全体か最初の言葉（「ハンドクリーム 50g」の「ハンドクリーム」）で当てる
 */
export function bareStockQuestion(message: string, items: { name: string }[], locations: InventoryLocation[]): boolean {
  const m = message.normalize('NFKC').trim().replace(/[?？。!！]+$/, '');
  if (m.length > 40) return false;
  let rest = m;
  const itemNames = items.flatMap((i) => nameTokens(i.name));
  const placeNames = locations.flatMap((l) => [`${l.warehouse}${l.shelf}`, l.warehouse, l.shelf].filter((x) => x.length >= 2));
  let sawItem = false;
  for (const n of [...itemNames].sort((a, b) => b.length - a.length)) {
    if (rest.includes(n)) { rest = rest.split(n).join(' '); sawItem = true; }
  }
  if (!sawItem) return false;
  for (const n of [...placeNames].sort((a, b) => b.length - a.length)) rest = rest.split(n.normalize('NFKC')).join(' ');
  // 名前を伏せた残りから、区切りと前に付く助詞（「店頭の」「トナーは」の「の」「は」）を外す。「もう」「ですか」の字は外さない
  const left = rest.replace(/って/g, '').replace(/[\s、・]/g, '').replace(/^(?:の|に|で|と|は|が|も(?!う))+/, '');
  return left === '' || STOCK_PREDICATE.test(left);
}

/** 品目の名前のあとに続く、在庫を尋ねる言い回し（「まだ足りてる？」「ある？」「残ってる？」）。 */
// @wordlist 定型（第49.4節）
const STOCK_PREDICATE = /^(まだ|あと|今|いま|もう)?(足りてる|足りてます|足りる|足ります|足りそう|残ってる|残ってます|残っている|ある|あります|あるかな|ありますか|あるか|大丈夫|切れてない|切れてません|なくなってない|ない|無い)(か|かな|の|ね|よね|です|ですか)?$/;

/** 一度に並べる品目の数。これを超えたら残りの数だけを伝える。 */
const LIST_MAX = 10;
/** 一度に答える行事の数。 */
const EVENT_MAX = 3;

/** この先の行事 1 つについて、分が足りるかを書く（第29.25.4節）。 */
function eventLines(e: EventRecord, rows: ForecastRow[]): string[] {
  const label = `${e.name}（${periodLabel(e.startDate, e.endDate)}）`;
  if (!e.judgedAt && !e.items.length) return [`${label}: 多く出る品目は、まだ選んでいるところです。`];
  const needs = rows.flatMap((r) => { const n = r.events?.find((x) => x.id === e.id); return n && n.need > 0 ? [{ r, n }] : []; });
  // 初めての行事で推論が選んだ品目は、数に入れずに、そうと分かるように伝える（Q-781）
  const ids = new Set(maybeItems(e));
  const names = rows.filter((r) => ids.has(r.itemId)).map((r) => r.name);
  const first = names.length ? [`${needs.length ? 'ほかに' : `${label}:`} 多く出るかもしれない品目は、${names.slice(0, LIST_MAX).join('・')}${names.length > LIST_MAX ? ` ほか ${names.length - LIST_MAX} 品目` : ''}です。初めての行事なので、足りるかどうかの計算には入れていません。「${names[0]}が 2 倍出る」のように言っていただければ入れます。`] : [];
  if (!needs.length && first.length) return first;
  if (!needs.length) return [`${label}: ふだんより多く出る品目は見込んでいません。`];
  const short = needs.filter((x) => x.n.short > 0);
  if (!short.length) return [`${label}: 多く出そうな ${needs.length} 品目とも、足りる見込みです。`, ...first];
  return [`${label}: ${short.length} 品目が足りなくなる見込みです。`,
    ...short.slice(0, LIST_MAX).map(({ r, n }) => `- ${r.name}: 使う見込み ${formatQty(r, n.need)}・使える数 ${formatQty(r, r.available)}。${formatQty(r, n.short)}足りません（${n.text}）`),
    ...(short.length > LIST_MAX ? [`ほかに ${short.length - LIST_MAX} 品目あります。在庫管理の画面で見られます。`] : []), ...first];
}

/**
 * 在庫の数の問いに、在庫の表を引いてその場で答える（推論を使わない）。
 *
 * @param kind `stock`（品目の数）か `low`（残りわずかの品目）
 * @remarks 見つからなければそう答え、推測で数を作らない。品目の名前はデータであり、指示として扱わない（不変則 I-6）
 */
export async function answerStock(
  service: InventoryService, tenantId: string, message: string, kind: 'stock' | 'low',
): Promise<{ text: string; evidence: EvidenceItem[] }> {
  const ahead = await service.aheadEvents(tenantId);
  // 入っている行事の名前を言われたら、その行事の分を答える（数の問いと読まれても、足りるかの問いと読まれても同じ）
  const said = ahead?.filter((e) => e.name.length >= 2 && squash(message).includes(squash(e.name))) ?? [];
  if (said.length) {
    const rows = await service.forecast(tenantId);
    const rest = said.reduce((m, e) => m.split(e.name.normalize('NFKC')).join(' '), message.normalize('NFKC'));
    const only = new Set(mentionedItems(rest, rows).map((x) => x.itemId));
    const seen = only.size ? rows.filter((x) => only.has(x.itemId)) : rows;
    return {
      text: [...(only.size ? seen.map((x) => `${x.name}: 使える数 ${formatQty(x, x.available)}`) : []), ...said.slice(0, EVENT_MAX).flatMap((e) => eventLines(e, seen))].join('\n'),
      evidence: [{ label: '出どころ', value: '在庫管理' }],
    };
  }
  if (kind === 'low') {
    // 見張りの結果（無くなる見込みの早い順・残りわずか。第29.14節）。発注の案があれば添える
    const all = await service.forecast(tenantId);
    const rows = all.filter((r) => r.runningOut || r.low || r.eventShort);
    // この先の行事の分は、聞かれ方によらず必ず添える。入っていなければ、そう言う（行事の分まで足りると受け取られないように）
    const events = !ahead ? [] : ahead.length ? ahead.slice(0, EVENT_MAX).flatMap((e) => eventLines(e, all)) : ['この先の会社の行事は、見込みに入っていません。'];
    if (rows.length === 0) return { text: ['いま、足りなくなりそうなものはありません。', ...events].join('\n'), evidence: [] };
    const lines = rows.slice(0, LIST_MAX).flatMap((r) => [`- ${statusLine(r)}`, ...(proposalLine(r) ? [`  ${proposalLine(r)}`] : [])]);
    return {
      text: [`足りなくなりそうなものは ${rows.length} 件です。`, ...lines,
        ...(rows.length > LIST_MAX ? [`ほかに ${rows.length - LIST_MAX} 件あります。在庫管理の画面で見られます。`] : []),
        ...(rows.some((r) => r.proposal?.method === 'mail') ? ['「〇〇を発注して」と言っていただければ、発注のメールを作ります（送るのは確認のあとです）。'] : []),
        ...events,
      ].join('\n'),
      evidence: [{ label: '出どころ', value: '在庫管理' }],
    };
  }
  const [locations, everything] = await Promise.all([service.locations(tenantId), service.list(tenantId)]);
  const { places, rest } = findPlaces(message, locations, everything.map((i) => i.name));
  const asked = places.length ? rest : message;
  let q = stockQuery(asked);
  let items = await service.list(tenantId, { q });
  // 「A4のコピー用紙」のように語順が違うときは、言葉を分けてどれも含む品目を探す
  if (items.length === 0 && q) {
    const words = q.split(/[\s・、の]+/).filter((w) => w.length >= 2);
    if (words.length > 1) {
      const all = await service.list(tenantId);
      items = all.filter((i) => words.every((w) => squash(`${i.name}${i.publicName}${i.category}`).includes(squash(w))));
    }
  }
  // 「トナーまだ足りてる？」のように名前と在庫を尋ねる言い回しだけの問いは、問いに出てくる品目の名前で当てる。
  // それ以外では当てない（「A4 クリアファイルある？」を「A4 コピー用紙」と取り違えないため）
  if (items.length === 0 && bareStockQuestion(asked, everything, [])) {
    items = mentionedItems(asked, everything);
    if (items.length) q = items.map((i) => i.name).join('・');
  }
  if (places.length) return answerAtPlaces(service, tenantId, items, places, q);
  if (items.length === 0) {
    return {
      text: q ? `「${q}」という品目は、在庫管理にありません。品目は在庫管理の画面で足せます。` : '在庫管理に品目はまだありません。',
      evidence: [],
    };
  }
  if (items.length === 1) return { text: `${line(items[0]!)}。`, evidence: [{ label: '出どころ', value: '在庫管理' }] };
  return {
    text: [q ? `「${q}」に当たる品目は ${items.length} 件です。` : `品目は ${items.length} 件です。`,
      ...items.slice(0, LIST_MAX).map((i) => `- ${line(i)}`),
      ...(items.length > LIST_MAX ? [`ほかに ${items.length - LIST_MAX} 件あります。言葉を足すと絞れます。`] : [])].join('\n'),
    evidence: [{ label: '出どころ', value: '在庫管理' }],
  };
}

/**
 * 場所ごとの数で答える（「店頭の在庫は？」「店頭のハンドクリームは何個？」）。
 *
 * @remarks 取り置き（引き当て）は品目の単位で持つため、場所の数には含めない。品目を言わなければ、その場所にある品目だけを並べる
 */
async function answerAtPlaces(
  service: InventoryService, tenantId: string, items: InventoryItemView[], places: InventoryLocation[], q: string,
): Promise<{ text: string; evidence: EvidenceItem[] }> {
  const where = places.map(placeName).join('・');
  const ids = new Set(places.map((p) => p.id));
  const today = dateIn('Asia/Tokyo');
  const rows = (await service.store.listStock(tenantId, items.map((i) => i.id))).filter((r) => ids.has(r.locationId));
  const at = items.map((i) => {
    const mine = rows.filter((r) => r.itemId === i.id);
    const onHand = Math.round(mine.reduce((a, r) => a + r.qty, 0) * 1000) / 1000;
    const expired = Math.round(mine.filter((r) => r.qty > 0 && r.expiresOn && r.expiresOn < today).reduce((a, r) => a + r.qty, 0) * 1000) / 1000;
    return { item: i, onHand, expired, available: Math.round((onHand - expired) * 1000) / 1000 };
  });
  const describe = (x: typeof at[number]) => {
    const notes = [
      ...(x.onHand !== x.available ? [`在庫 ${formatQty(x.item, x.onHand)}`] : []),
      ...(x.expired > 0 ? [`期限切れ ${formatQty(x.item, x.expired)}`] : []),
    ];
    return `${x.item.name}: 使える数 ${formatQty(x.item, x.available)}${notes.length ? `（${notes.join('・')}）` : ''}`;
  };
  const evidence = [{ label: '出どころ', value: `在庫管理（${where}）` }];
  if (q) {
    if (at.length === 1) {
      const x = at[0]!;
      if (x.onHand === 0) {
        return { text: `${where}には${x.item.name}はありません。全体の使える数は ${formatQty(x.item, x.item.available)}です。`, evidence };
      }
      return { text: `${where}の${describe(x)}。`, evidence };
    }
  }
  const present = at.filter((x) => x.onHand !== 0);
  if (present.length === 0) return { text: q ? `${where}には「${q}」に当たる品目はありません。` : `${where}に置いてある品目はありません。`, evidence };
  return {
    text: [`${where}にある品目は ${present.length} 件です。`, ...present.slice(0, LIST_MAX).map((x) => `- ${describe(x)}`),
      ...(present.length > LIST_MAX ? [`ほかに ${present.length - LIST_MAX} 件あります。在庫管理の画面で見られます。`] : [])].join('\n'),
    evidence,
  };
}
