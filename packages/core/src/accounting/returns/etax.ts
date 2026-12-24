/**
 * @file e-Tax に読み込むデータ（`.xtx`）の、どの申告書でも同じ部分（仕様書 第58.19.2節）。会社の情報（IT 部）・帳票の書き出し・全体の包み。
 *
 * 様式の形は、短い書き方の文字で持つ。値の無い欄と、中身の無い入れ物は書かない。
 * - `タグ=欄`（値）・`タグ=@項目`（会社の情報を指す）・`タグ(中身)`（入れ物）・`タグ*一覧(中身)`（くり返し。中の `.名前` は 1 件の値、`タグ*.名前` は 1 件が持つ一覧）・`タグ/版(中身)`（帳票）
 */

import type { BkFiler } from '@m2office/shared';

export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const el = (tag: string, body: string, attrs = '') => `<${tag}${attrs}>${body}</${tag}>`;
export const gen = (tag: string, v: string | number) => el(`gen:${tag}`, esc(String(v)));
/** 手続と区分だけは、共通の型ではなく申告書の様式の名前で書く（国税庁のスキーマの決まり）。 */
export const own = (tag: string, v: string | number) => el(tag, esc(String(v)));
/** 元号の番号・始まりの日・西暦との差（新しい順）。 */
const ERAS: [era: number, from: string, minus: number][] = [[5, '2019-05-01', 2018], [4, '1989-01-08', 1988], [3, '1926-12-25', 1925], [2, '1912-07-30', 1911], [1, '1868-01-25', 1867]];
/** 日付を、元号の年月日にする（生年月日があるので、明治から）。 */
export const day = (s: string): string => {
  const [y, m, d] = s.split('-').map(Number) as [number, number, number];
  const [era, , minus] = ERAS.find(([, from]) => s >= from) ?? ERAS.at(-1)!;
  return gen('era', era) + gen('yy', y - minus) + gen('mm', m) + gen('dd', d);
};
/** 日付の月と日だけ。 */
export const monthDay = (s: string): string => gen('mm', Number(s.slice(5, 7))) + gen('dd', Number(s.slice(8, 10)));
/** 電話番号の 3 つの欄。 */
export const phoneOf = (s: string): string => splitPhone(s)?.map((p, n) => gen(`tel${n + 1}`, p)).join('') ?? '';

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

/** 日付の年と月だけを、元号の年月にする。 */
export const yearMonth = (s: string): string => day(s).replace(/<gen:dd>.*$/, '');

/** 会社の情報（IT 部）の項目の並び。 */
const ABOUT = ['ZEIMUSHO', 'NOZEISHA_ID', 'NOZEISHA_BANGO', 'NOZEISHA_NM_KN', 'NOZEISHA_NM', 'NOZEISHA_ZIP', 'NOZEISHA_ADR', 'ICHIGATSUIPPI_ADR', 'NOZEISHA_YAGO', 'NOZEISHA_TEL', 'BIRTHDAY', 'SHIHON_KIN', 'JIGYO_NAIYO', 'SHOKUGYO', 'KANPU_KINYUKIKAN', 'DAIHYO_NM_KN', 'DAIHYO_NM', 'DAIHYO_ADR',
  'TETSUZUKI', 'NENBUN', 'JIGYO_NENDO_FROM', 'JIGYO_NENDO_TO', 'KAZEI_KIKAN_FROM', 'KAZEI_KIKAN_TO', 'SHINKOKU_KBN'];

/** 会社の情報（IT 部）の、どの申告書でも書く項目。帳票は、ここの項目を番号で指す。 */
export function aboutFiler(f: BkFiler, officeName: string, refund: boolean, procedure: { procedure: string; name: string }, more: [string, string][]): Map<string, string> {
  const zip = f.postalCode.replace(/\D/g, '');
  const r = f.refund;
  const account = !r ? '' : r.kind === 'post' ? gen('kigobango1', r.symbol) + gen('kigobango2', r.number)
    : `<gen:kinyukikan_NM kinyukikan_KB="${r.bankKind}">${esc(formText(r.bank))}</gen:kinyukikan_NM><gen:shiten_NM shiten_KB="${r.branchKind}">${esc(formText(r.branch))}</gen:shiten_NM>${gen('yokin', r.deposit)}${gen('koza', r.number)}`;
  const list: [string, string][] = [
    ['ZEIMUSHO', gen('zeimusho_CD', f.taxOffice) + gen('zeimusho_NM', officeName)], ['NOZEISHA_ID', f.etaxId],
    ['NOZEISHA_BANGO', f.corporateNumber ? gen('hojinbango', f.corporateNumber) : ''], ['NOZEISHA_NM_KN', esc(formText(f.nameKana))], ['NOZEISHA_NM', esc(formText(f.name))],
    ['NOZEISHA_ZIP', zip.length === 7 ? gen('zip1', zip.slice(0, 3)) + gen('zip2', zip.slice(3)) : ''], ['NOZEISHA_ADR', esc(formText(f.address))],
    ['NOZEISHA_TEL', phoneOf(f.phone)], ['KANPU_KINYUKIKAN', refund ? account : ''],
    ['DAIHYO_NM_KN', esc(formText(f.representativeKana))], ['DAIHYO_NM', esc(formText(f.representative))],
    ['TETSUZUKI', own('procedure_CD', procedure.procedure) + own('procedure_NM', procedure.name)], ...more,
  ];
  // 利用者識別番号は、空でも項目が要る
  return new Map(list.filter(([k, v]) => v !== '' || k === 'NOZEISHA_ID').sort((a, b) => ABOUT.indexOf(a[0]) - ABOUT.indexOf(b[0])));
}

/** 個人の申告で使う情報。登録番号から入った番号は法人番号ではなく、代表者も居ないので、書かない。 */
export const soleFiler = (f: BkFiler): BkFiler => ({ ...f, corporateNumber: '', representative: '', representativeKana: '' });

/** 様式の字数に切り、書けない字は〓にして、XML に書ける文字にする。無ければ `undefined`。 */
export function cut(s: string, max: number): string | undefined {
  const bad = new Set(badLetters(s));
  const t = [...formText(s)].map((c) => (bad.has(c) ? '〓' : c)).slice(0, max).join('');
  return t ? esc(t) : undefined;
}

/** くり返しの 1 件。中にも、くり返しを持てる。 */
export interface FormItem { [name: string]: string | undefined | FormItem[] }

/** 帳票の中身を引く口。 */
export interface FormSource {
  it: Map<string, string>;
  /** 作った日と、作った会社の名前 */
  today: string;
  name: string;
  /** 欄の値（もう XML に書ける文字にしたもの）。無ければ書かない */
  value: (ref: string) => string | undefined;
  /** くり返しの一覧 */
  list?: (name: string) => FormItem[];
}

/** 短い書き方を読みながら、値のある欄だけを書く。 */
export function writeForms(text: string, src: FormSource): string {
  const tokens = text.match(/[^\s()]+|[()]/g)!;
  const seen = new Map<string, number>();
  let at = 0;
  const list = (item: FormItem | null): string => {
    let out = '';
    while (at < tokens.length && tokens[at] !== ')') {
      const t = tokens[at++]!;
      const eq = t.indexOf('=');
      if (eq > 0) {
        const [tag, ref] = [t.slice(0, eq), t.slice(eq + 1)];
        if (ref.startsWith('@')) { if (src.it.has(ref.slice(1))) out += `<${tag} IDREF="${ref.slice(1)}"/>`; continue; }
        const v = ref.startsWith('.') ? item?.[ref.slice(1)] : src.value(ref);
        if (typeof v === 'string') out += el(tag, v);
        continue;
      }
      at += 1;
      const start = at;
      const [head, version] = t.split('/') as [string, string?];
      const [tag, many] = head.split('*') as [string, string?];
      const inner = many?.startsWith('.') ? item?.[many.slice(1)] : undefined;
      const bodies = many ? (Array.isArray(inner) ? inner : src.list?.(many) ?? []).map((x) => { at = start; return list(x); }) : [list(item)];
      if (bodies.length === 0) { for (let depth = 1; depth > 0; at += 1) depth += tokens[at] === '(' ? 1 : tokens[at] === ')' ? -1 : 0; continue; }
      at += 1;
      for (const body of bodies) {
        if (!version) { if (body) out += el(tag, body); continue; }
        const n = (seen.get(tag) ?? 0) + 1;
        seen.set(tag, n);
        out += el(tag, body, ` VR="${version}" id="${tag}-${n}" page="${n}" sakuseiDay="${src.today}" sakuseiNM="${esc(formText(src.name))}" softNM="M2Office"`);
      }
    }
    return out;
  };
  return list(null);
}

/** 帳票と会社の情報を、1 つのデータに包む。**署名は付けない。** */
export function wrapReturn(space: 'shohi' | 'hojin' | 'shotoku', form: { procedure: string; version: string }, it: Map<string, string>, forms: string): string {
  const ids = [...forms.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]!);
  const ref = (id: string) => `<rdf:description about="#${id}"/>`;
  const catalog = `<CATALOG id="CATALOG"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:description id="REPORT"><SEND_DATA/><IT_SEC>${ref('IT')}</IT_SEC><FORM_SEC><rdf:Seq>${ids.map((id) => `<rdf:li>${ref(id)}</rdf:li>`).join('')}</rdf:Seq></FORM_SEC><TENPU_SEC/><XBRL_SEC/><XBRL2_1_SEC/><SOFUSHO_SEC/><ATTACH_SEC/><CSV_SEC/></rdf:description></rdf:RDF></CATALOG>`;
  const head = `<IT VR="1.5" id="IT">${[...it].map(([k, v]) => el(k, v, ` ID="${k}"`)).join('')}</IT>`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<DATA xmlns="http://xml.e-tax.nta.go.jp/XSD/${space}" xmlns:gen="http://xml.e-tax.nta.go.jp/XSD/general" id="DATA"><${form.procedure} VR="${form.version}" id="${form.procedure}">${catalog}<CONTENTS id="CONTENTS">${head}${forms}</CONTENTS></${form.procedure}></DATA>\n`;
}

