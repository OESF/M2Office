/**
 * @file e-Tax に読み込む申告のデータ（`.xtx`。仕様書 第58.19.2節）を作る。
 *
 * 国税庁が公開している仕様（手続・帳票の版、欄のタグ、並び）に合わせて XML を組み立てる。**署名は付けない。** 会社の代表者が e-Tax のソフトに読み込んで、署名して送る。
 * 様式の形は、欄の番号を使った短い書き方（`タグ=欄`・`タグ(中身)`・`タグ=@会社の情報`・`タグ=#区分`）で持つ。値の無い欄は書かない。
 */

import type { BkFiler } from '@m2office/shared';
import type { Boxes } from './consumption.js';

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
  /** 還付の口座を書くか（戻る額があるとき） */
  refund: boolean;
}

/** 手続と帳票の版。2026-12-20 に公開されている仕様で確かめた。 */
export const CT_FORMS = {
  general: { procedure: 'RSH0020', version: '26.0.0', name: '消費税及び地方消費税申告(一般・法人)' },
  simple: { procedure: 'RSH0040', version: '26.0.0', name: '消費税及び地方消費税申告(簡易課税・法人)' },
} as const;

const rows = (id: string, list: [tag: string, no: string][]) => list.map(([t, no]) => `${t}=${id}:${no}`).join(' ');
/** 3 つ並んだ、税率ごとの欄。 */
const abc = (id: string, no: string, tags: string) => rows(id, tags.split(' ').map((t, i) => [t, `${no}${'ABC'[i]}`]));

/** 第一表と第二表の、頭の欄（一般用と簡易課税用で、タグの頭の 3 文字だけが違う）。 */
const head = (p: string) => `${p}00010=@TEISYUTSU_DAY ${p}00020=@ZEIMUSHO ${p}00030=@NOZEISHA_ADR ${p}00040=@NOZEISHA_TEL ${p}00050(${p}00060=@NOZEISHA_NM_KN ${p}00070=@NOZEISHA_NM) ${p}00080=@NOZEISHA_BANGO ${p}00090(${p}00100=@DAIHYO_NM_KN ${p}00110=@DAIHYO_NM)
  ${p}00120(${p}00130=@KAZEI_KIKAN_FROM ${p}00140=@KAZEI_KIKAN_TO) ${p}00150=@SHINKOKU_KBN ${p}00190=@KANPU_KINYUKIKAN ${p}00230=#no ${p}00240=#no`;
const head2 = (p: string) => `${p}00010=@NOZEISHA_ADR ${p}00020=@NOZEISHA_TEL ${p}00030(${p}00040=@NOZEISHA_NM_KN ${p}00050=@NOZEISHA_NM) ${p}00060(${p}00070=@DAIHYO_NM_KN ${p}00080=@DAIHYO_NM) ${p}00090(${p}00100=@KAZEI_KIKAN_FROM ${p}00110=@KAZEI_KIKAN_TO) ${p}00120=@SHINKOKU_KBN`;
const one = (id: string, list: string) => list.trim().split(/\s+/).map((x) => x.replace(/=(\S+?)(\)*)$/, `=${id}:$1C$2`)).join(' ');

/** 第一表の額の欄（2 つの様式で、並びは同じ）。 */
const amounts = (j: string, k: string) => `${j}00000(${one('h1', `${j}00010=1 ${j}00020=2`)} ${j}00040(${one('h1', `${j}00050=4 ${j}00060=5 ${j}00070=6 ${j}00080=7`)}) ${one('h1', `${j}00090=8 ${j}00100=9 ${j}00110=10 ${j}00120=11 ${j}00130=12`)} ${j}00170=*)
  ${k}00000(${k}00010(${one('h1', `${k}00020=17 ${k}00030=18`)}) ${k}00040(${one('h1', `${k}00050=19 ${k}00060=20`)}) ${one('h1', `${k}00070=21 ${k}00080=22 ${k}00090=23 ${k}00130=26`)})`;
const second = (o: string, q: string, s: string, t: string, u: string, v: string, w: string) => `${one('h2', `${o}00000=1`)} ${q}00000(${one('h2', `${q}00040=5 ${q}00050=6 ${q}00060=7`)}) ${one('h2', `${s}00000=11`)} ${t}00000(${one('h2', `${t}00040=15 ${t}00050=16`)}) ${one('h2', `${u}00000=17`)} ${v}00000(${one('h2', `${v}00010=18`)}) ${w}00000(${one('h2', `${w}00010=20 ${w}00040=23`)})`;
const notes = (l: string) => `${l}00000(${['10', '20', '30', '40'].map((n) => `${l}000${n}=#no`).join(' ')})`;

const GENERAL = `SHA010/11.0(
  SHA010-1(AAI00000(${head('AAI')}) ${amounts('AAJ', 'AAK').replace('AAJ00170=*', `AAJ00170(${one('h1', 'AAJ00180=15 AAJ00190=16')})`)} ${notes('AAL')} AAM00000(AAM00010=#no AAM00020=#all AAM00030=h:baseK))
  SHA010-2(AAN00000(${head2('AAN')}) ${second('AAP', 'AAQ', 'AAS', 'AAT', 'AAU', 'AAV', 'AAW')}))
SHB017/2.0(DSA00000(DSA00010(DSA00020=@KAZEI_KIKAN_FROM DSA00030=@KAZEI_KIKAN_TO) DSA00040=@NOZEISHA_NM)
  DSB00000(${abc('1-3', '1', 'DSB00010 DSB00020 DSB00030')}) DSC00000(DSC00010(${abc('1-3', '1-1', 'DSC00020 DSC00030 DSC00040')})) DSD00000(${abc('1-3', '2', 'DSD00010 DSD00020 DSD00030')})
  DSF00000(DSF00010(${abc('1-3', '4', 'DSF00020 DSF00030 DSF00040')}) DSF00050(${abc('1-3', '5', 'DSF00060 DSF00070 DSF00080')}) DSF00090(DSF00100(${abc('1-3', '5-1', 'DSF00110 DSF00120 DSF00130')}))
    DSF00170(${abc('1-3', '6', 'DSF00180 DSF00190 DSF00200')}) DSF00210(${abc('1-3', '7', 'DSF00220 DSF00230 DSF00240')}))
  ${one('1-3', 'DSG00000=8 DSH00000=9')} DSI00000(${one('1-3', 'DSI00010=10 DSI00020=11')}) DSJ00000(${one('1-3', 'DSJ00010=12 DSJ00020=13')}))
SHB033/2.0(DTA00000(DTA00010(DTA00020=@KAZEI_KIKAN_FROM DTA00030=@KAZEI_KIKAN_TO) DTA00040=@NOZEISHA_NM)
  DTB00000(DTB00010(${abc('2-3', '1', 'DTB00020 DTB00030 DTB00040')}) ${one('2-3', 'DTB00050=2 DTB00070=4')}) DTC00000(DTC00010=2-3:4C ${one('2-3', 'DTC00020=6 DTC00030=7')}) DTD00000=2-3:8%
  DTE00000(DTE00010(${abc('2-3', '9', 'DTE00020 DTE00030 DTE00040')}) DTE00050(${abc('2-3', '10', 'DTE00060 DTE00070 DTE00080')}) DTE00270(${abc('2-3', '11', 'DTE00280 DTE00290 DTE00300')}) DTE00310(${abc('2-3', '12', 'DTE00320 DTE00330 DTE00340')}) DTE00230(${abc('2-3', '17', 'DTE00240 DTE00250 DTE00260')}))
  DTF00000(${abc('2-3', '18', 'DTF00010 DTF00020 DTF00030')}) DTI00000(DTI00010(${abc('2-3', '26', 'DTI00020 DTI00030 DTI00040')})))`;

const t5 = (n: number) => String(n).padStart(5, '0');
/** 付表5-3 の、事業ごとの欄と、2 種類の事業の欄（番号が 40 ずつ・60 ずつ進む）。 */
const kinds = [1, 2, 3, 4, 5, 6];
const SIMPLE = `SHA020/10.0(
  SHA020-1(ABH00000(${head('ABH')}) ${amounts('ABI', 'ABJ').replace('ABI00170=*', one('h1', 'ABI00170=15 ABI00180=16'))} ${notes('ABK')}
    ABL00000(ABL00010=#no ABL00020(${kinds.map((k) => `ABL${t5(30 * k)}(ABL${t5(30 * k + 10)}=h:kind${k}K ABL${t5(30 * k + 20)}=5-3:${6 + k}%)`).join(' ')}) ABL00210=#special))
  SHA020-2(ABM00000(${head2('ABM')}) ${second('ABO', 'ABP', 'ABR', 'ABS', 'ABT', 'ABU', 'ABV')}))
SHB047/1.0(DUA00000(DUA00010(DUA00020=@KAZEI_KIKAN_FROM DUA00030=@KAZEI_KIKAN_TO) DUA00040=@NOZEISHA_NM)
  DUB00000(${abc('4-3', '1', 'DUB00010 DUB00020 DUB00030')}) DUC00000(${abc('4-3', '1-1', 'DUC00010 DUC00020 DUC00030')}) DUD00000(${abc('4-3', '2', 'DUD00010 DUD00020 DUD00030')})
  DUF00000(DUF00010(${abc('4-3', '4', 'DUF00020 DUF00030 DUF00040')}) DUF00050(${abc('4-3', '5', 'DUF00060 DUF00070 DUF00080')}) DUF00090(${abc('4-3', '6', 'DUF00100 DUF00110 DUF00120')}) DUF00130(${abc('4-3', '7', 'DUF00140 DUF00150 DUF00160')}))
  ${one('4-3', 'DUG00000=8 DUH00000=9')} DUI00000(${one('4-3', 'DUI00010=10 DUI00020=11')}) DUJ00000(${one('4-3', 'DUJ00010=12 DUJ00020=13')}))
SHB067/1.0(
  SHB067-1(DVA00000(DVA00010(DVA00020=@KAZEI_KIKAN_FROM DVA00030=@KAZEI_KIKAN_TO) DVA00040=@NOZEISHA_NM)
    DVB00000(DVB00010(${abc('5-3', '1', 'DVB00020 DVB00030 DVB00040')}) DVB00090(${abc('5-3', '3', 'DVB00100 DVB00110 DVB00120')}) DVB00130(${abc('5-3', '4', 'DVB00140 DVB00150 DVB00160')}))
    DVC00000(DVC00010=#kind ${abc('5-3', '5', 'DVC00020 DVC00030 DVC00040')})
    DVD00000(DVD00010(DVD00020(${abc('5-3', '6', 'DVD00030 DVD00040 DVD00050')}) ${kinds.map((k) => { const n = 60 * k; return `DVD${t5(n)}(${rows('5-3', [[`DVD${t5(n + 10)}`, `${6 + k}A`], [`DVD${t5(n + 20)}`, `${6 + k}B`]])} DVD${t5(n + 30)}(DVD${t5(n + 40)}=5-3:${6 + k}C DVD${t5(n + 50)}=5-3:${6 + k}%))`; }).join(' ')})
      DVD00420(DVD00430(${abc('5-3', '13', 'DVD00440 DVD00450 DVD00460')}) ${kinds.map((k) => { const n = 430 + 40 * k; return `DVD${t5(n)}(${abc('5-3', String(13 + k), [10, 20, 30].map((x) => `DVD${t5(n + x)}`).join(' '))})`; }).join(' ')})))
  SHB067-2(DVE00000(DVE00010(${abc('5-3', '20', 'DVE00020 DVE00030 DVE00040')}) DVE00050(DVE00060(DVE00070=#kind75 ${abc('5-3', '21', 'DVE00080 DVE00090 DVE00100')})
    DVE00110(${Array.from({ length: 15 }, (_, i) => `DVE${t5(120 + 40 * i)}(${abc('5-3', String(22 + i), [10, 20, 30].map((x) => `DVE${t5(120 + 40 * i + x)}`).join(' '))})`).join(' ')})) DVE00720(${abc('5-3', '37', 'DVE00730 DVE00740 DVE00750')}))))`;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const el = (tag: string, body: string, attrs = '') => `<${tag}${attrs}>${body}</${tag}>`;
const gen = (tag: string, v: string | number) => el(`gen:${tag}`, esc(String(v)));
/** 手続と区分だけは、共通の型ではなく消費税の様式の名前で書く（国税庁のスキーマの決まり）。 */
const own = (tag: string, v: string | number) => el(tag, esc(String(v)));
const RATE_NAME = ['', '90％', '80％', '70％', '60％', '50％', '40％'];

/** 日付を、元号の年月日にする（令和だけ）。 */
const day = (s: string): string => { const [y, m, d] = s.split('-').map(Number) as [number, number, number]; return gen('era', 5) + gen('yy', y - 2018) + gen('mm', m) + gen('dd', d); };

/** 電話番号を 3 つに分ける。区切りが無ければ、終わりの 4 桁ずつで分ける。 */
export function splitPhone(s: string): [string, string, string] | null {
  const t = s.normalize('NFKC').replace(/[^\d-]/g, '').split('-').filter(Boolean);
  const d = t.join('');
  if (t.length === 3 && t[0]!.length <= 6 && t[1]!.length <= 4 && t[2]!.length <= 4) return [t[0]!, t[1]!, t[2]!];
  return d.length === 10 || d.length === 11 ? [d.slice(0, d.length - 8), d.slice(-8, -4), d.slice(-4)] : null;
}

/** 申告のデータに書ける文字にする（半角のカナは全角に、改行は空白に）。 */
export const formText = (s: string): string => s.replace(/[ｦ-ﾟ]+/g, (x) => x.normalize('NFKC')).replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim();

/** 申告のデータに書けない字（人の名前などの、めったに使わない漢字や絵文字）。 */
export const badLetters = (s: string): string[] => [...new Set([...formText(s)].filter((c) => c.length > 1 || /[\ue000-\uf8ff\ufe00-\ufe0f]/.test(c)))];

/** 会社の情報（IT 部）。帳票は、ここの項目を番号で指す。 */
function about(i: XtxInput): Map<string, string> {
  const f = i.filer;
  const phone = splitPhone(f.phone);
  const zip = f.postalCode.replace(/\D/g, '');
  const form = CT_FORMS[i.rule];
  const r = f.refund;
  const account = !r ? '' : r.kind === 'post' ? gen('kigobango1', r.symbol) + gen('kigobango2', r.number)
    : `<gen:kinyukikan_NM kinyukikan_KB="${r.bankKind}">${esc(formText(r.bank))}</gen:kinyukikan_NM><gen:shiten_NM shiten_KB="${r.branchKind}">${esc(formText(r.branch))}</gen:shiten_NM>${gen('yokin', r.deposit)}${gen('koza', r.number)}`;
  const list: [string, string][] = [
    ['ZEIMUSHO', gen('zeimusho_CD', f.taxOffice) + gen('zeimusho_NM', i.officeName)], ['NOZEISHA_ID', f.etaxId],
    ['NOZEISHA_BANGO', f.corporateNumber ? gen('hojinbango', f.corporateNumber) : ''], ['NOZEISHA_NM_KN', esc(formText(f.nameKana))], ['NOZEISHA_NM', esc(formText(f.name))],
    ['NOZEISHA_ZIP', zip.length === 7 ? gen('zip1', zip.slice(0, 3)) + gen('zip2', zip.slice(3)) : ''], ['NOZEISHA_ADR', esc(formText(f.address))],
    ['NOZEISHA_TEL', phone ? phone.map((p, n) => gen(`tel${n + 1}`, p)).join('') : ''], ['KANPU_KINYUKIKAN', i.refund ? account : ''],
    ['DAIHYO_NM_KN', esc(formText(f.representativeKana))], ['DAIHYO_NM', esc(formText(f.representative))],
    ['TETSUZUKI', own('procedure_CD', form.procedure) + own('procedure_NM', form.name)], ['KAZEI_KIKAN_FROM', day(i.from)], ['KAZEI_KIKAN_TO', day(i.to)], ['SHINKOKU_KBN', own('kubun_CD', 1) + own('kubun_NM', '確定')],
  ];
  // 利用者識別番号は、空でも項目が要る
  return new Map(list.filter(([k, v]) => v !== '' || k === 'NOZEISHA_ID'));
}

/** e-Tax に読み込むデータを作る。 */
export function buildXtx(i: XtxInput): string {
  const it = about(i);
  const { boxes } = i;
  const form = CT_FORMS[i.rule];
  const thousand = (n: number | undefined) => (n === undefined ? undefined : Math.round(n / 1000));
  const kinds = boxes['5-3:6C'] === undefined ? [boxes['5-3:kind'] ?? 0] : [1, 2, 3, 4, 5, 6].filter((k) => boxes[`5-3:${6 + k}C`] !== undefined);
  const only = kinds.length === 1 ? kinds[0]! : 0;
  const kindNet = (k: number) => (only === k ? boxes['h1:15C']! - boxes['h:export']! : boxes[`5-3:${6 + k}C`]);
  const rate = (k: number) => (only === k ? '100.0' : boxes[`5-3:${6 + k}C`] === undefined ? undefined : percent(boxes[`5-3:${6 + k}C`]!, boxes['5-3:6C']!, 1));
  const value = (ref: string): string | undefined => {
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
  /** 短い書き方を読みながら、値のある欄だけを書く。 */
  const write = (text: string): string => {
    const tokens = text.match(/[^\s()]+|[()]/g)!;
    let at = 0;
    const list = (): string => {
      let out = '';
      while (at < tokens.length && tokens[at] !== ')') {
        const t = tokens[at++]!;
        const eq = t.indexOf('=');
        if (eq > 0) {
          const [tag, ref] = [t.slice(0, eq), t.slice(eq + 1)];
          if (ref.startsWith('@')) { if (it.has(ref.slice(1))) out += `<${tag} IDREF="${ref.slice(1)}"/>`; continue; }
          const v = ref.startsWith('#') ? flag(ref.slice(1)) : value(ref);
          if (v !== undefined) out += el(tag, v);
          continue;
        }
        at += 1;
        const body = list();
        at += 1;
        const [tag, version] = t.split('/') as [string, string?];
        if (version) out += el(tag, body, ` VR="${version}" id="${tag}-1" page="1" sakuseiDay="${i.today}" sakuseiNM="${esc(formText(i.filer.name))}" softNM="M2Office"`);
        else if (body) out += el(tag, body);
      }
      return out;
    };
    return list();
  };
  const forms = write(i.rule === 'simple' ? SIMPLE : GENERAL);
  const ids = [...forms.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]!);
  const ref = (id: string) => `<rdf:description about="#${id}"/>`;
  const catalog = `<CATALOG id="CATALOG"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:description id="REPORT"><SEND_DATA/><IT_SEC>${ref('IT')}</IT_SEC><FORM_SEC><rdf:Seq>${ids.map((id) => `<rdf:li>${ref(id)}</rdf:li>`).join('')}</rdf:Seq></FORM_SEC><TENPU_SEC/><XBRL_SEC/><XBRL2_1_SEC/><SOFUSHO_SEC/><ATTACH_SEC/><CSV_SEC/></rdf:description></rdf:RDF></CATALOG>`;
  const head = `<IT VR="1.5" id="IT">${[...it].map(([k, v]) => el(k, v, ` ID="${k}"`)).join('')}</IT>`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<DATA xmlns="http://xml.e-tax.nta.go.jp/XSD/shohi" xmlns:gen="http://xml.e-tax.nta.go.jp/XSD/general" id="DATA"><${form.procedure} VR="${form.version}" id="${form.procedure}">${catalog}<CONTENTS id="CONTENTS">${head}${forms}</CONTENTS></${form.procedure}></DATA>\n`;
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
