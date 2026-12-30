/**
 * @file お客様との関係（CRM。内蔵の拡張）の型（仕様書 第60章、ADR-0193）。
 *
 * 核は「お客様」と「商談」の 2 つだけ。人（連絡先）・見積と受注・問い合わせ・契約・来訪は、いまある業務のものを結ぶ。
 * 記録（出来事）・束ね方・商談の段階・フォローは AI とプログラムが付け、人は会話で直す（ADR-0028）。
 * 商談の見込みの額は見込みであって、お金の確定ではない（承認は要らない）。
 */

/** お客様との関係の拡張の ID（内蔵の拡張。第12.13節）。 */
export const CRM_EXTENSION_ID = 'crm';

/** お客様の種類（第60.4節）。 */
export type CrmAccountKind = 'company' | 'person';

/** 種類の呼び方。 */
export const CRM_ACCOUNT_KIND_LABELS: Record<CrmAccountKind, string> = { company: '会社', person: '個人' };

/** お客様の状態（第60.4節）。リードは別の表にせず、状態「見込み」にする。 */
export type CrmAccountStatus = 'prospect' | 'active' | 'dormant' | 'none';

/** 状態の呼び方。 */
export const CRM_ACCOUNT_STATUS_LABELS: Record<CrmAccountStatus, string> = { prospect: '見込み', active: '取引中', dormant: '休眠', none: '取引なし' };

/** お客様に結ぶ、ほかの業務の記録の種類（第60.4節・第60.11節）。 */
export type CrmLinkKind = 'contact' | 'party' | 'inquiry' | 'visit' | 'contract';

/** 結んだ理由。`person` は人が会話か画面で結んだもの。 */
export type CrmLinkReason = 'domain' | 'email' | 'name' | 'ai' | 'person';

/**
 * お客様を見せる人（第60.18.2節）。形は業務の「利用できる人」（`AccessScope`）と同じ。
 *
 * 主な担当は、ここに無くてもいつも見える。空の並びだけなら、主な担当だけに見せる。
 */
export interface CrmAudience {
  groups: string[];
  users: string[];
}

/** お客様 1 件（第60.4節・第60.13節）。 */
export interface CrmAccount {
  id: string;
  name: string;
  /** ふりがな（分からなければ空）。 */
  kana: string;
  kind: CrmAccountKind;
  status: CrmAccountStatus;
  /** 状態を人が直したか（直したら、出来事から決め直さない）。 */
  statusByPerson: boolean;
  /** 主な担当（会社の利用者の ID。決まっていなければ空）。 */
  ownerId: string;
  /** 担当を人が決めたか（決めたら、AI が替えない）。 */
  ownerByPerson: boolean;
  /** 業種（AI が出来事から読んだもの。分からなければ空）。 */
  industry: string;
  address: string;
  /** 会社の代表の電話（ほかの CRM から取り込んだもの。名刺と書類の電話は、元の業務のものを見る）。 */
  phone: string;
  website: string;
  /** 会社のメールのドメイン（小文字。フリーメールと自分の会社のドメインは持たない）。 */
  domains: string[];
  /** 紹介の経路（分からなければ空）。 */
  referral: string;
  /** 見せる人（第60.18.2節）。`null` なら会社で共有。 */
  audience: CrmAudience | null;
  /** AI の一言のまとめ（作っていなければ空）と、作った時刻。 */
  summary: string;
  summaryAt: string | null;
  /** まとめた先（ほかのお客様にまとめたとき、その ID。一覧には出さない）。 */
  mergedInto: string | null;
  /** ほかの CRM からの取り込みで作ったとき、その取り込み（第60.19.2節）。 */
  importId: string | null;
  /** 最後の出来事の時刻（無ければ `null`）。 */
  lastEventAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** お客様に結んだ記録 1 つ。 */
export interface CrmLink {
  accountId: string;
  kind: CrmLinkKind;
  /** 結んだ記録の ID（連絡先の ID・取引先の名前・問い合わせの ID・来訪の ID・契約の ID）。 */
  refId: string;
  /** 見せる名前（連絡先の氏名・問い合わせの用件など）。 */
  label: string;
  reason: CrmLinkReason;
}

/** 出来事の種類（第60.5.1節）。 */
export type CrmEventKind =
  | 'met' | 'mail_in' | 'mail_out' | 'meeting' | 'minutes' | 'visit'
  | 'inquiry' | 'inquiry_reply' | 'inquiry_done'
  | 'quote' | 'quote_lost' | 'order' | 'delivered'
  | 'contract' | 'talk' | 'followup_done'
  // 人が入れたもの（秘書への話・画面の「書く」と欄。第60.10節）
  | 'visited' | 'call' | 'memo'
  // まとめてのメールかお知らせのメールを送った（第60.19.4節）
  | 'outreach'
  // 満足度の調べ（第60.19.5節）
  | 'survey_sent' | 'survey_answer';

/** 出来事の種類の呼び方。 */
export const CRM_EVENT_KIND_LABELS: Record<CrmEventKind, string> = {
  met: '名刺を交換した', mail_in: 'メールが届いた', mail_out: 'メールを送った', meeting: '打ち合わせ', minutes: '議事録ができた', visit: '来社した',
  inquiry: '問い合わせが届いた', inquiry_reply: '問い合わせに返事をした', inquiry_done: '問い合わせが済んだ',
  quote: '見積書を出した', quote_lost: '見積が失注になった', order: '受注した', delivered: '納めた',
  contract: '契約を結んだ', talk: '話した', followup_done: 'フォローを済ませた',
  visited: '訪問した', call: '電話した', memo: 'メモ', outreach: '案内を送った',
  survey_sent: '満足度を聞いた', survey_answer: '満足度の答え',
};

/** こちらからの配りもの。お客様とのやり取りに数えず、最後のやり取りの日を新しくしない（疎遠になったお客様へのフォローを止めないため）。 */
export const CRM_ONE_WAY_EVENT_KINDS: readonly CrmEventKind[] = ['outreach', 'survey_sent'];

/** 人が画面の欄で入れられる出来事の種類（第60.10節）。 */
export const CRM_MANUAL_EVENT_KINDS = ['visited', 'call', 'meeting', 'talk', 'memo'] as const;
/** 人が入れる出来事の種類。 */
export type CrmManualEventKind = typeof CRM_MANUAL_EVENT_KINDS[number];

/** 出来事の元（第60.5.1節）。 */
export type CrmEventSource = 'cards' | 'mail' | 'calendar' | 'reception' | 'inquiries' | 'sales' | 'contracts' | 'talk' | 'followup' | 'minutes' | 'import' | 'outreach' | 'survey';

/** 出来事 1 つ（第60.5節）。 */
export interface CrmEvent {
  id: string;
  accountId: string;
  dealId: string | null;
  kind: CrmEventKind;
  at: string;
  /** こちらへ（`in`）・こちらから（`out`）・どちらでもない（`none`）。 */
  direction: 'in' | 'out' | 'none';
  /** 一言（メールは振り分けの一言。本文は持たない）。 */
  summary: string;
  source: CrmEventSource;
  /** 元の記録の ID（同じ出来事を 2 度付けないため）。 */
  sourceId: string;
  /** 付けた人（メールと予定は、許した本人。プログラムが付けたものは空）。 */
  userId: string;
  userName?: string;
}

/** 段階の役目。プログラムが出来事から段階を進めるときに使う（会社ごとの段階の名前は AI が付ける）。 */
export type CrmStageRole = 'meet' | 'consult' | 'propose' | 'quote' | 'decide' | 'other' | 'won' | 'lost';

/** 商談の段階 1 つ（第60.6節）。 */
export interface CrmStage {
  /** 段階の鍵（会社の中で一意。英小文字と数字）。 */
  key: string;
  name: string;
  role: CrmStageRole;
  /** この段階のいつもの日数（これより長く動きが無ければ「止まっている」）。 */
  typicalDays: number;
  /** 確度の目安（0〜100）。 */
  probability: number;
}

/** 会社の段階の並び。`source` は AI が作ったか、会話で直したか、既定のままか。 */
export interface CrmStageSet {
  stages: CrmStage[];
  source: 'default' | 'ai' | 'talk';
  version: number;
  updatedAt: string | null;
}

/**
 * 段階の既定の並び（AI が会社に合わせて作るまでと、作れなかったときに使う）。
 *
 * 業種を問わず使えるよう、見積から始まる取引だけを前提にしない言葉にする（第60章の冒頭）。
 */
export const DEFAULT_CRM_STAGES: readonly CrmStage[] = [
  { key: 'meet', name: '出会い', role: 'meet', typicalDays: 21, probability: 10 },
  { key: 'consult', name: '相談', role: 'consult', typicalDays: 21, probability: 25 },
  { key: 'propose', name: '提案', role: 'propose', typicalDays: 21, probability: 40 },
  { key: 'quote', name: '見積', role: 'quote', typicalDays: 14, probability: 60 },
  { key: 'decide', name: '決定待ち', role: 'decide', typicalDays: 14, probability: 75 },
  { key: 'won', name: 'まとまった', role: 'won', typicalDays: 0, probability: 100 },
  { key: 'lost', name: 'まとまらなかった', role: 'lost', typicalDays: 0, probability: 0 },
];

/** 商談の結び。 */
export type CrmDealOutcome = 'won' | 'lost';

/** まとまらなかった理由の分け方（第60.6節）。 */
export type CrmLostReason = 'price' | 'timing' | 'competitor' | 'no_need' | 'no_contact' | 'other';

/** 理由の呼び方。 */
export const CRM_LOST_REASON_LABELS: Record<CrmLostReason, string> = {
  price: '値段', timing: '時期', competitor: '競合', no_need: '要らなくなった', no_contact: '連絡が途絶えた', other: 'そのほか',
};

/** 商談 1 件（第60.6節）。 */
export interface CrmDeal {
  id: string;
  accountId: string;
  accountName: string;
  title: string;
  ownerId: string;
  ownerName: string;
  /** 段階の鍵（{@link CrmStage.key}）。 */
  stage: string;
  /** 段階を人が直したか（直したら、次の出来事までは AI が戻さない）。 */
  stageByPerson: boolean;
  /** 見込みの額（円。分からなければ `null`）。お金の確定ではない。 */
  amount: number | null;
  /** 見込みの額が推定か（見積書の額なら `false`）。 */
  amountEstimated: boolean;
  /** 額の根拠の一言（「見積書 Q-… の合計」「これまでの受注の平均」など）。 */
  amountBasis: string;
  /** 確度（0〜100）と根拠の一言。 */
  probability: number;
  probabilityBasis: string;
  /** まとまる見込みの時期（`YYYY-MM-DD`。分からなければ `null`）。 */
  expectedOn: string | null;
  /** 出どころ（問い合わせ・見積書・会話など）。 */
  source: string;
  outcome: CrmDealOutcome | null;
  lostReason: CrmLostReason | null;
  /** 結びの理由の一言（まとまらなかった理由など）。 */
  outcomeNote: string;
  /** 競合の名前（相見積もりの相手か、決まった相手）。無ければ空。 */
  competitor: string;
  /** 競合の一覧（第36章）の会社に結んだとき、その ID（第60.18.9節）。 */
  competitorId: string | null;
  /** 掘り起こしの時期（まとまらなかった商談。`YYYY-MM-DD`）。 */
  revisitOn: string | null;
  quoteIds: string[];
  orderIds: string[];
  contractIds: string[];
  /** 次の一手の一言（AI が書く。無ければ空）。 */
  nextStep: string;
  /** ほかの CRM からの取り込みで作ったとき、その取り込み。確度の実績には数えない（第60.19.2節）。 */
  importId: string | null;
  lastActivityAt: string;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 商談の段階を動かした元。AI が話や書いた一言から読んだ・人が直した・見積書や受注などの出来事（第60.18.3節）。 */
export type CrmStepBy = 'ai' | 'person' | 'event';

/** 商談の段階の動き 1 つ（第60.18.3節）。前の版で作った商談の、記録を始める前の動きは無い（推測で埋めない）。 */
export interface CrmDealStep {
  id: string;
  dealId: string;
  /** 前の段階の鍵（商談ができたときは `null`）。 */
  from: string | null;
  to: string;
  by: CrmStepBy;
  /** 動かした人（プログラムなら空）。 */
  byId: string;
  at: string;
}

/** フォローを作った元（第60.7節）。 */
export type CrmFollowupOrigin = 'ai' | 'person' | 'talk';

/** フォローの下書き（社外に出すのは承認の後。第9.4.0節）。 */
export interface CrmFollowupDraft {
  to: string[];
  subject: string;
  body: string;
}

/** フォロー 1 件（第60.7節）。 */
export interface CrmFollowup {
  id: string;
  accountId: string;
  accountName: string;
  dealId: string | null;
  /** 何をするか（「見積の返事をうかがう」など）。 */
  title: string;
  /** なぜか（材料の一言）。 */
  reason: string;
  /** 見つけたきっかけ（同じフォローを 2 度作らないための鍵。人が足したものは空）。 */
  signal: string;
  dueOn: string;
  ownerId: string;
  ownerName: string;
  origin: CrmFollowupOrigin;
  /** 連絡が要るか（要るものは下書きを作れる）。 */
  needsContact: boolean;
  draft: CrmFollowupDraft | null;
  /** 下書きを承認へ進めた実行（送ったら済む）。 */
  runId: string | null;
  doneAt: string | null;
  /** 済ませた元（出来事で分かった・人が済ませた・要らなくなった）。 */
  doneBy: 'event' | 'person' | 'dropped' | null;
  createdAt: string;
}

/** メールと予定をお客様の記録に使うかの、本人の答え（第60.5.2節）。`unasked` はまだ聞いていない。 */
export type CrmRecordConsent = 'unasked' | 'yes' | 'no';

/** お客様どうしの関係。相手が何に当たるか（親会社・子会社・紹介してくれた先・代理店。第60.18.7節）。 */
export type CrmRelationKind = 'parent' | 'child' | 'referrer' | 'agent';

/** 関係の種類のすべて。 */
export const CRM_RELATION_KINDS: readonly CrmRelationKind[] = ['parent', 'child', 'referrer', 'agent'];

/** 相手が何に当たるかの呼び方。`reverse` は、結んだ相手の側から見たとき。 */
export const CRM_RELATION_LABELS: Record<CrmRelationKind, { label: string; reverse: string }> = {
  parent: { label: '親会社', reverse: '子会社' },
  child: { label: '子会社', reverse: '親会社' },
  referrer: { label: '紹介してくれた先', reverse: '紹介した先' },
  agent: { label: '代理店', reverse: '代理店として担当している先' },
};

/** 関係を結んだ元（名刺の裏の関連会社・秘書への話や「書く」・人が直した）。 */
export type CrmRelationSource = 'cards' | 'talk' | 'person';

/** お客様 1 件から見た、関係 1 つ（第60.18.7節）。 */
export interface CrmRelation {
  id: string;
  /** 見せる名前（「親会社」「紹介した先」など、このお客様から見た呼び方）。 */
  label: string;
  /** 相手のお客様。お客様にいなければ `null` で、名前だけを持つ。 */
  accountId: string | null;
  name: string;
  source: CrmRelationSource;
}

/** 営業の責任者の数の上限（第60.18.8節）。 */
export const CRM_MANAGERS_MAX = 3;

/** 会社の設定 `crm`（第60章）。 */
export interface CrmSettings {
  /** 使うか（既定は切り）。 */
  enabled: boolean;
  /** 営業の責任者（利用者の ID。{@link CRM_MANAGERS_MAX} 人まで）。空なら会社の管理者が受け持つ（第60.18.8節）。 */
  managers: string[];
  /**
   * 年度の始まりの月（1〜12。「うちは 9 月決算」なら 10）。会計を使っている会社では、会計の年度を使い、ここは見ない。
   * 決めていなければ `null`（見込みは 3 か月だけを出す。第60.18.3節）。
   */
  fiscalStartMonth: number | null;
  /** お客様に満足度を聞くか（既定は切り。第60.19.5節）。 */
  survey: boolean;
}

/** 既定（切り）。 */
export const DEFAULT_CRM_SETTINGS: CrmSettings = { enabled: false, managers: [], fiscalStartMonth: null, survey: false };

// ───────────────────────── 満足度の調べ（第60.19.5節） ─────────────────────────

/** 満足度の 5 段階の呼び方（5 がいちばんよい）。 */
export const CRM_SURVEY_SCORES: Record<1 | 2 | 3 | 4 | 5, string> = { 5: 'とても満足', 4: '満足', 3: 'ふつう', 2: '不満', 1: 'とても不満' };
/** 満足度の答え（1〜5）。 */
export type CrmSurveyScore = keyof typeof CRM_SURVEY_SCORES;
/** この点以下を、低い答えとして知らせる。 */
export const CRM_SURVEY_LOW = 2;
/** 答えのページを使える日数。 */
export const CRM_SURVEY_OPEN_DAYS = 60;
/** 同じ人に続けて聞かない日数（半年）。 */
export const CRM_SURVEY_AGAIN_DAYS = 183;
/** 平均を出す、答えの数の下限。 */
export const CRM_SURVEY_MIN_AVERAGE = 10;
/** 一言の長さの上限。 */
export const CRM_SURVEY_COMMENT_MAX = 1000;

/** 満足度を聞くきっかけ（納めた・問い合わせが済んだ）。 */
export type CrmSurveyTrigger = 'delivery' | 'inquiry';
/** きっかけの呼び方。 */
export const CRM_SURVEY_TRIGGER_LABELS: Record<CrmSurveyTrigger, string> = { delivery: '納品', inquiry: '問い合わせ' };

/** 承認を待つ 1 週間分の、送る相手 1 人（承認する人だけに見せる）。 */
export interface CrmSurveyRecipient {
  id: string;
  account: string;
  name: string;
  email: string;
  trigger: CrmSurveyTrigger;
  question: string;
  /** 送らないと決めたか。 */
  removed: boolean;
}

/** 満足度の答えのまとめ（第60.19.5節「集計」）。 */
export interface CrmSurveyFigures {
  /** 聞いた数と、答えの数。 */
  sent: number;
  answered: number;
  /** 段階ごとの答えの数（1 から 5 の順）。 */
  counts: [number, number, number, number, number];
  /** 平均（答えが {@link CRM_SURVEY_MIN_AVERAGE} 件より少なければ `null`）。 */
  average: number | null;
}

/** 営業の振り返りに載せる満足度（お客様の名前と、担当ごとの点は持たない）。 */
export interface CrmSurveyMonth extends CrmSurveyFigures {
  /** 前の月の平均（両方の月が {@link CRM_SURVEY_MIN_AVERAGE} 件以上のときだけ）。 */
  before: number | null;
  /** 多かった声（AI がまとめた短い言葉。お客様の名前は入れない）。 */
  voices: string[];
}

/** 答えの点から、まとめを作る。 */
export function surveyFigures(sent: number, scores: readonly number[]): CrmSurveyFigures {
  const counts: CrmSurveyFigures['counts'] = [0, 0, 0, 0, 0];
  for (const s of scores) if (Number.isInteger(s) && s >= 1 && s <= 5) counts[s - 1]! += 1;
  const answered = counts.reduce((a, b) => a + b, 0);
  const total = counts.reduce((a, n, i) => a + n * (i + 1), 0);
  return { sent, answered, counts, average: answered >= CRM_SURVEY_MIN_AVERAGE ? Math.round((total / answered) * 10) / 10 : null };
}

/** まとめを文にする（画面・振り返り・秘書で同じ文を出す）。 */
export function surveyLines(f: CrmSurveyFigures & Partial<Pick<CrmSurveyMonth, 'before'>>): string[] {
  const out = [`聞いた ${f.sent} 件・答え ${f.answered} 件`];
  if (f.answered) out.push(([5, 4, 3, 2, 1] as const).map((s) => `${CRM_SURVEY_SCORES[s]} ${f.counts[s - 1]}`).join('・'));
  if (f.average !== null) out.push(`平均 ${f.average.toFixed(1)}（5 がいちばんよい）${f.before != null ? `・前の月 ${f.before.toFixed(1)}` : ''}`);
  else if (f.answered) out.push(`答えが ${CRM_SURVEY_MIN_AVERAGE} 件より少ないので、平均は出していません`);
  return out;
}

/** 売上の見込みの、ある期間の額（円。税込）。見込みは予想で、お金の確定ではない（第60.18.3節）。 */
export interface CrmForecastSum {
  /** まとまった件数と額。 */
  wonCount: number;
  won: number;
  /** 動いている商談の件数（額と時期の分かるものだけ）。 */
  count: number;
  /** 見込み（動いている商談の額 × 確度の合計）。まとまった額は入れない。 */
  forecast: number;
  /** 見込みのうち、額が推定のもの。 */
  estimated: number;
  /** 動いている商談が、すべてまとまったときの額（確度をかけない合計）。まとまった額は入れない。 */
  all: number;
}

/** 売上の見込みの 1 か月。`month` は `YYYY-MM`。 */
export interface CrmForecastMonth extends CrmForecastSum { month: string }

/** 売上の見込み（第60.18.3節）。 */
export interface CrmForecast {
  /** 数えた日（日本時間）。 */
  asOf: string;
  /** 今月を含む 3 か月と、年度が分かれば年度の初めから終わりまで（古い順）。 */
  months: CrmForecastMonth[];
  /** 今月を含む 3 か月の合計。 */
  quarter: CrmForecastSum;
  /** 今の年度。分からなければ `null`。 */
  year: (CrmForecastSum & { from: string; to: string }) | null;
  /** 見込みに入れていない商談の件数。額か時期が分からないもの・時期を過ぎたもの・出している月より先のもの。 */
  left: { noAmount: number; noDate: number; past: number; later: number };
  /** まとまったのに額の分からない件数（出している月の分）。 */
  wonNoAmount: number;
}

/** 見込みに数えた商談 1 件（図の月を押したときと、「見込みが大きいのはどれ？」に使う）。 */
export interface CrmForecastDeal {
  id: string;
  accountId: string;
  accountName: string;
  title: string;
  month: string;
  /** まとまった商談か（そうでなければ動いている商談）。 */
  won: boolean;
  /** 額。まとまったのに額の分からないものは `null`。 */
  amount: number | null;
  estimated: boolean;
  probability: number;
  basis: string;
  /** 額 × 確度（まとまった商談は、額そのもの）。 */
  weighted: number;
}

/** 見込みと、数えた商談（見込みの大きい順）。`partial` は、依頼者に見せない商談を除いたか。 */
export interface CrmForecastView {
  forecast: CrmForecast;
  deals: CrmForecastDeal[];
  partial: boolean;
}

/** 営業の振り返りの数字（第60.18.4節）。見せる人を決めたお客様の商談は入れない。 */
export interface CrmReviewFigures {
  won: { count: number; amount: number; /** 額の分からない件数 */ noAmount: number };
  lost: { count: number; reasons: { reason: CrmLostReason | 'unknown'; count: number }[] };
  /** 新しい商談の数。 */
  created: number;
  /** 出どころごとの、閉じた数とまとまった数（多い順）。 */
  sources: { source: string; won: number; closed: number }[];
  /** 段階ごとにかかった日数の平均と、数えた商談の数（段階の動きの記録があるものだけ）。 */
  stages: { stage: string; days: number; count: number }[];
}

/** 月 1 回の営業の振り返り（第60.18.4節）。 */
export interface CrmReview {
  /** `YYYY-MM`。 */
  month: string;
  figures: CrmReviewFigures;
  /** 直近 6 か月の数字（閉じた商談が少ない月だけ）。 */
  half: CrmReviewFigures | null;
  /** 止まっている商談の数（作った日に数えたもの）。 */
  stalled: number;
  /** 月の初めに控えた見込み。控えが無ければ `null`（後から推測で埋めない）。 */
  opening: { on: string; forecast: number; all: number } | null;
  /** 見せる人を決めたお客様の商談を除いたか。 */
  partial: boolean;
  /** AI の文（分かったことと、来月に試すこと）。書いていなければ空。 */
  text: string;
  madeAt: string;
  /** その月に配った案内（会社で見せるものだけ。作った日に数えたもの。第60.19.4節）。 */
  outreach?: CrmOutreachNumbers[];
  /** その月の満足度（聞いたか答えのあった月だけ。作った日に数えたもの。第60.19.5節）。 */
  survey?: CrmSurveyMonth;
}

/** 振り返りで傾向を言う、閉じた商談の数の下限（これより少ない月は数だけを出す。第60.18.4節）。 */
export const CRM_REVIEW_MIN_CLOSED = 5;
/** 確度を会社の実績に替える、閉じた商談の数（これを超えたら。第60.18.3節、Q-701）。 */
export const CRM_ACTUAL_MIN_CLOSED = 20;

/** 数の上限。暴走を止めるためだけに大きく置く。 */
export const CRM_LIMITS = {
  nameChars: 200,
  titleChars: 200,
  summaryChars: 2000,
  noteChars: 2000,
  /** 画面の「書く」欄に打てる長さ。 */
  writeChars: 4000,
  /** 1 日に作るフォローの数（会社ごと）。 */
  followupsPerDay: 300,
  /** 1 日に作り直す一言のまとめの数（会社ごと）。 */
  summariesPerDay: 50,
  /** 1 日に AI に読ませる、同じお客様かもしれない組の数（会社ごと）。 */
  sameJudgementsPerDay: 40,
  stages: 12,
} as const;

/** お客様の側の人 1 人（会社で共有の名刺か、問い合わせの相手。第60.18.10節）。 */
export interface CrmPerson {
  /** どの記録から選んだか（`contact:名刺の ID` か `inquiry:問い合わせの ID`）。 */
  of: string;
  name: string;
  /** 部署と役職、名刺が無ければメールアドレスか電話番号。 */
  detail: string;
}

/** 本人の記録 1 つの種類と呼び方。 */
export const CRM_PERSON_ITEM_LABELS = { card: '名刺', inquiry: '問い合わせ', event: '出来事', followup: 'フォロー' } as const;
/** 本人の記録 1 つの種類。 */
export type CrmPersonItemKind = keyof typeof CRM_PERSON_ITEM_LABELS;

/** 本人の記録 1 つ（まとめる・削除するときに、1 つずつ選べる）。 */
export interface CrmPersonItem {
  /** 選ぶときの鍵（種類と記録の ID）。 */
  key: string;
  kind: CrmPersonItemKind;
  /** 日付（`YYYY-MM-DD`。分からなければ空）。 */
  on: string;
  /** どのお客様の記録か（名刺と問い合わせでは空）。 */
  account: string;
  /** 1 行目。 */
  text: string;
  /** 続きの行（名刺の項目・問い合わせのやり取り）。 */
  lines: string[];
  /** 書かれている、ほかの人の名前。 */
  others: string[];
  /** 別の人かもしれない理由（確かなら空）。空でないものは、初めは選ばない。 */
  doubt: string;
}

/** 本人の求めで集めた記録（第60.18.10節）。 */
export interface CrmPersonRecord {
  name: string;
  company: string;
  items: CrmPersonItem[];
  /** 名前が書かれている商談の数（商談は残し、名前だけを消す）。 */
  deals: number;
  /** 残すもの（帳簿の保存の決まりで残す書類など）と、その数。 */
  kept: { label: string; count: number }[];
  /** 依頼者が見せる人に入っていないので中身を出していない、この人の記録があるお客様の名前。 */
  elsewhere: string[];
  /** この人がお客様そのもの（個人のお客様）なら、お客様の名前。すべて選んで削除すると、お客様ごと消す。 */
  whole: string | null;
}

/** 本人の求めで削除した数。 */
export interface CrmPersonErased {
  cards: number;
  inquiries: number;
  events: number;
  followups: number;
  deals: number;
  /** お客様ごと消したか。 */
  account: boolean;
  /** 削除できずに残った名刺と問い合わせの数。 */
  failed: number;
  kept: { label: string; count: number }[];
}

/** 残す期間を過ぎたお客様 1 件（第60.18.10節）。 */
export interface CrmExpiredAccount {
  id: string;
  name: string;
  /** 最後の出来事の日（`YYYY-MM-DD`。出来事が無ければ、記録ができた日）。 */
  lastOn: string;
  /** 一緒に消えるもの・残すものの数。 */
  gone: { label: string; count: number }[];
  kept: { label: string; count: number }[];
}

/** 取引なしのお客様の記録を残す年数。過ぎたら、管理者に月に 1 回知らせる（自動では消さない。第60.18.10節）。 */
export const CRM_KEEP_YEARS = 5;

/** お客様の Web サイトか、会社名で探した新しい知らせ 1 件（訪問の準備。第60.18.8節）。 */
export interface CrmNewsItem {
  /** 日付（`YYYY-MM-DD`）。 */
  on: string;
  title: string;
  url: string;
}

// ───────────────────────── ほかの CRM からの取り込み（第60.19.2節） ─────────────────────────

/** 取り込みの上限。暴走を止めるためだけに大きく置く。 */
export const CRM_IMPORT_LIMITS = {
  /** ファイル 1 つの大きさと、1 度に渡すファイルを合わせた大きさ（バイト）。 */
  fileBytes: 50 * 1024 * 1024,
  totalBytes: 100 * 1024 * 1024,
  files: 100,
  /** 1 度に読む行の合計。 */
  rows: 100_000,
  /** 取り消せる日数。 */
  undoDays: 30,
  /** 結果に出す、読めなかった行の数。 */
  problems: 200,
} as const;

/** 取り込む表の中身（会社・人・商談・活動）。`other` は当てはまる場所の無い表。 */
export type CrmImportKind = 'company' | 'person' | 'deal' | 'activity';

/** 取り込んだ種類の呼び方。 */
export const CRM_IMPORT_KIND_LABELS: Record<CrmImportKind, string> = { company: 'お客様', person: '連絡先', deal: '商談', activity: '出来事' };

/** 取り込みの状態。 */
export type CrmImportState = 'queued' | 'running' | 'done' | 'failed' | 'undo_queued' | 'undoing' | 'undone';

/** 種類ごとの数。`filled` は、いまのものの空いている所を埋めた（前に取り込んだ値を新しくした）数、`same` は変えなかった数。 */
export interface CrmImportCount { added: number; filled: number; same: number }

/** 取り込みの結果（第60.19.2節「伝えること」）。 */
export interface CrmImportReport {
  counts: Record<CrmImportKind, CrmImportCount>;
  /** 新しく「配信の停止」に入れたアドレスの数。 */
  optOuts: number;
  /** 読んだ表と、何の表と読んだか（`null` は当てはまる場所が無く、取り込まなかった表）。 */
  tables: { name: string; kind: CrmImportKind | null; rows: number; /** 列を決めたのが AI か、見出しの言葉か */ by: 'ai' | 'words' }[];
  /** 開けなかったファイルと理由。 */
  unreadable: { name: string; reason: string }[];
  /** 読めなかった行か値（{@link CRM_IMPORT_LIMITS.problems} 件まで）と、その全部の数。 */
  problems: { table: string; row: number; reason: string }[];
  problemCount: number;
  /** 当てはまる場所が無く、取り込まなかった列。 */
  unusedColumns: { table: string; columns: string[] }[];
  /** 会社の人に当たらず、担当を空にした名前。 */
  unknownOwners: string[];
  /** そのほかに伝えること（名刺管理を使っていない・削除を求められた人の確かめなど）。 */
  notes: string[];
}

/** 取り消しの結果。 */
export interface CrmImportUndoReport {
  removed: Record<CrmImportKind, number>;
  /** 埋めた所を元に戻した数。 */
  restored: number;
  /** 残したものと理由（取り消した人に見せてよいものだけ）と、その全部の数。 */
  kept: { kind: CrmImportKind; name: string; reason: string }[];
  keptCount: number;
}

/** 取り込み 1 回（設定の画面と秘書の答え）。 */
export interface CrmImport {
  id: string;
  /** 取り込んだ人。 */
  userId: string;
  files: { name: string; size: number }[];
  state: CrmImportState;
  report: CrmImportReport | null;
  undoReport: CrmImportUndoReport | null;
  /** 取り込めなかった理由（失敗したときだけ）。 */
  error: string;
  createdAt: string;
  finishedAt: string | null;
  undoneAt: string | null;
  /** いま取り消せるか（{@link CRM_IMPORT_LIMITS.undoDays} 日のうち）。 */
  canUndo: boolean;
}

// ───────────────────────── 案内の効果（第60.19.4節） ─────────────────────────

/** 配った案内の元（まとめてのメールか、お知らせ）。 */
export type CrmOutreachSource = 'bulk' | 'announcement';
/** 案内を出した先（サイネージは、相手も反応も分からないので入れない）。 */
export type CrmOutreachChannel = 'mail' | 'web' | 'line';
/** 案内とつながったものの種類。 */
export type CrmOutreachKind = 'reply' | 'inquiry' | 'deal' | 'order';
/** つながったものの呼び方。 */
export const CRM_OUTREACH_KIND_LABELS: Record<CrmOutreachKind, string> = { reply: '返事', inquiry: '問い合わせ', deal: '商談', order: '受注' };

/** 案内の効果を見る期間（日）。 */
export const CRM_OUTREACH_DAYS = 60;
/** 配った相手がこれより少なければ、割合を出さない（人）。 */
export const CRM_OUTREACH_MIN_RATE = 20;

/** LINE が出す、一斉配信の集計（人を特定しない）。20 人より少ない値は LINE が出さないので `null`。 */
export interface CrmLineStats {
  delivered: number | null;
  /** 開いた人の数。 */
  opened: number | null;
  /** 文の中の URL を押した人の数。 */
  clicked: number | null;
}

/** つながったものの数。`direct` は「この案内から」、`after` は「案内の後に」。 */
export interface CrmOutreachCount {
  direct: number;
  after: number;
}

/** 案内 1 つの数（第60.19.4節）。 */
export interface CrmOutreachNumbers {
  source: CrmOutreachSource;
  title: string;
  sentAt: string;
  channels: CrmOutreachChannel[];
  /** メールを送った人の数。 */
  mailSent: number;
  /** LINE で送った友だちの数（LINE に出していなければ `null`）。 */
  lineSent: number | null;
  /** 返事をくれた人の数。数えられないなら `null`（0 件とは言わない）。 */
  replies: number | null;
  inquiries: CrmOutreachCount;
  deals: CrmOutreachCount;
  orders: CrmOutreachCount;
  /** 配信を停止した人の数。 */
  stopped: number;
  /** Web の記事が見られた数（分からなければ `null`）。 */
  webViews: number | null;
  line: CrmLineStats | null;
}

/** 案内とつながったもの 1 つ。 */
export interface CrmOutreachItem {
  kind: CrmOutreachKind;
  at: string;
  direct: boolean;
  /** 根拠の一言（「案内の後に」なら空）。 */
  basis: string;
  /** お客様（相手がお客様にいなければ空）。 */
  accountId: string;
  accountName: string;
}

/** 案内 1 つの効果（画面と秘書の答え）。 */
export interface CrmOutreachEffect extends CrmOutreachNumbers {
  id: string;
  sourceId: string;
  /** 会社で見せるか（`false` なら、送った本人だけに見える）。 */
  shared: boolean;
  /** 最後に数えた日時（まだなら `null`）。 */
  countedAt: string | null;
  /** 数え終わる日（`YYYY-MM-DD`）と、終わったか。 */
  until: string;
  ended: boolean;
  /** 依頼者に見せないお客様の分を除いたか。 */
  partial: boolean;
  items: CrmOutreachItem[];
}

/** つながったものの数を、「問い合わせ 3 件（この案内から 1 件）」の形にする。 */
const countText = (label: string, c: CrmOutreachCount): string =>
  `${label} ${c.direct + c.after} 件${c.direct ? `（この案内から ${c.direct} 件）` : ''}`;

/** 配った数の言葉（「メール 30 人・LINE 120 人・Web」）。 */
export function outreachReach(o: Pick<CrmOutreachNumbers, 'channels' | 'mailSent' | 'lineSent'>): string {
  return [
    ...(o.channels.includes('mail') ? [`メール ${o.mailSent} 人`] : []), ...(o.channels.includes('line') ? [o.lineSent === null ? 'LINE' : `LINE ${o.lineSent} 人`] : []),
    ...(o.channels.includes('web') ? ['Web'] : []),
  ].join('・');
}

/** 案内 1 つの数を、画面・秘書・振り返りで同じ言葉の並びにする。分からない数は、そう書く。 */
export function outreachFigures(o: CrmOutreachNumbers): string[] {
  const rate = o.replies && o.mailSent >= CRM_OUTREACH_MIN_RATE ? `（配った相手の ${Math.round((o.replies / o.mailSent) * 1000) / 10}%）` : '';
  return [
    ...(o.channels.includes('mail') ? [o.replies === null ? '返事は数えられていません' : `返事 ${o.replies} 件${rate}`] : []),
    countText('問い合わせ', o.inquiries), countText('新しい商談', o.deals), countText('受注', o.orders),
    ...(o.channels.includes('mail') ? [`配信の停止 ${o.stopped} 件`] : []),
    ...(o.webViews === null ? [] : [`記事が見られた数 ${o.webViews} 回`]),
    ...(o.line ? [o.line.opened === null ? 'LINE で開いた人は、少ないため出ません' : `LINE で開いた人 ${o.line.opened} 人`, ...(o.line.clicked === null ? [] : [`LINE でリンクを押した人 ${o.line.clicked} 人`])] : []),
  ];
}
