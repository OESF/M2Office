/**
 * @file 会社の決まりづくりの型（仕様書 第63章、ADR-0196）。画面・API・道具が共通で使う。
 *
 * 決めた決まりの置き場は社内規程（第11.11.2節）だけで、ここにあるのは、決める前の下書きと、知らせた記録の形である。
 */

import type { AiPolicyMode } from './settings.js';

/** 決まりの種類。ハラスメントの方針・旅費と経費・決裁の基準（段 1）、就業規則（段 2。第63.18節）、情報の扱いと AI の使い方（段 3。第63.19.5節）。 */
export const COMPANY_RULE_KINDS = ['harassment', 'expense', 'approval', 'work-rules', 'information'] as const;
export type CompanyRuleKind = (typeof COMPANY_RULE_KINDS)[number];

/** 拡張機能（クルー）が足した決まりの種類（`ext:{拡張機能の ID}:{鍵}`。第63.19.6節）。 */
export type ExtensionRuleKind = `ext:${string}`;
/** 決まりの種類（本体の 5 つと、拡張機能が足したもの）。 */
export type AnyCompanyRuleKind = CompanyRuleKind | ExtensionRuleKind;
/** 本体の決まりか。 */
export const isBuiltinRuleKind = (v: unknown): v is CompanyRuleKind => (COMPANY_RULE_KINDS as readonly unknown[]).includes(v);
/** 拡張機能が足した決まりの種類の形か。入っているかは、処理が確かめる。 */
export const isExtensionRuleKind = (v: unknown): v is ExtensionRuleKind => typeof v === 'string' && /^ext:[a-z0-9.-]+:[a-z][a-z0-9-]*$/.test(v) && v.length <= 200;

/** 画面での呼び方（文書の題名ではない）。 */
export const COMPANY_RULE_LABELS: Record<CompanyRuleKind, string> = {
  harassment: 'ハラスメントの方針と相談の窓口', expense: '旅費と経費の決まり', approval: '決裁の基準', 'work-rules': '就業規則',
  information: '情報の扱いと AI の使い方',
};

/** 就業規則の形（第63.18.1節）。短い形は、社長のほかに働く人が 10 人未満の会社だけが選べる。 */
export type WorkRulesForm = 'short' | 'normal';

/** 下書きの状態（第63.13節）。聞いている途中・下書き・決めた・やめた。 */
export type CompanyRuleStatus = 'asking' | 'draft' | 'decided' | 'dropped';

/** 答え方。答えた・まだ決めていない・おまかせ。 */
export type CompanyRuleAnswerState = 'answered' | 'undecided' | 'omakase';

/** 1 つの問いへの答え。 */
export interface CompanyRuleAnswer {
  state: CompanyRuleAnswerState;
  /** 選んだ答えの ID。 */
  picks: string[];
  /** 欄に入れたもの（名前など）。数の欄は {@link numbers} に入れる。 */
  texts: Record<string, string>;
  /** 数の欄（円・日など）。 */
  numbers: Record<string, number>;
}

/** 問いの選べる答え。 */
export interface CompanyRuleChoice {
  id: string;
  label: string;
  /** 選んだときに出す欄の ID。 */
  fields?: string[];
}

/** 問いの欄。 */
export interface CompanyRuleField {
  id: string;
  label: string;
  /** `time` は「09:00」、`shifts` は組ごとの時刻（1 行に 1 組）を文字で、`number` は `unit` の付く数で持つ。 */
  type: 'text' | 'yen' | 'day' | 'time' | 'number' | 'shifts';
  /** `number` の単位（分・日・か月・歳など）と範囲。 */
  unit?: string;
  min?: number;
  max?: number;
  placeholder?: string;
  /** 空でもよいか。 */
  optional?: boolean;
}

/** 秘書が聞くこと 1 つ。 */
export interface CompanyRuleQuestion {
  id: string;
  /** 聞く文。 */
  text: string;
  /** 「後で決めること」に並べるときの短い名前。 */
  topic: string;
  /** いくつも選べるか。 */
  multiple: boolean;
  choices: CompanyRuleChoice[];
  /** 選んだ答えに関わらず、いつも出す欄。 */
  fields: CompanyRuleField[];
  /** 選んだときだけ出す欄を含む、すべての欄の定義。 */
  allFields: CompanyRuleField[];
  /** 答えるときの 1 行の手がかり（無ければ空）。 */
  hint: string;
  /** 法律で必ず書くこと。「まだ決めていない」を選べない（第63.18.2節）。 */
  required: boolean;
  /** 会社でしか分からないこと。「おまかせ」を選べない。 */
  own: boolean;
  /** まとまりの名前（分けない決まりでは空）。 */
  block: string;
}

/** 人事・給与の設定で分かっている答え。まとまりの頭で 1 度に確かめる（第63.18.2節）。 */
export interface CompanyRulePreset {
  block: string;
  items: { question: CompanyRuleQuestion; answer: CompanyRuleAnswer; text: string }[];
}

/** できる文書の種類。本体・貼り出す知らせ・相談を受けた人の手順・育児と介護の決まり・意見書の用紙・届け出るものの一覧・漏れたときの手順・お客様に示す文。 */
export type CompanyRuleDocKind = 'main' | 'poster' | 'guide' | 'childcare' | 'opinion' | 'filing' | 'leak' | 'privacy';

/** 文書の種類の呼び方。 */
export const COMPANY_RULE_DOC_LABELS: Record<CompanyRuleDocKind, string> = { main: '本文', poster: '貼り出す知らせ', guide: '相談を受けた人の手順', childcare: '育児と介護の決まり', opinion: '意見書の用紙', filing: '届け出るものの一覧', leak: '漏れたときの手順', privacy: 'お客様に示す文' };

/** できた文書 1 つ。 */
export interface CompanyRuleDoc {
  kind: CompanyRuleDocKind;
  title: string;
  /** 本文（条は行頭の「第○条（見出し）」）。 */
  body: string;
}

/** 会社の約束になること 1 つ（第63.5節の 5）。 */
export interface CompanyRulePromise {
  text: string;
  /** 会社が足した文から来たものか。 */
  added: boolean;
  /** 法律で決まっていること（どの会社も同じ）か。画面ではたたんでおく（第63.18.8節）。 */
  law?: boolean;
}

/** 就業規則の意見と届出、直した記録（第63.18.6節・第63.18.7節）。 */
export interface CompanyRuleExtra {
  /** 会社が選んだ形。10 人以上なら、これに関わらずふつうの形にする。 */
  form?: WorkRulesForm;
  /** 人事の設定の答えを確かめ終えたまとまり。 */
  confirmed?: string[];
  /** 従業員の代表の意見を聴いた日と、代表の名前。 */
  hearing?: { on: string; name: string };
  /** 従業員に不利になる直しの、だれに・なぜ。 */
  change?: { who: string; why: string };
  /** 決めたときに見つけた、不利になる直し（記録）。 */
  worse?: string[];
  /** 一緒に登録した「育児と介護の決まり」の社内規程の ID と版。 */
  childcareId?: string;
  childcareVersion?: number;
  /** 届け出が要るか（決めたときの人数で決める）と、届け出た日。 */
  filingNeeded?: boolean;
  filedOn?: string;
  /** 決めたときの会社の名前と、AI の方針（変わったら知らせる。第63.19.2節）。 */
  company?: string;
  aiMode?: AiPolicyMode;
  /** 決めたときに、もう分かっていた人事・給与の設定との違い（後から変わった分だけを知らせるため）。 */
  hrKnown?: string[];
}

/** 見直すとよいことの種類（第63.19.1節〜第63.19.3節）。`terms` は人事・給与の区画の人にだけ見せる。 */
export type CompanyRuleReviewKind = 'law' | 'fix' | 'ten' | 'person' | 'overtime' | 'agreement36' | 'hr' | 'company' | 'ai' | 'yearly' | 'expense' | 'terms';

/** 見直すとよいこと 1 つ（管理者の画面）。 */
export interface CompanyRuleReview {
  key: string;
  kind: CompanyRuleReviewKind;
  /** 直す決まり（1 年の見直しでは `null`）。 */
  ruleKind: AnyCompanyRuleKind | null;
  title: string;
  /** なぜ・いつまでに（2 行まで）。 */
  why: string;
  /** いつまでに（法律の施行日。無ければ `null`）。 */
  due: string | null;
  /** 「このままにする」を選べるか。法律が変わったものは選べない。 */
  keepable: boolean;
  /** 1 年の見直しで並べる、決まりごとの約束。 */
  checks: { kind: AnyCompanyRuleKind; title: string; promises: string[] }[];
}

/** 就業規則を下回る労働条件 1 つ（人事・給与の区画の人だけに見せる。第63.19.3節）。 */
export interface RuleTermsBelow {
  key: string;
  employeeId: string;
  name: string;
  /** 何の条件か（「1 週間に働く時間」など）。 */
  label: string;
  /** 人事の台帳の値と、就業規則の値。 */
  have: string;
  rule: string;
}

/** 就業規則と労働条件を比べた結果。 */
export interface RuleTermsCheck {
  /** 就業規則の題名と場所。 */
  title: string;
  knowledgeId: string;
  items: RuleTermsBelow[];
  /** 働く時間が台帳に無く、比べられなかった人。 */
  unknown: { employeeId: string; name: string }[];
  /** 数で比べられないので、比べていないこと。 */
  notCompared: string[];
}

/** 見直すとよいことの記録（中身は持たない。第63.19.7節）。 */
export interface CompanyRuleReviewRecord {
  tenantId: string;
  key: string;
  kind: CompanyRuleReviewKind;
  /** `open` 見つけている・`kept` このままにした・`gone` 当てはまらなくなった。 */
  status: 'open' | 'kept' | 'gone';
  foundAt: string;
  notifiedAt: string | null;
  /** 施行日の 30 日前に、もう一度知らせた日。 */
  remindedAt: string | null;
  closedBy: string | null;
  closedAt: string | null;
}

/** 会社が足した文（用意した部品に無い決まり。第63.7節）。 */
export interface CompanyRuleAddition {
  id: string;
  heading: string;
  text: string;
  /** もめやすいことに触れているときの、公的な相談先の案内（無ければ空）。 */
  caution: string;
}

/** 言い方の置き換え（「従業員」を「スタッフ」にするなど）。 */
export type CompanyRuleTerms = Partial<Record<'会社' | '従業員' | '社長', string>>;

/** 使った部品と版。 */
export interface CompanyRulePartRef {
  id: string;
  version: number;
}

/** 下書き 1 件（保存する形）。 */
export interface CompanyRuleDraft {
  id: string;
  tenantId: string;
  kind: AnyCompanyRuleKind;
  status: CompanyRuleStatus;
  answers: Record<string, CompanyRuleAnswer>;
  additions: CompanyRuleAddition[];
  terms: CompanyRuleTerms;
  /** できた文書（下書きになってから）。 */
  docs: CompanyRuleDoc[];
  parts: CompanyRulePartRef[];
  /** 登録した社内規程の ID と版（決めた後）。直しのときは、直す元の社内規程の ID を初めから持つ。 */
  knowledgeId: string | null;
  knowledgeVersion: number | null;
  /** 施行日（決めた後）。 */
  effectiveFrom: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  /** 就業規則の意見・届出など（無ければ空）。 */
  extra: CompanyRuleExtra;
}

/** 画面に渡す下書き 1 件。 */
export interface CompanyRuleDraftView {
  id: string;
  kind: AnyCompanyRuleKind;
  /** 拡張機能（クルー）が足した決まりなら、そのクルーと作った人。 */
  from: CompanyRuleOrigin | null;
  label: string;
  /** 文書の題名（「旅費・経費規程」など）。 */
  title: string;
  status: CompanyRuleStatus;
  /** 次に聞くこと（聞き終えたら `null`）。 */
  question: CompanyRuleQuestion | null;
  /** いま何問目か（1 から）と、全部で何問か。 */
  step: number;
  total: number;
  /** これまでに答えたこと（答えを直すための一覧）。 */
  answered: { question: CompanyRuleQuestion; answer: CompanyRuleAnswer; text: string }[];
  promises: CompanyRulePromise[];
  /** 「まだ決めていない」と答えたこと。 */
  later: string[];
  additions: CompanyRuleAddition[];
  docs: CompanyRuleDoc[];
  /** 決めるのを止めているもの（空欄・法律に反する文など）。空なら決められる。 */
  problems: string[];
  /** 決めた決まりを直しているときの、いまの本文（違いを見せるため。新しく作るときは `null`）。 */
  currentBody: string | null;
  /** 人事・給与の設定で分かっている答え（確かめるまで。無ければ `null`）。 */
  preset: CompanyRulePreset | null;
  /** 知っておいてほしいこと（たたんで見せる）。 */
  notes: string[];
  /** 従業員に不利になる直し（無ければ空。第63.18.7節）と、書いてもらった「だれに」「なぜ」。 */
  worse: string[];
  change: { who: string; why: string };
  /** 就業規則の形（就業規則だけ）。`fixed` なら 10 人以上で、選べない。 */
  form: { value: WorkRulesForm; fixed: boolean } | null;
  /** 代表の意見の欄（就業規則だけ）。`name` は代表の名前も要るか（10 人以上）。 */
  hearing: { on: string; name: string; nameNeeded: boolean } | null;
  knowledgeId: string | null;
  knowledgeVersion: number | null;
  effectiveFrom: string | null;
  updatedAt: string;
}

/** 決まりを足したクルーと、作った人（第63.19.6節）。 */
export interface CompanyRuleOrigin {
  crew: string;
  author: string;
  version: string;
}

/** 勧める決まり 1 つ（第63.4節）。 */
export interface CompanyRuleRecommendation {
  /** M2Office で作れる決まり。作れないもの（36 協定）は `null`。 */
  kind: CompanyRuleKind | null;
  /** 勧めるわけの ID。`-link` は決めた方針を就業規則とつなぐ直し、`-upgrade` は短い形をふつうの形にする直し。 */
  id: CompanyRuleKind | 'harassment-link' | 'work-rules-upgrade' | 'agreement36';
  label: string;
  /** 要るわけ（1 行）。 */
  reason: string;
  /** 法律で要るものか。 */
  required: boolean;
  /** M2Office で作れないときの、国の道具などの案内。 */
  link: { label: string; url: string } | null;
}

/** 従業員に知らせた記録（第63.8節）。 */
export interface CompanyRuleNotice {
  id: string;
  tenantId: string;
  knowledgeId: string;
  version: number;
  notifiedBy: string;
  notifiedAt: string;
  /** M2Office の知らせで届けた人。 */
  userIds: string[];
  /** 承認の後にメールで届けた、アカウントの無い人（人事の台帳の ID）。 */
  employeeIds: string[];
}

/** 知らせの様子（管理者の画面）。 */
export interface CompanyRuleNoticeView {
  notifiedAt: string;
  version: number;
  people: { name: string; how: 'app' | 'mail'; openedAt: string | null }[];
}

/** 決めた決まり 1 つ（管理者の画面）。 */
export interface CompanyRuleDecidedView {
  /** 従業員に知らせる文の下書き。 */
  message: string;
  draftId: string;
  kind: AnyCompanyRuleKind;
  /** 直せるか。拡張機能が足した決まりで、そのクルーを外しているときは直せない（社内規程としては残る）。 */
  revisable: boolean;
  label: string;
  title: string;
  knowledgeId: string;
  version: number;
  effectiveFrom: string;
  decidedAt: string;
  docs: CompanyRuleDocKind[];
  notices: CompanyRuleNoticeView[];
  /** 決めたことで変わったこと（第63.9節）。 */
  effects: string[];
  /** アカウントの無い従業員（人事の台帳）のうち、メールで届けられる人の数。 */
  mailable: number;
  /** 労働基準監督署への届出（10 人以上の会社の就業規則だけ。ほかは `null`）。 */
  filing: { filedOn: string | null } | null;
  /** 次にすることの案内（国の様式など）。 */
  links: { label: string; url: string }[];
  /** 一緒に登録した決まり（育児と介護の決まり）。 */
  related: { title: string; knowledgeId: string }[];
}

/** 会社の決まりの画面に出すもの（管理者）。 */
export interface CompanyRulesOverview {
  /** 見直すとよいこと（3 つまで。第63.19.4節）。 */
  reviews: CompanyRuleReview[];
  /** 働いている人の数。分からなければ `null`（1 度だけ聞く）。 */
  headcount: number | null;
  /** 残業や、休みの日の仕事があるか（まだ聞いていなければ `null`）。 */
  overtime: boolean | null;
  recommendations: CompanyRuleRecommendation[];
  /** M2Office で作れる決まりのうち、まだ無いもの（勧めたもの以外から始めるとき）。 */
  others: { kind: AnyCompanyRuleKind; label: string; from: CompanyRuleOrigin | null }[];
  /** 就業規則を下回る労働条件を、人事・給与の担当に知らせたか（管理者には、そのことだけを見せる。第63.19.3節）。 */
  termsTold: boolean;
  /** 10 人に近づいたときの知らせ（1 度だけ。無ければ `null`）。 */
  nearTen: string | null;
  drafts: CompanyRuleDraftView[];
  decided: CompanyRuleDecidedView[];
  /** 「今は要らない」を選んだか。 */
  notNeeded: boolean;
  /** 登録済みの会社の決まりがあるか（あれば「今は要らない」を出さない） */
  registered: boolean;
}

/** 従業員が読む、決めた決まり 1 つ。 */
export interface CompanyRuleReading {
  knowledgeId: string;
  title: string;
  version: number;
  effectiveFrom: string | null;
  body: string;
  /** 貼り出す知らせ（あれば）。 */
  poster: CompanyRuleDoc | null;
}
