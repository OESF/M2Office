/**
 * @file e-Tax に読み込む申告のデータ（`.xtx`。仕様書 第58.19.2節）を作る。
 *
 * 国税庁が公開している仕様（手続・帳票の版、欄のタグ、並び）に合わせて XML を組み立てる。**署名は付けない。** 会社の代表者が e-Tax のソフトに読み込んで、署名して送る。
 * 様式の形は、`etax.ts` の短い書き方で持つ（`タグ=#区分` は、はい・いいえなどの区分）。
 * 食料品 1% の間の様式（第58.30.12節）は、同じ並びに 0.78% の欄が足される。前の様式ではその欄の値が無いので、書かれない。
 */

import { MY_NUMBER_SLOT, type BkFiler } from '@m2office/shared';
import { aboutFiler, cut, day, own, soleFiler, wrapReturn, writeForms, type FormItem } from './etax.js';
import type { Boxes } from './consumption.js';
import { costRows, type RefundForm, type RefundRow } from './refund.js';

/** 申告のデータの材料。 */
export interface XtxInput {
  rule: 'general' | 'simple';
  filer: BkFiler;
  officeName: string;
  /** 課税期間（`YYYY-MM-DD`） */
  from: string;
  to: string;
  /** 作った日 */
  today: string;
  boxes: Boxes;
  /** 個人事業主の屋号。個人の様式で作るときだけ渡す（法人では `undefined`） */
  shop?: string | undefined;
  /** 還付の口座を書くか（戻る額があるとき） */
  refund: boolean;
  /** 0.78% の欄がある様式で書くか（2027 年 4 月から後に終わる期間） */
  food?: boolean;
  /** 還付申告に関する明細書（控除しきれない税額が戻るときだけ） */
  statement?: RefundForm | null;
}

/** 手続と帳票の版。法人は 2026-12-20、個人は 2026-12-24 に、公開されている仕様で確かめた。個人の第一表と第二表は、版だけが法人より 1 つ小さい。 */
export const CT_FORMS = {
  general: { procedure: 'RSH0020', version: '26.0.0', name: '消費税及び地方消費税申告(一般・法人)' },
  simple: { procedure: 'RSH0040', version: '26.0.0', name: '消費税及び地方消費税申告(簡易課税・法人)' },
  'sole-general': { procedure: 'RSH0010', version: '26.1.0', name: '消費税及び地方消費税申告(一般・個人)' },
  'sole-simple': { procedure: 'RSH0030', version: '26.1.0', name: '消費税及び地方消費税申告(簡易課税・個人)' },
} as const;

/** 0.78% の欄がある様式の、手続と帳票の版。4 つの手続とも同じ版で、法人と個人の帳票の版も同じになる。 */
export const FOOD_FORMS = { procedure: '27.0.0', SHA010: '12.0', SHA020: '11.0', SHB017: '3.0', SHB033: '3.0', SHB047: '2.0', SHB067: '2.0' } as const;

/**
 * 新しい様式の、e-Tax の受付の始まりと、仕様を確かめた日。
 *
 * 版と欄は 2026-11-30 付の**下書き**の仕様による。確定した仕様と見比べたら `checkedOn` にその日を入れる。入れるまで、ファイルは渡さない（Q-680）。
 */
export const FOOD_ETAX: { from: string; checkedOn: string } = { from: '2027-05-24', checkedOn: '' };

const rows = (id: string, list: [tag: string, no: string][]) => list.map(([t, no]) => `${t}=${id}:${no}`).join(' ');
/** 3 つ並んだ、税率ごとの欄。 */
const abc = (id: string, no: string, tags: string) => rows(id, tags.split(' ').map((t, i) => [t, `${no}${'ABC'[i]}`]));
/** 0.78% の欄から始まる 4 つの欄。0.78% のタグの番号は、軽減の欄より 5 小さい。 */
const yabc = (id: string, no: string, tags: string) => { const [t] = tags.split(' ') as [string]; return `${t.slice(0, 3)}${String(Number(t.slice(3)) - 5).padStart(5, '0')}=${id}:${no}Y ${abc(id, no, tags)}`; };

/** 第一表と第二表の、頭の欄（一般用と簡易課税用で、タグの頭の 3 文字だけが違う）。 */
const head = (p: string) => `${p}00010=@TEISYUTSU_DAY ${p}00020=@ZEIMUSHO ${p}00030=@NOZEISHA_ADR ${p}00040=@NOZEISHA_TEL ${p}00050(${p}00060=@NOZEISHA_NM_KN ${p}00070=@NOZEISHA_NM) ${p}00080=@NOZEISHA_BANGO ${p}00090(${p}00100=@DAIHYO_NM_KN ${p}00110=@DAIHYO_NM)
  ${p}00120(${p}00130=@KAZEI_KIKAN_FROM ${p}00140=@KAZEI_KIKAN_TO) ${p}00150=@SHINKOKU_KBN ${p}00190=@KANPU_KINYUKIKAN ${p}00230=#no ${p}00240=#no`;
const head2 = (p: string) => `${p}00010=@NOZEISHA_ADR ${p}00020=@NOZEISHA_TEL ${p}00030(${p}00040=@NOZEISHA_NM_KN ${p}00050=@NOZEISHA_NM) ${p}00060(${p}00070=@DAIHYO_NM_KN ${p}00080=@DAIHYO_NM) ${p}00090(${p}00100=@KAZEI_KIKAN_FROM ${p}00110=@KAZEI_KIKAN_TO) ${p}00120=@SHINKOKU_KBN`;
const one = (id: string, list: string) => list.trim().split(/\s+/).map((x) => x.replace(/=(\S+?)(\)*)$/, `=${id}:$1C$2`)).join(' ');

/** 第一表の額の欄（2 つの様式で、並びは同じ）。 */
const amounts = (j: string, k: string) => `${j}00000(${one('h1', `${j}00010=1 ${j}00020=2`)} ${j}00040(${one('h1', `${j}00050=4 ${j}00060=5 ${j}00070=6 ${j}00080=7`)}) ${one('h1', `${j}00090=8 ${j}00100=9 ${j}00110=10 ${j}00120=11 ${j}00130=12`)} ${j}00170=*)
  ${k}00000(${k}00010(${one('h1', `${k}00020=17 ${k}00030=18`)}) ${k}00040(${one('h1', `${k}00050=19 ${k}00060=20`)}) ${one('h1', `${k}00070=21 ${k}00080=22 ${k}00090=23 ${k}00130=26`)})`;
/** 第二表の額の欄。0.78% の欄がある様式では、欄の番号がずれる（`now` の右）。 */
const second = (o: string, q: string, s: string, t: string, u: string, v: string, w: string) => `${one('h2', `${o}00000=1`)} ${q}00000(${q}00035=h2:sy ${q}00040=h2:sa ${q}00050=h2:sb ${q}00060=h2:sall) ${s}00000=h2:tax ${t}00000(${t}00035=h2:ty ${t}00040=h2:ta ${t}00050=h2:tb) ${u}00000=h2:back ${v}00000(${v}00010=h2:sales) ${w}00000(${w}00010=h2:local ${w}00040=h2:now)`;
/** {@link second} の欄の、様式ごとの番号。 */
const SECOND: Record<string, [old: string, now: string]> = { sy: ['', '5'], sa: ['5', '6'], sb: ['6', '7'], sall: ['7', '8'], tax: ['11', '12'], ty: ['', '16'], ta: ['15', '17'], tb: ['16', '18'], back: ['17', '19'], sales: ['18', '20'], local: ['20', '22'], now: ['23', '25'] };
const notes = (l: string) => `${l}00000(${['10', '20', '30', '40'].map((n) => `${l}000${n}=#no`).join(' ')})`;

/** 個人の様式。法人の名称と代表者の欄に、屋号と本人の名前を書く。 */
const forSole = (text: string, id: string, version: string) => text.replace(/SHA0[12]0\/[\d.]+/, `${id}/${version}`)
  .replace(/(AAI00060|AAI00070|AAN00040|AAN00050|ABH00060|ABH00070|ABM00040|ABM00050)=@NOZEISHA_NM/g, '$1=@NOZEISHA_YAGO').replace(/@DAIHYO_NM/g, '@NOZEISHA_NM');

const GENERAL = `SHA010/11.0(
  SHA010-1(AAI00000(${head('AAI')}) ${amounts('AAJ', 'AAK').replace('AAJ00170=*', `AAJ00170(${one('h1', 'AAJ00180=15 AAJ00190=16')})`)} ${notes('AAL')} AAM00000(AAM00010=#no AAM00020=#all AAM00030=h:baseK))
  SHA010-2(AAN00000(${head2('AAN')}) ${second('AAP', 'AAQ', 'AAS', 'AAT', 'AAU', 'AAV', 'AAW')}))
SHB017/2.0(DSA00000(DSA00010(DSA00020=@KAZEI_KIKAN_FROM DSA00030=@KAZEI_KIKAN_TO) DSA00040=@NOZEISHA_NM)
  DSB00000(${yabc('1-3', '1', 'DSB00010 DSB00020 DSB00030')}) DSC00000(DSC00010(${yabc('1-3', '1-1', 'DSC00020 DSC00030 DSC00040')})) DSD00000(${yabc('1-3', '2', 'DSD00010 DSD00020 DSD00030')})
  DSF00000(DSF00010(${yabc('1-3', '4', 'DSF00020 DSF00030 DSF00040')}) DSF00050(${yabc('1-3', '5', 'DSF00060 DSF00070 DSF00080')}) DSF00090(DSF00100(${yabc('1-3', '5-1', 'DSF00110 DSF00120 DSF00130')}))
    DSF00170(${yabc('1-3', '6', 'DSF00180 DSF00190 DSF00200')}) DSF00210(${yabc('1-3', '7', 'DSF00220 DSF00230 DSF00240')}))
  ${one('1-3', 'DSG00000=8 DSH00000=9')} DSI00000(${one('1-3', 'DSI00010=10 DSI00020=11')}) DSJ00000(${one('1-3', 'DSJ00010=12 DSJ00020=13')}))
SHB033/2.0(DTA00000(DTA00010(DTA00020=@KAZEI_KIKAN_FROM DTA00030=@KAZEI_KIKAN_TO) DTA00040=@NOZEISHA_NM)
  DTB00000(DTB00010(${yabc('2-3', '1', 'DTB00020 DTB00030 DTB00040')}) ${one('2-3', 'DTB00050=2 DTB00070=4')}) DTC00000(DTC00010=2-3:4C ${one('2-3', 'DTC00020=6 DTC00030=7')}) DTD00000=2-3:8%
  DTE00000(DTE00010(${yabc('2-3', '9', 'DTE00020 DTE00030 DTE00040')}) DTE00050(${yabc('2-3', '10', 'DTE00060 DTE00070 DTE00080')}) DTE00270(${yabc('2-3', '11', 'DTE00280 DTE00290 DTE00300')}) DTE00310(${yabc('2-3', '12', 'DTE00320 DTE00330 DTE00340')}) DTE00230(${yabc('2-3', '17', 'DTE00240 DTE00250 DTE00260')}))
  DTF00000(${yabc('2-3', '18', 'DTF00010 DTF00020 DTF00030')}) DTI00000(DTI00010(${yabc('2-3', '26', 'DTI00020 DTI00030 DTI00040')})))`;

const t5 = (n: number) => String(n).padStart(5, '0');
/** 付表5-3 の、事業ごとの欄と、2 種類の事業の欄（番号が 40 ずつ・60 ずつ進む）。 */
const kinds = [1, 2, 3, 4, 5, 6];
const SIMPLE = `SHA020/10.0(
  SHA020-1(ABH00000(${head('ABH')}) ${amounts('ABI', 'ABJ').replace('ABI00170=*', one('h1', 'ABI00170=15 ABI00180=16'))} ${notes('ABK')}
    ABL00000(ABL00010=#no ABL00020(${kinds.map((k) => `ABL${t5(30 * k)}(ABL${t5(30 * k + 10)}=h:kind${k}K ABL${t5(30 * k + 20)}=5-3:${6 + k}%)`).join(' ')}) ABL00210=#special))
  SHA020-2(ABM00000(${head2('ABM')}) ${second('ABO', 'ABP', 'ABR', 'ABS', 'ABT', 'ABU', 'ABV')}))
SHB047/1.0(DUA00000(DUA00010(DUA00020=@KAZEI_KIKAN_FROM DUA00030=@KAZEI_KIKAN_TO) DUA00040=@NOZEISHA_NM)
  DUB00000(${yabc('4-3', '1', 'DUB00010 DUB00020 DUB00030')}) DUC00000(${yabc('4-3', '1-1', 'DUC00010 DUC00020 DUC00030')}) DUD00000(${yabc('4-3', '2', 'DUD00010 DUD00020 DUD00030')})
  DUF00000(DUF00010(${yabc('4-3', '4', 'DUF00020 DUF00030 DUF00040')}) DUF00050(${yabc('4-3', '5', 'DUF00060 DUF00070 DUF00080')}) DUF00090(${yabc('4-3', '6', 'DUF00100 DUF00110 DUF00120')}) DUF00130(${yabc('4-3', '7', 'DUF00140 DUF00150 DUF00160')}))
  ${one('4-3', 'DUG00000=8 DUH00000=9')} DUI00000(${one('4-3', 'DUI00010=10 DUI00020=11')}) DUJ00000(${one('4-3', 'DUJ00010=12 DUJ00020=13')}))
SHB067/1.0(
  SHB067-1(DVA00000(DVA00010(DVA00020=@KAZEI_KIKAN_FROM DVA00030=@KAZEI_KIKAN_TO) DVA00040=@NOZEISHA_NM)
    DVB00000(DVB00010(${abc('5-3', '1', 'DVB00020 DVB00030 DVB00040')}) DVB00090(${abc('5-3', '3', 'DVB00100 DVB00110 DVB00120')}) DVB00130(${abc('5-3', '4', 'DVB00140 DVB00150 DVB00160')}))
    DVC00000(DVC00010=#kind ${abc('5-3', '5', 'DVC00020 DVC00030 DVC00040')})
    DVD00000(DVD00010(DVD00020(${abc('5-3', '6', 'DVD00030 DVD00040 DVD00050')}) ${kinds.map((k) => { const n = 60 * k; return `DVD${t5(n)}(${rows('5-3', [[`DVD${t5(n + 10)}`, `${6 + k}A`], [`DVD${t5(n + 20)}`, `${6 + k}B`]])} DVD${t5(n + 30)}(DVD${t5(n + 40)}=5-3:${6 + k}C DVD${t5(n + 50)}=5-3:${6 + k}%))`; }).join(' ')})
      DVD00420(DVD00430(${abc('5-3', '13', 'DVD00440 DVD00450 DVD00460')}) ${kinds.map((k) => { const n = 430 + 40 * k; return `DVD${t5(n)}(${abc('5-3', String(13 + k), [10, 20, 30].map((x) => `DVD${t5(n + x)}`).join(' '))})`; }).join(' ')})))
  SHB067-2(DVE00000(DVE00010(${abc('5-3', '20', 'DVE00020 DVE00030 DVE00040')}) DVE00050(DVE00060(DVE00070=#kind75 ${abc('5-3', '21', 'DVE00080 DVE00090 DVE00100')})
    DVE00110(${Array.from({ length: 15 }, (_, i) => `DVE${t5(120 + 40 * i)}(${abc('5-3', String(22 + i), [10, 20, 30].map((x) => `DVE${t5(120 + 40 * i + x)}`).join(' '))})`).join(' ')})) DVE00720(${abc('5-3', '37', 'DVE00730 DVE00740 DVE00750')}))))`;

/** 還付申告に関する明細書（法人は 2 枚で千円、個人は円。版はどちらも 2.0）。`X` は法人 `CI`・個人 `CJ`。 */
const cost = (x: string, at: number, id: string) => `${x}D${t5(at)}(${x}D${t5(at + 10)}=r:${id}:book ${x}D${t5(at + 20)}=r:${id}:off ${x}D${t5(at + 30)}=r:${id}:taxed)`;
const refundHead = (x: string) => `${x}A00000(${x}A00010(${x}A00020=@KAZEI_KIKAN_FROM ${x}A00030=@KAZEI_KIKAN_TO) ${x}A00040=@NOZEISHA_ADR ${x}A00050=@NOZEISHA_NM)
  ${x}B00000(${x}B00010=r:export ${x}B00020=r:invest ${x}B00030(${x}B00040=r:other ${x}B00050=r:why))
  ${x}C00000(${x}C00010(${x}C00020=r:method ${x}C00030*sales(${x}C00040=.what ${x}C00050=.on ${x}C00060=.same ${x}C00070=.amount ${x}C00080=.party ${x}C00090=.address))
    ${x}C00100(${x}C00110*exports(${x}C00120=.party ${x}C00130=.address ${x}C00140=.amount ${x}C00150=.what ${x}C00160=.customs) ${x}C00170(${x}C00250(${x}C00260=r:broker ${x}C00270=r:brokerAddress))))`;
/** 主な棚卸資産か固定資産の一覧。`tags` は、種類・年月日・継続・額・登録番号・名称・所在地の順。 */
const bought = (list: string, box: string, method: string, row: string, tags: string) => { const [what, on, same, amount, number, party, address] = tags.split(' '); return `${box}(${method}=r:method ${row}*${list}(${what}=.what ${on}=.on ${same === '-' ? '' : `${same}=.same`} ${amount}=.amount ${number}=.number ${party}=.party ${address}=.address))`; };
const REFUND = `SHC015/2.0(SHC015-1(${refundHead('CI')})
  SHC015-2(CID00000(CID00010(CID00020=r:method CID00030(${cost('CI', 40, 'goods')} ${cost('CI', 80, 'sga')} ${cost('CI', 120, 'other')} ${cost('CI', 160, 'rest')} ${cost('CI', 200, 'sum')})
      CID00240=r:method CID00250(${cost('CI', 260, 'fixed')} ${cost('CI', 300, 'deferred')} ${cost('CI', 340, 'misc')} ${cost('CI', 380, 'assets')}) CID00420=r:tax)
    ${bought('stock', 'CID00430', 'CID00440', 'CID00450', 'CID00460 CID00470 CID00480 CID00490 CID00495 CID00500 CID00510')} ${bought('assets', 'CID00520', 'CID00530', 'CID00540', 'CID00550 CID00560 - CID00570 CID00575 CID00580 CID00590')}) CIE00000=r:note))`;
const REFUND_SOLE = `SHC025/2.0(SHC025-1(${refundHead('CJ')})
  SHC025-2(CJD00000(CJD00010(CJD00020=r:method CJD00030(${cost('CJ', 40, 'goods')} ${cost('CJ', 80, 'sga')} ${cost('CJ', 120, 'fixed')} ${cost('CJ', 160, 'sum')}) CJD00510=r:sum:taxed CJD00520=r:tax)
    ${bought('stock', 'CJD00530', 'CJD00540', 'CJD00550', 'CJD00560 CJD00570 CJD00580 CJD00590 CJD00595 CJD00600 CJD00610')} ${bought('assets', 'CJD00620', 'CJD00630', 'CJD00640', 'CJD00650 CJD00660 - CJD00670 CJD00675 CJD00680 CJD00690')}) CJE00000(CJE00010=r:year CJE00020=r:note)))`;

/** 新しい様式の、納税地の前に足された郵便番号の欄（第一表と第二表）。 */
const ZIP_BOX: Record<string, string> = { AAI00030: 'AAI00023', AAN00010: 'AAN00013', ABH00030: 'ABH00023', ABM00010: 'ABM00013' };
const withZip = (text: string) => text.replace(/(\w{8})=@NOZEISHA_ADR\b/g, (m, tag: string) => (ZIP_BOX[tag] ? `${ZIP_BOX[tag]}=@NOZEISHA_ZIP ${m}` : m));

/** 明細書の欄の値と、くり返しの一覧。 */
function refundValues(f: RefundForm, to: string): { value: Record<string, string | undefined>; list: (name: string) => FormItem[] } {
  const kubun = (n: number) => own('kubun_CD', n);
  const unit = (n: number) => String(f.sole ? n : Math.trunc(n / 1000));
  const [export_, invest, other] = [f.reasons.export, f.reasons.invest, f.reasons.other !== ''].map((x) => kubun(x ? 1 : 2));
  const a = f.answers;
  const value: Record<string, string | undefined> = {
    export: export_, invest, other, why: cut(f.reasons.other, 60), method: kubun(f.excluded ? 2 : 1), broker: cut(a.broker, 30), brokerAddress: cut(a.brokerAddress, 60), tax: unit(f.tax), note: cut(a.note, 200),
    // 特殊事情を書くときだけ、年も書く
    year: a.note ? day(to).replace(/<gen:mm>.*$/, '') : undefined,
    ...Object.fromEntries(costRows(f).flatMap((r) => (['book', 'off', 'taxed'] as const).map((k) => [`${r.id}:${k}`, String(r[k])]))),
  };
  const item = (r: RefundRow): FormItem => ({ what: cut(r.what, 10), on: r.on ? day(r.on) : undefined, same: r.on ? undefined : '継続', amount: unit(r.amount), party: cut(r.party, 30), address: cut(r.address, 100), number: r.number || undefined, customs: undefined });
  const lists: Record<string, FormItem[]> = { sales: f.sales.map(item), exports: f.exports.map((r) => ({ ...item(r), what: cut(r.what, 40), customs: cut(a.customs, 20) })), stock: f.stock.map(item), assets: f.assets.map(item) };
  return { value, list: (name) => lists[name] ?? [] };
}

const RATE_NAME = ['', '90％', '80％', '70％', '60％', '50％', '40％'];

/** e-Tax に読み込むデータを作る。 */
export function buildXtx(i: XtxInput): string {
  const { boxes } = i;
  const sole = i.shop !== undefined;
  const known = CT_FORMS[sole ? `sole-${i.rule}` as const : i.rule];
  const form = i.food ? { ...known, version: FOOD_FORMS.procedure } : known;
  const statement = i.statement ? refundValues(i.statement, i.to) : null;
  const thousand = (n: number | undefined) => (n === undefined ? undefined : Math.round(n / 1000));
  const kinds = boxes['5-3:6C'] === undefined ? [boxes['5-3:kind'] ?? 0] : [1, 2, 3, 4, 5, 6].filter((k) => boxes[`5-3:${6 + k}C`] !== undefined);
  const only = kinds.length === 1 ? kinds[0]! : 0;
  // 1% の売上は、事業区分ごとの欄に入れない（第58.30.4節）。食料品だけの会社は、欄を空ける
  const onlyNet = boxes['h:food'] !== undefined && boxes['h1:15C']! - boxes['h:export']! === boxes['h:food'] ? undefined : boxes['h1:15C']! - boxes['h:export']! - (boxes['h:food'] ?? 0);
  const kindNet = (k: number) => (only === k ? onlyNet : boxes[`5-3:${6 + k}C`]);
  const rate = (k: number) => (only === k ? (onlyNet === undefined ? undefined : '100.0') : boxes[`5-3:${6 + k}C`] === undefined ? undefined : percent(boxes[`5-3:${6 + k}C`]!, boxes['5-3:6C']!, 1));
  const value = (ref: string): string | undefined => {
    if (ref.startsWith('r:')) return statement?.value[ref.slice(2)];
    const moved = ref.startsWith('h2:') ? SECOND[ref.slice(3)] : undefined;
    if (moved) { const no = moved[i.food ? 1 : 0]; return no ? str(boxes[`h2:${no}C`]) : undefined; }
    if (ref === 'h:baseK') return str(thousand(boxes['h:base']));
    const kind = /^h:kind(\d)K$/.exec(ref);
    if (kind) return str(thousand(kindNet(Number(kind[1]))));
    const ratio = /^5-3:(\d+)%$/.exec(ref);
    if (ratio) return rate(Number(ratio[1]) - 6);
    if (ref === '2-3:8%') return percent(boxes['2-3:4C']!, boxes['2-3:7C']!, 2);
    const other = PAIRED.get(ref);
    if (other && boxes[ref] === 0 && (OTHER[ref] || boxes[other] !== 0)) return undefined;
    return str(boxes[ref]);
  };
  const flag = (name: string): string | undefined => {
    if (name === 'no') return own('kubun_CD', 2);
    if (name === 'all') return own('kubun_CD', 3);
    if (name === 'special') return own('kubun_CD', boxes['5-3:37C'] !== undefined && boxes['5-3:37C'] !== boxes['5-3:20C'] ? 1 : 2);
    const k = boxes[`5-3:${name}`];
    return k ? own('kubun_CD', k) + own('kubun_NM', RATE_NAME[k]!) : undefined;
  };
  const shop = cut(i.shop ?? '', 30);
  const it = aboutFiler(sole ? soleFiler(i.filer) : i.filer, i.officeName, i.refund, form, [...(sole ? [['NOZEISHA_BANGO', MY_NUMBER_SLOT] as [string, string]] : []), ['NOZEISHA_YAGO', shop ?? ''], ['KAZEI_KIKAN_FROM', day(i.from)], ['KAZEI_KIKAN_TO', day(i.to)], ['SHINKOKU_KBN', own('kubun_CD', 1) + own('kubun_NM', '確定')]]);
  const text = i.rule === 'simple' ? SIMPLE : GENERAL;
  const main = !sole ? text : i.rule === 'simple' ? forSole(text, 'SHA020', '9.0') : forSole(text, 'SHA010', '10.0');
  // 新しい様式は、同じ並びで版が変わり、郵便番号の欄が足される
  const versioned = i.food ? withZip(main.replace(/(SH[AB]\d{3})\/[\d.]+/g, (_, id: keyof typeof FOOD_FORMS) => `${id}/${FOOD_FORMS[id]}`)) : main;
  const forms = writeForms(statement ? `${versioned} ${sole ? REFUND_SOLE : REFUND}` : versioned, { it, ...(statement ? { list: statement.list } : {}), today: i.today, name: i.filer.name, value: (ref) => (ref.startsWith('#') ? flag(ref.slice(1)) : value(ref)) });
  return wrapReturn('shohi', form, it, forms);
}

/** 納める欄と戻る欄は、どちらかだけを書く（当てはまらないほうは空ける）。 */
const OTHER: Record<string, string> = Object.fromEntries([['h1:8C', 'h1:9C'], ['h1:12C', 'h1:11C'], ['h1:17C', 'h1:18C'], ['h1:19C', 'h1:20C'], ['h1:23C', 'h1:22C'], ...['1-3', '4-3'].flatMap((f) => [[`${f}:8C`, `${f}:9C`], [`${f}:10C`, `${f}:11C`], [`${f}:12C`, `${f}:13C`]])]);
const PAIRED = new Map([...Object.entries(OTHER), ...Object.entries(OTHER).map(([back, pay]): [string, string] => [pay, back])]);

const str = (n: number | undefined): string | undefined => (n === undefined ? undefined : String(n));
/** 割合（%）を、決まった桁で切り捨てて出す。 */
function percent(n: number, d: number, digits: number): string {
  if (d <= 0) return '0';
  return (Math.floor((Math.max(0, n) * 100 * 10 ** digits) / d) / 10 ** digits).toFixed(digits);
}
