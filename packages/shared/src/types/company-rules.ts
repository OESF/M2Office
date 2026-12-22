/**
 * @file 会社の決まりづくりの型（仕様書 第63章、ADR-0196）。画面・API・道具が共通で使う。
 *
 * 決めた決まりの置き場は社内規程（第11.11.2節）だけで、ここにあるのは、決める前の下書きと、知らせた記録の形である。
 */

/** 決まりの種類（段 1）。ハラスメントの方針・旅費と経費・決裁の基準。 */
export const COMPANY_RULE_KINDS = ['harassment', 'expense', 'approval'] as const;
export type CompanyRuleKind = (typeof COMPANY_RULE_KINDS)[number];

/** 画面での呼び方（文書の題名ではない）。 */
export const COMPANY_RULE_LABELS: Record<CompanyRuleKind, string> = {
  harassment: 'ハラスメントの方針と相談の窓口', expense: '旅費と経費の決まり', approval: '決裁の基準',
};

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
  type: 'text' | 'yen' | 'day';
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
}

/** できる文書の種類。本体・貼り出す知らせ・相談を受けた人の手順。 */
export type CompanyRuleDocKind = 'main' | 'poster' | 'guide';

/** 文書の種類の呼び方。 */
export const COMPANY_RULE_DOC_LABELS: Record<CompanyRuleDocKind, string> = { main: '本文', poster: '貼り出す知らせ', guide: '相談を受けた人の手順' };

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
  kind: CompanyRuleKind;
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
}

/** 画面に渡す下書き 1 件。 */
export interface CompanyRuleDraftView {
  id: string;
  kind: CompanyRuleKind;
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
  knowledgeId: string | null;
  knowledgeVersion: number | null;
  effectiveFrom: string | null;
  updatedAt: string;
}

/** 勧める決まり 1 つ（第63.4節）。 */
export interface CompanyRuleRecommendation {
  /** M2Office で作れる決まり。作れないもの（就業規則・労働条件通知書）は `null`。 */
  kind: CompanyRuleKind | null;
  id: CompanyRuleKind | 'work-rules' | 'terms-notice';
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
  kind: CompanyRuleKind;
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
}

/** 会社の決まりの画面に出すもの（管理者）。 */
export interface CompanyRulesOverview {
  /** 働いている人の数。分からなければ `null`（1 度だけ聞く）。 */
  headcount: number | null;
  recommendations: CompanyRuleRecommendation[];
  /** M2Office で作れる決まりのうち、まだ無いもの（勧めたもの以外から始めるとき）。 */
  others: { kind: CompanyRuleKind; label: string }[];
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
