/**
 * @file 公開された公式のファイルから、給与の表の案を作る（仕様書 第59.12.5節、ADR-0198・ADR-0200）。
 *
 * ファイルは、公式のページにあるリンクから探す（名前や住所を決め打ちにしない）。数は決まったプログラムだけが読み、AI には渡さない。
 * 読めないとき・確かめが通らないときは、わけを付けて返す。値を推測で埋めたり、読めたところだけで案にしたりしない。
 */

import { createHash } from 'node:crypto';
import { LAW_ENTRY_TABLES, plainText, type LawEntryTableId, type LawTableCheck, type LawTableDiff, type LawTableEye, type LawTableFile } from '@m2office/shared';
import { documentLinks, pageLines, type DocumentLink } from '../../competitors/html.js';
import { extractPdfText } from '../../files/pdf.js';
import { lawValueHash } from '../../hr/law/stamp.js';
import type { LawBook } from '../../hr/law/types.js';
import { bigCheck, bonusDiff, bonusExampleCheck, compareCheck, dateCheck, monthlyDiff, monthlyExampleCheck, problemCheck, rateDiff, type TableDiff } from './check.js';
import { employmentFromText, type EmploymentValue } from './employment.js';
import { compareValues, readGrids } from './grid.js';
import { kenpoFromGrids, kenpoFromPage, type HealthValue, type KenpoBook, type RateValue } from './kenpo.js';
import { bonusFromGrids, bonusFromText, bonusProblems, monthlyFromGrids, monthlyFromText, monthlyProblems, officialExamples, type BonusValue, type MonthlyValue, type OfficialExample } from './withholding.js';

/** 公式のファイルを 1 つしか読めないとき、運営者が全部を見比べてよい数の上限（Q-668）。 */
export const LAW_EYE_MAX = 60;

/** 表ごとの値の形。 */
export interface LawTableValues { withholding: MonthlyValue; bonus: BonusValue; health: HealthValue; care: RateValue; child: RateValue; employment: EmploymentValue }
/** 表の値のどれか。 */
export type LawTableValue = LawTableValues[LawEntryTableId];

/** 要る表 1 つ。 */
export interface LawTableWanted { id: LawEntryTableId; dueOn: string; url: string }

/** 作った案（置き場に入れる前の形）。 */
export interface BuiltLawTable {
  table: LawEntryTableId;
  effectiveOn: string;
  version: string;
  /** 読めなければ `null`。 */
  value: LawTableValue | null;
  valueHash: string;
  source: string;
  files: (LawTableFile & { bytes: Uint8Array })[];
  checks: LawTableCheck[];
  changed: { count: number; of: number };
  diff: LawTableDiff[];
  eyes: LawTableEye[];
  error: string;
}

/** 公式のページとファイルを読む口。 */
export interface OfficialReader {
  page(url: string): Promise<{ url: string; html: string }>;
  file(url: string, kind: DocumentLink['kind']): Promise<Uint8Array>;
}

/** 表の版の名前（本体の表の付け方とそろえる）。 */
export function lawVersionName(id: LawEntryTableId, effectiveOn: string): string {
  const y = `令和${Number(effectiveOn.slice(0, 4)) - 2018}年`;
  switch (id) {
    case 'withholding': return `源泉徴収税額表（月額表）${y}分`;
    case 'bonus': return `賞与に対する源泉徴収税額の算出率の表 ${y}分`;
    case 'health': return `協会けんぽ 健康保険料率 ${y}度`;
    case 'care': return `協会けんぽ 介護保険料率 ${y}度`;
    case 'child': return `子ども・子育て支援金率 ${y}度`;
    case 'employment': return `雇用保険料率 ${y}度`;
  }
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 200);
type Try<T> = { value: T } | { error: string };
const attempt = async <T>(fn: () => Promise<T> | T): Promise<Try<T>> => { try { return { value: await fn() }; } catch (err) { return { error: message(err) }; } };

/** PDF を文字にする口（自動テストでは、日本語の書体の要らない文字の並びに替える）。 */
export type ReadPdf = (bytes: Uint8Array) => Promise<string>;

/** PDF の文字を読む。文字の無いページが混ざるものは、全部を読めていないので使わない。 */
const pdfText: ReadPdf = async (bytes) => {
  const pdf = await extractPdfText(bytes);
  if (pdf.textlessPages.length || pdf.pageCount !== pdf.pages.length) throw new Error('PDF に、文字を読めないページがあります');
  return pdf.pages.map((p) => p.text).join('\n');
};

/** 1 つの公式のページから作る間の、読んだファイル。 */
class Files {
  private readonly got = new Map<string, Promise<LawTableFile & { bytes: Uint8Array }>>();
  constructor(private readonly reader: OfficialReader, private readonly readPdf: ReadPdf) {}

  get(link: DocumentLink) {
    const old = this.got.get(link.url);
    if (old) return old;
    const next = this.reader.file(link.url, link.kind).then((bytes) => ({ name: decodeURIComponent(new URL(link.url).pathname.split('/').at(-1) ?? ''), url: link.url, sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length, bytes }));
    this.got.set(link.url, next);
    return next;
  }

  /** PDF の文字。 */
  async text(link: DocumentLink): Promise<string> {
    return this.readPdf((await this.get(link)).bytes);
  }

  async grids(link: DocumentLink) { return readGrids((await this.get(link)).bytes); }
}

type Result<T> = { value: T; checks: LawTableCheck[]; diff: TableDiff; eyes?: LawTableEye[]; links: DocumentLink[] };

/** Excel と PDF の両方から読み、突き合わせる（税額表と賞与の表）。片方しか読めなければ、数が多いので案にしない。 */
async function pair<T>(files: Files, links: DocumentLink[], label: RegExp, fromGrids: (g: Awaited<ReturnType<Files['grids']>>) => T, fromText: (t: string) => T): Promise<{ value: T; check: LawTableCheck; links: DocumentLink[] }> {
  const row = links.filter((l) => label.test(plainText(l.text)));
  const [sheet, pdf] = [row.find((l) => l.kind === 'sheet'), row.find((l) => l.kind === 'pdf')];
  if (!sheet || !pdf) throw new Error(`${sheet ? 'PDF' : pdf ? 'Excel' : 'Excel と PDF'}のリンクが見つかりません。数が ${LAW_EYE_MAX} 個を超えるので、2 つのファイルがそろわなければ入れられません`);
  const a = await attempt(async () => fromGrids(await files.grids(sheet)));
  const b = await attempt(async () => fromText(await files.text(pdf)));
  if ('error' in a) throw new Error(`Excel を読めませんでした（${a.error}）`);
  if ('error' in b) throw new Error(`PDF を読めませんでした（${b.error}）`);
  return { value: a.value, check: compareCheck(compareValues(a.value, b.value), 'Excel と PDF '), links: [sheet, pdf] };
}

async function monthlyTable(files: Files, links: DocumentLink[], book: LawBook, ex: Try<{ link: DocumentLink; monthly: OfficialExample[] }>): Promise<Result<MonthlyValue>> {
  const r = await pair(files, links, /給与所得の源泉徴収税額表\(月額表\)/, monthlyFromGrids, monthlyFromText);
  const problems = monthlyProblems(r.value);
  return {
    value: r.value, diff: monthlyDiff(book, r.value), links: [...r.links, ...('value' in ex ? [ex.value.link] : [])],
    checks: [r.check, problemCheck('行と額の並び', problems, `${r.value.rows.length + r.value.above.length} 行に抜けと重なりが無く、額が決まった向きに並ぶ`), monthlyExampleCheck(book, r.value, 'value' in ex ? ex.value.monthly : [])],
  };
}

async function bonusTable(files: Files, links: DocumentLink[], book: LawBook, ex: Try<{ link: DocumentLink; bonus: OfficialExample[] }>): Promise<Result<BonusValue>> {
  const r = await pair(files, links, /賞与に対する源泉徴収税額の算出率の表/, bonusFromGrids, bonusFromText);
  return {
    value: r.value, diff: bonusDiff(book, r.value), links: [...r.links, ...('value' in ex ? [ex.value.link] : [])],
    checks: [r.check, problemCheck('範囲の並び', bonusProblems(r.value), `${r.value.rows.length} 段の範囲に切れ目と重なりが無い`), bonusExampleCheck(book, r.value, 'value' in ex ? ex.value.bonus : [])],
  };
}

/** 2 つの読み取りがそろわないときの、見比べる数。 */
const eyesOf = (values: Record<string, number>): LawTableEye[] => Object.entries(values).map(([k, v]) => ({ id: k, label: k, value: `${v}%` }));

/** 協会けんぽの 3 つの表。料率のページと、保険料額表の Excel を突き合わせる。 */
async function kenpo(files: Files, page: { url: string; html: string }, premium: Try<{ url: string; html: string }>, book: LawBook) {
  const p = kenpoFromPage(pageLines(page.html, page.url).map((l) => l.text).join('\n'));
  // 任意継続の人の Excel も並ぶ。題名の合うものを探す
  let sheet: { value: KenpoBook; link: DocumentLink } | null = null;
  let why = 'error' in premium ? premium.error : '';
  for (const link of 'value' in premium ? documentLinks(premium.value.html, premium.value.url).filter((l) => l.kind === 'sheet').slice(0, 4) : []) {
    const got = await attempt(async () => kenpoFromGrids(await files.grids(link)));
    if ('value' in got) { sheet = { value: got.value, link }; break; }
    why ||= got.error;
  }
  const s = sheet?.value;
  const reason = s ? '保険料額表に、この率の適用の月がありません' : `保険料額表の Excel を読めませんでした（${why || 'リンクが見つかりません'}）`;
  const one: LawTableCheck = { state: 'warn', label: '公式のファイルが 1 つだけ', detail: `${reason}。下の数を 1 つずつ見比べてください` };
  const both = <T>(a: T, b: T | null | undefined): LawTableCheck => (b ? compareCheck(compareValues(a, b), '料率のページと保険料額表') : one);
  const amounts: LawTableCheck[] = s ? [{ state: 'ok', label: '保険料額表の額', detail: `47 都道府県の全額と折半額 ${s.cells.toLocaleString('ja-JP')} 個が、標準報酬月額 × 率と合う` }] : [];
  const links = sheet ? [sheet.link] : [];
  const latest = <T extends { effectiveFrom: string }>(list: T[], before: string) => [...list].filter((t) => t.effectiveFrom < before).sort((x, y) => y.effectiveFrom.localeCompare(x.effectiveFrom))[0] ?? null;

  const health = (): Result<HealthValue> => {
    const old = latest(book.health, p.health.effectiveFrom);
    const checks = [both(p.health, s?.health), ...amounts];
    // 同じページにある前の年度の列が、いま使っている表と同じか
    if (old && old.effectiveFrom.startsWith(String(p.previous.year))) checks.push(problemCheck('前の年度の列', compareValues(old.prefectures, p.previous.prefectures).differences, 'いま使っている表と同じ'));
    if (s) {
      const moved = s.unchanged.filter((n) => p.previous.prefectures[n] !== s.health.prefectures[n]);
      if (moved.length) checks.push(problemCheck('据え置きの都道府県', moved.map((n) => `${n}は適用の月が前の年度のままなのに、率が違います`), ''));
      const grades = book.grades.length ? latest(book.grades, '9999-99')!.health.map((g) => g.amount) : [];
      if (grades.join() !== s.grades.join()) checks.push({ state: 'warn', label: '標準報酬月額の等級', detail: '保険料額表の標準報酬月額が、本体の等級表と違います。等級表は M2Office の更新で直します（開発に回してください）' });
      const pension = latest(book.pension, '9999-99')?.rate;
      if (pension !== s.pension) checks.push({ state: 'warn', label: '厚生年金の保険料率', detail: `保険料額表は ${s.pension}%、本体の表は ${pension ?? '—'}% です。厚生年金の率は M2Office の更新で直します（開発に回してください）` });
    }
    return { value: p.health, checks, diff: rateDiff(old?.prefectures ?? null, p.health.prefectures, 0.3), links, ...(s ? {} : { eyes: eyesOf(p.health.prefectures) }) };
  };
  const flat = (id: 'care' | 'child', limit: number): Result<RateValue> => {
    const label = LAW_ENTRY_TABLES[id];
    const v = p[id];
    if (!v) throw new Error(`料率のページから${label}を読めませんでした`);
    const old = latest(id === 'care' ? book.care : book.childSupport, v.effectiveFrom);
    return { value: v, checks: [both(v, s && s[id]), ...(s ? amounts : [])], diff: rateDiff(old ? { [label]: old.rate } : null, { [label]: v.rate }, limit), links, ...(s?.[id] ? {} : { eyes: eyesOf({ [label]: v.rate }) }) };
  };
  return { health, care: () => flat('care', 0.2), child: () => flat('child', 0.15) };
}

async function employmentTable(files: Files, links: DocumentLink[], book: LawBook, year: number): Promise<Result<EmploymentValue>> {
  const link = links.find((l) => l.kind === 'pdf' && plainText(l.text).includes(`令和${year - 2018}年度の雇用保険料率`));
  if (!link) throw new Error('雇用保険料率の PDF が見つかりません');
  const r = employmentFromText(await files.text(link));
  const v = r.value;
  const perMille = (x: EmploymentValue) => ({
    '一般の事業（労働者）': x.general, '農林水産・清酒製造の事業（労働者）': x.agriculture, '建設の事業（労働者）': x.construction,
    '一般の事業（合計）': x.totalPerMille.general / 1000, '農林水産・清酒製造の事業（合計）': x.totalPerMille.agriculture / 1000, '建設の事業（合計）': x.totalPerMille.construction / 1000,
  });
  const show = (n: number) => `${Math.round(n * 1e6) / 1000}/1,000`;
  const old = [...book.employment].filter((t) => t.effectiveFrom < v.effectiveFrom).sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0] ?? null;
  const checks: LawTableCheck[] = [
    { state: 'warn', label: '公式のファイルが 1 つだけ', detail: '公開されるのは PDF 1 つだけです。下の数を 1 つずつ見比べてください' },
    { state: 'ok', label: '足し算', detail: '3 つの事業で、労働者 + 事業主 = 合計' },
  ];
  // 前の年度の行が、いま使っている表と同じか（率が 2 年続くと、行の年度と表の版の年度が違うことがある）
  if (old) checks.push(problemCheck('前の年度の行', compareValues(perMille(old), perMille(r.previous.value)).differences, 'いま使っている表と同じ'));
  const heads = ['労働者', '事業主', '給付の分', '二事業の分', '合計'];
  return {
    value: v, checks, diff: rateDiff(old ? perMille(old) : null, perMille(v), 0.0015, show), links: [link],
    eyes: r.rows.flatMap((row) => row.perMille.map((n, i) => ({ id: `${row.label}:${heads[i]}`, label: `${row.label}・${heads[i]}`, value: `${n}/1,000` }))),
  };
}

/**
 * 公開された次の版の、案を作る。同じページにある表は、ページとファイルを 1 度だけ読む。
 *
 * @param wanted 公開されたと分かった表
 * @param book いま使っている法令の表（前の版との比べと、計算の確かめに使う）
 * @returns 表ごとの案。読めなかった表は `error` にわけが入る
 */
export async function buildLawTables(wanted: LawTableWanted[], book: LawBook, reader: OfficialReader, readPdf: ReadPdf = pdfText): Promise<BuiltLawTable[]> {
  const out: BuiltLawTable[] = [];
  for (const url of new Set(wanted.map((w) => w.url))) {
    const group = wanted.filter((w) => w.url === url);
    const files = new Files(reader, readPdf);
    const page = await attempt(() => reader.page(url));
    const links = 'value' in page ? documentLinks(page.value.html, page.value.url) : [];
    const open = () => { if ('error' in page) throw new Error(page.error); return page.value; };
    const guide = links.find((l) => l.kind === 'pdf' && plainText(l.text).includes('給与所得の源泉徴収税額の求め方'));
    const examples = group.some((w) => w.id === 'withholding' || w.id === 'bonus')
      ? await attempt(async () => { if (!guide) throw new Error('「源泉徴収税額の求め方」の PDF が見つかりません'); return { link: guide, ...officialExamples(await files.text(guide)) }; }) : { error: '' };
    const health = group.some((w) => w.id === 'health' || w.id === 'care' || w.id === 'child')
      ? await attempt(async () => kenpo(files, open(), await attempt(() => reader.page(url.replace('/rate_prefectures/', '/premium_prefectures/'))), book)) : { error: '' };
    const rates = () => { if ('error' in health) throw new Error(health.error); return health.value; };
    for (const w of group) {
      const base = { table: w.id, effectiveOn: w.dueOn, version: lawVersionName(w.id, w.dueOn), source: url };
      const made = await attempt(async (): Promise<Result<LawTableValue>> => {
        open();
        switch (w.id) {
          case 'withholding': return monthlyTable(files, links, book, examples);
          case 'bonus': return bonusTable(files, links, book, examples);
          case 'health': return rates().health();
          case 'care': return rates().care();
          case 'child': return rates().child();
          case 'employment': return employmentTable(files, links, book, Number(w.dueOn.slice(0, 4)));
        }
      });
      if ('error' in made) { out.push({ ...base, value: null, valueHash: '', files: [], checks: [], changed: { count: 0, of: 0 }, diff: [], eyes: [], error: made.error }); continue; }
      const r = made.value;
      const from = 'year' in r.value ? `${r.value.year}-01-01` : r.value.effectiveFrom.length === 7 ? `${r.value.effectiveFrom}-01` : r.value.effectiveFrom;
      const eyes = r.eyes ?? [];
      const checks = [dateCheck(from, w.dueOn), ...r.checks, ...bigCheck(r.diff)];
      if (eyes.length > LAW_EYE_MAX) checks.push({ state: 'ng', label: '公式のファイルが 1 つだけ', detail: `数が ${LAW_EYE_MAX} 個を超えるので、1 つのファイルだけでは入れられません` });
      out.push({ ...base, value: r.value, valueHash: lawValueHash(r.value), files: await Promise.all(r.links.map((l) => files.get(l))), checks, changed: r.diff.changed, diff: r.diff.diff, eyes, error: '' });
    }
  }
  return out;
}
