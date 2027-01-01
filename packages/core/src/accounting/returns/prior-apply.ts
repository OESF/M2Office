/**
 * @file 読んだ前の年の申告書を、今年の確定申告の答えに入れる（仕様書 第61.22.4節、ADR-0240）。副作用を持たない。
 *
 * **もう入っている答えは上書きしない。** 空いているところだけを埋め、変えた項目の前の値を返す（まとめて元に戻すため）。額は引き継がず、今年の証明書で入れる。
 */

import { BK_INCOME_LIMITS, type BkFiler, type BkIncomeAnswers, type BkIncomeBooks, type BkIncomeRead } from '@m2office/shared';
import { housingRow } from '../law/housing-loan.js';
import { sameParty } from '../statement.js';
import { housingYear } from './income-housing.js';
import { LOSS_YEARS } from './income-loss.js';
import { person } from './income-proofs.js';
import type { PriorReturn } from './prior-return.js';

/** 入れる先を決めるのに要ること。 */
export interface PriorContext {
  /** 申告する年 */
  year: number;
  books: Pick<BkIncomeBooks, 'workers' | 'withheld'>;
  /** 前の年の申告を M2Office に残しているか（赤字と税額は、そちらを使う） */
  filed: boolean;
}

const names = (l: readonly string[]): string => `${l.slice(0, 4).join('・')}${l.length > 4 ? 'ほか' : ''}`;
const yen = (n: number): string => `${n.toLocaleString('ja-JP')} 円`;

/**
 * 空いている答えを埋める。
 *
 * @returns 変えた答えだけ（`patch`）と、その前の値（`before`）、伝えること
 */
export function applyPrior(cur: BkIncomeAnswers, prior: PriorReturn, x: PriorContext): { patch: Partial<BkIncomeAnswers>; before: Partial<BkIncomeAnswers>; read: BkIncomeRead } {
  const p = prior.answers;
  const patch: Partial<BkIncomeAnswers> = {};
  const read: BkIncomeRead = { done: [], check: [], skipped: [] };
  /** もう入っていて、前の年と違うもの */
  const kept: string[] = [];
  const set = <K extends keyof BkIncomeAnswers>(k: K, v: BkIncomeAnswers[K]) => { patch[k] = v; };

  // ---- 本人のこと ----
  const self: string[] = [];
  const fill = <K extends keyof BkIncomeAnswers>(k: K, label: string, blank: BkIncomeAnswers[K]) => {
    const v = p[k] as BkIncomeAnswers[K] | undefined;
    if (v === undefined || v === blank) return;
    if (cur[k] === blank) { set(k, v); self.push(label); } else if (cur[k] !== v) kept.push(label);
  };
  fill('birthDate', '生年月日', null);
  fill('job', '職業', '');
  fill('shop', '屋号', '');
  fill('disability', '障害', 'none');
  fill('widow', 'ひとり親・寡婦', 'none');
  if (patch.widow === 'widow') set('widowBy', p.widowBy ?? null);
  fill('resident', '住民税の納め方', 'self');
  fill('otherOffice', '別の都道府県の事務所', false);
  if (self.length > 0) read.done.push(`あなたのこと（${self.join('・')}）`);

  // ---- 家族 ----
  const works = (name: string) => x.books.workers.some((w) => person(w.name) === person(name));
  const family: string[] = [];
  if (p.spouse && !works(p.spouse.name)) { if (!cur.spouse) { set('spouse', p.spouse); family.push(`${p.spouse.name}さん`); } else if (person(cur.spouse.name) !== person(p.spouse.name)) kept.push('配偶者'); }
  const more = (p.relatives ?? []).filter((r) => !works(r.name) && !cur.relatives.some((c) => person(c.name) === person(r.name)));
  const room = more.slice(0, Math.max(0, BK_INCOME_LIMITS.family - cur.relatives.length));
  if (room.length > 0) { set('relatives', [...cur.relatives, ...room]); family.push(...room.map((r) => `${r.name}さん`)); }
  if (family.length > 0) { read.done.push(`家族 ${family.length} 人（${names(family)}）`); read.check.push(`家族の、${x.year} 年の収入と障害・同居、いまも養っているかを確かめてください`); }

  // ---- 保険料と、支払った相手 ----
  const paid: string[] = [];
  const lines = <K extends 'social' | 'small' | 'life' | 'earthquake'>(k: K, same: (a: BkIncomeAnswers[K][number], b: BkIncomeAnswers[K][number]) => boolean, label: (r: BkIncomeAnswers[K][number]) => string, max: number) => {
    const now = cur[k] as BkIncomeAnswers[K][number][];
    const fresh = ((p[k] ?? []) as BkIncomeAnswers[K][number][]).filter((r) => !now.some((c) => same(c, r))).slice(0, Math.max(0, max - now.length));
    if (fresh.length > 0) { set(k, [...now, ...fresh] as BkIncomeAnswers[K]); paid.push(...fresh.map(label)); }
  };
  const L = BK_INCOME_LIMITS;
  lines('social', (c, r) => c.label.replace(/\s/g, '') === r.label.replace(/\s/g, ''), (r) => r.label, L.lines);
  lines('small', (c, r) => c.kind === r.kind, (r) => ({ mutual: '小規模企業共済', ideco: 'iDeCo', disabled: '心身障害者扶養共済' })[r.kind], L.lines);
  lines('life', (c, r) => c.kind === r.kind && sameParty(c.company, r.company), (r) => r.company, L.policies);
  lines('earthquake', (c, r) => c.kind === r.kind && sameParty(c.company, r.company), (r) => r.company, L.policies);
  if (paid.length > 0) { read.done.push(`保険料と掛金の名前（${names([...new Set(paid)])}）`); read.check.push(`保険料と掛金は、${x.year} 年に払った額を入れてください。証明書を読み込んでも入ります。やめたものは消してください`); }
  const payers = x.books.withheld.flatMap((w) => {
    const now = cur.payers.find((c) => c.party === w.party);
    const hits = (p.payers ?? []).filter((r) => sameParty(r.party, w.party));
    return now?.address || hits.length !== 1 ? [] : [{ party: w.party, address: hits[0]!.address, withheld: now?.withheld ?? null }];
  });
  if (payers.length > 0) { set('payers', [...cur.payers.filter((c) => !payers.some((n) => n.party === c.party)), ...payers]); read.done.push(`支払った相手の所在地 ${payers.length} 件`); }
  const workers = (p.workers ?? []).filter((w) => w.birthDate && works(w.name) && !cur.workers.find((c) => person(c.name) === person(w.name))?.birthDate);
  if (workers.length > 0) {
    const rows = cur.workers.map((c) => { const w = workers.find((n) => person(n.name) === person(c.name)); return w ? { ...c, birthDate: w.birthDate } : c; });
    const added = workers.filter((w) => !rows.some((c) => person(c.name) === person(w.name))).map((w) => ({ ...w, name: x.books.workers.find((b) => person(b.name) === person(w.name))!.name }));
    set('workers', [...rows, ...added]);
    read.done.push(`家族の従業員の生年月日 ${workers.length} 人`);
  }

  // ---- 赤字・住宅ローン控除・前の年の税額 ----
  const losses = (p.losses ?? []).filter((l) => l.year < x.year && l.year >= x.year - LOSS_YEARS);
  if (losses.length > 0 && !x.filed) {
    if (cur.losses.length === 0) { set('losses', losses); read.done.push(`繰り越した赤字 ${losses.map((l) => `${l.year} 年 ${yen(l.amount)}`).join('・')}`); } else if (JSON.stringify(cur.losses) !== JSON.stringify(losses)) kept.push('繰り越した赤字');
  }
  const h = p.housing;
  const row = h ? housingRow(h) : null;
  if (h && row && housingYear(h, x.year) > row.years) read.skipped.push(`住宅ローン控除: 受けられる ${row.years} 年が終わりました`);
  else if (h && !cur.housing) { set('housing', h); read.done.push('住宅ローン控除（家・土地とローン）'); read.check.push(`住宅ローンは、${x.year} 年 12 月 31 日の残高を入れてください。銀行の証明書を読み込んでも入ります`); } else if (h) kept.push('住宅ローン');
  if (p.specials?.includes('housing') && !cur.specials.includes('housing')) { set('specials', [...cur.specials, 'housing']); set('checked', false); }
  if (p.prior && !x.filed && !cur.prior) { set('prior', p.prior); read.done.push(`${p.prior.year} 年の税額 ${yen(Math.max(0, p.prior.boxes['50'] ?? 0))}（予定納税の目安に使います）`); }

  if (kept.length > 0) read.skipped.push(`${[...new Set(kept)].join('・')}: もう入っているので、変えていません`);
  return { patch, before: Object.fromEntries((Object.keys(patch) as (keyof BkIncomeAnswers)[]).map((k) => [k, cur[k]])), read };
}

const FILER: Record<keyof PriorReturn['filer'], string> = { name: '名前', nameKana: 'フリガナ', postalCode: '郵便番号', address: '住所', phone: '電話番号', taxOffice: '税務署' };

/** 申告書に書く情報の、空いているところに入れるもの。還付を受ける口座は読まない（変わっていると、戻る税金が届かない）。 */
export function priorFiler(cur: BkFiler, prior: PriorReturn): { patch: Partial<BkFiler>; keys: (keyof BkFiler)[]; labels: string[] } {
  const keys = (Object.keys(FILER) as (keyof typeof FILER)[]).filter((k) => !cur[k] && prior.filer[k]);
  return { patch: Object.fromEntries(keys.map((k) => [k, prior.filer[k]])), keys, labels: keys.map((k) => FILER[k]) };
}
