/**
 * @file 会計の「科目の一覧の読み込み」の型と決まり（仕様書 第58.24節）。
 *
 * ファイルから読んだ行（{@link BkListRow}）を、いまの科目と合わせた案（{@link BkAccountPlan}）にし、人が表で直してから、まとめて入れる。
 */

import { BK_SECTIONS, bkStandard, type BkAccount, type BkSection, type BkTaxDefault } from './accounting.js';

/** ファイルから読んだ科目。 */
export interface BkListRow {
  name: string;
  /** 分からなければ `null` */
  section: BkSection | null;
  /** 一覧に書かれていなければ `null` */
  tax: BkTaxDefault | null;
  /** 一覧で「使わない」になっているか */
  active: boolean;
}

/** 1 つのファイルから読んだもの。 */
export interface BkAccountFile {
  /** `list` は科目の一覧、`trial` は試算表か決算書（行は動きか残高のあった科目だけ） */
  kind: 'list' | 'trial';
  rows: BkListRow[];
  /** 読めなかった行の数 */
  bad: number;
  /** 補助科目の数（入れない。Q-584） */
  subs: number;
  /** 製造原価の科目があったか（売上原価に入れる） */
  manufacturing: boolean;
}

/**
 * 科目 1 つの扱い。
 * `same` は同じ名前のもの、`rename` は標準の科目の名前を直すもの、`add` は足すもの、`ask` は区分が分からないもの、`bank` は預金の口座（口座として登録する）。
 */
export type BkAccountDo = 'same' | 'rename' | 'add' | 'ask' | 'bank';

/** 科目 1 つの案。人が直して、そのまま返す。 */
export interface BkAccountItem {
  name: string;
  do: BkAccountDo;
  /** `same` と `rename` で、いまの科目 */
  accountId: string | null;
  /** `rename` で、いまの名前 */
  from: string | null;
  section: BkSection | null;
  /** 仲間の標準の科目 */
  kin: string | null;
  tax: BkTaxDefault | null;
}

/** 読み込みの案。 */
export interface BkAccountPlan {
  items: BkAccountItem[];
  /** 使わなくする標準の科目（Q-583） */
  off: { id: string; name: string }[];
  /** 一覧で使わないことになっていて、足さない科目の数 */
  unused: number;
  /** 名前は同じだが、もう使っているので区分を変えない科目の名前 */
  keptSection: string[];
  /** AI で仲間を探せたか */
  ai: boolean;
}

/** 標準の科目のうち、仲間を持てないもの（会社に 1 つだけで、プログラムが決まった額を入れる）。 */
const SINGLE: readonly string[] = ['retained', 'tax-paid', 'tax-received', 'suspense-paid', 'suspense-received', 'corporate-tax-payable', 'consumption-tax-payable'];

/** 仲間にできる標準の科目か。貸借対照表の科目は区分が同じものだけ、費用は売上原価と販管費の間なら仲間にできる。 */
export function bkCanBeKin(section: BkSection, standardId: string): boolean {
  const s = bkStandard(standardId);
  if (!s || SINGLE.includes(s.id)) return false;
  const cost = (x: BkSection) => x === 'cogs' || x === 'sga';
  return s.section === section || (cost(s.section) && cost(section));
}

/** その区分の科目が、仲間として選べる標準の科目。 */
export const bkKinChoices = (section: BkSection, standards: BkAccount[]): BkAccount[] =>
  standards.filter((s) => bkCanBeKin(section, s.id)).sort((a, b) => Number(b.section === section) - Number(a.section === section) || BK_SECTIONS.indexOf(a.section) - BK_SECTIONS.indexOf(b.section) || a.sort - b.sort);
