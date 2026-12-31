/**
 * @file プロジェクト管理（内蔵の拡張）の型（仕様書 第62章、ADR-0195）。
 *
 * ゴール（目的・終わりの姿・期日）から AI が計画の案（節目・作業・つながり・担当・見込みの日数）を作り、
 * 日付と遅れはプログラムが計算する。進み具合は、担当が秘書に話すか画面で押すだけにする。
 * 何割できたかの数字・工数・人ごとの点数は持たない（第62.12節・第62.15節）。
 */

/** プロジェクト管理の拡張の ID（内蔵の拡張。第12.13節）。 */
export const PROJECTS_EXTENSION_ID = 'projects';

/** プロジェクトの状態（第62.13節）。 */
export type ProjectStatus = 'planning' | 'active' | 'paused' | 'done' | 'dropped';

/** 状態の呼び方。 */
export const PROJECT_STATUS_LABELS: Record<ProjectStatus, string> = {
  planning: '計画中', active: '進行中', paused: '止めている', done: '完了', dropped: 'やめた',
};

/** 見られる人（第62.12節。Q-618）。`company` は会社で共有（利用できる人）、`members` はメンバーだけ。 */
export type ProjectVisibility = 'company' | 'members';

/** メンバーの役目。 */
export type ProjectRole = 'owner' | 'member';

/** 作業の種類。節目は日付だけを持ち、結んだ作業が終わっていなければ遅れる（第62.5節）。 */
export type ProjectTaskKind = 'task' | 'milestone';

/** 作業の状態（第62.6節）。何割できたかの数字は持たない。 */
export type ProjectTaskStatus = 'todo' | 'doing' | 'review' | 'done' | 'blocked';

/** 状態の呼び方。 */
export const PROJECT_TASK_STATUS_LABELS: Record<ProjectTaskStatus, string> = {
  todo: '未着手', doing: '進行中', review: '確認待ち', done: '完了', blocked: '止まっている',
};

/** 画面のボードの列の並び。 */
export const PROJECT_TASK_STATUSES: readonly ProjectTaskStatus[] = ['todo', 'doing', 'review', 'blocked', 'done'];

/** 作業を作った元。 */
export type ProjectTaskOrigin = 'ai' | 'person' | 'meeting' | 'talk';

/** プロジェクト 1 件（第62.4節・第62.13節）。 */
export interface Project {
  id: string;
  name: string;
  /** 目的（なぜやるか。1〜2 文）。 */
  purpose: string;
  /** 終わりの姿（何ができていたら終わりか。確かめられる形で）。 */
  doneWhen: string[];
  /** 期日（YYYY-MM-DD。決まっていなければ `null`）。 */
  dueOn: string | null;
  /** 大事にすること（品質・費用の上限・やらないこと など。無ければ空）。 */
  priorities: string;
  ownerId: string;
  status: ProjectStatus;
  visibility: ProjectVisibility;
  /** 会議を結ぶ言葉（会議の題名にこれか、プロジェクトの名前が入っていれば、その議事録を作業にする。第62.11節）。 */
  meetingKeys: string[];
  /** AI の一言（いまの状態と次の一手）と、書いた時刻。 */
  summary: string;
  summaryAt: string | null;
  /** 週の報告を止めたか（責任者が「要らない」と話したとき。第62.18.1節）。 */
  weeklyOff: boolean;
  /** 週の報告も流す Chat のスペース（名前かリンク。空なら流さない。流すのは責任者の承認の後。第62.18.2節）。 */
  chatSpace: string;
  /** 週の報告を送った日と、そのときの進んだ割合（次の報告で差を出す）。 */
  weeklyOn: string | null;
  weeklyProgress: number | null;
  /** 振り返りを書いた時刻と、進め方の学びを入れた会社の知識の ID（第62.18.3節）。 */
  retroAt: string | null;
  lessonId: string | null;
  /** 作った元（顧客管理の商談か販売の受注。無ければ空。第62.18.8節）と、その呼び名。 */
  sourceKind: ProjectSourceKind | '';
  sourceId: string;
  sourceTitle: string;
  /** 意思決定支援の相談（いちばん新しいもの）と、結論を記録に残したか（第62.18.9節）。 */
  consultId: string | null;
  consultDone: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

/** メンバー 1 人。 */
export interface ProjectMember {
  projectId: string;
  userId: string;
  role: ProjectRole;
  /** 役目の一言（会話で聞いたもの。「デザイン」「仕入れ」など）。 */
  note: string;
}

/** プロジェクトを作った元の種類（顧客管理の商談・販売の受注。第62.18.8節）。 */
export type ProjectSourceKind = 'crm-deal' | 'sales-order';

/** 商談や受注に結んだプロジェクトの進み具合（商談の画面と秘書の答えに出す。第62.18.8節）。 */
export interface ProjectLinkedInfo {
  projectId: string;
  name: string;
  status: ProjectStatus;
  /** 進んだ割合（見込みの日数で重み付け。0〜100） */
  progress: number;
  dueOn: string | null;
  /** 終わる見込み（いまの進み具合からプログラムが計算した日） */
  forecastEnd: string | null;
}

/** 自分の作業の期日と節目をカレンダーに入れるかの答え（1 度だけ聞く。`null` はまだ聞いていない。第62.18.6節）。 */
export type ProjectCalendarChoice = 'yes' | 'no' | null;

/** 作業か節目 1 つ（第62.5節）。 */
export interface ProjectTask {
  id: string;
  projectId: string;
  /** 親の作業（小さな作業のとき。1 段だけ）。 */
  parentId: string | null;
  kind: ProjectTaskKind;
  title: string;
  detail: string;
  /** 担当（1 人。決まっていなければ空）。節目は空。 */
  assigneeId: string;
  /** 担当の協力者（社内の担当とどちらか 1 つ。無ければ空。第62.19.1節）。 */
  partnerId: string;
  /** 始める日と、人が決めたか（決めたら、プログラムがずらさない）。 */
  startOn: string | null;
  startByPerson: boolean;
  /** 期日と、人が決めたか。 */
  dueOn: string | null;
  dueByPerson: boolean;
  /** 見込みの日数（営業日）と、AI が見積もったものか。 */
  estimateDays: number;
  estimated: boolean;
  status: ProjectTaskStatus;
  /** 止まっている理由（止まっているときは必ず持つ）。 */
  blockedReason: string;
  /** 残りの見込み（営業日。話から読み直したとき。分からなければ `null`）。 */
  remainingDays: number | null;
  doneAt: string | null;
  /** 状態が最後に変わった時刻（動きが無いかを見る）。 */
  movedAt: string;
  /** 担当に知らせた時刻（まだなら `null`。担当が替わったら空に戻す）。 */
  toldAt: string | null;
  sort: number;
  origin: ProjectTaskOrigin;
  createdAt: string;
  updatedAt: string;
}

/** つながり（「前の作業が終わってから、後ろの作業を始める」の 1 種類だけ）。 */
export interface ProjectLink {
  fromId: string;
  toId: string;
}

/** 記録の種類（第62.13節）。 */
export type ProjectEventKind = 'report' | 'comment' | 'change' | 'check' | 'meeting' | 'delay' | 'plan' | 'away' | 'linked' | 'weekly' | 'retro' | 'consult' | 'partner';

/** 記録の種類の呼び方。 */
export const PROJECT_EVENT_KIND_LABELS: Record<ProjectEventKind, string> = {
  report: '報告', comment: 'やり取り', change: '変更', check: '聞き取り', meeting: '会議', delay: '遅れ', plan: '計画', away: '休み・引き継ぎ', linked: '結んだもの', weekly: '週の報告', retro: '振り返り', consult: '相談', partner: '協力者',
};

/**
 * 協力者 1 人（第62.19.1節）。社外の人（外注先・仕入れ先・業者など）か、人事の台帳にいてアカウントの無い社内の人（パート・契約など）。
 * M2Office には入らない。知らせ・週の報告・カレンダーは届かず、窓口（社内の利用者）が問い合わせる。
 */
export interface ProjectPartner {
  id: string;
  projectId: string;
  name: string;
  /** 会社の名前（社外の人。社内の人は空）。 */
  company: string;
  email: string;
  /** 結んだ会社で共有の名刺（無ければ `null`）。 */
  cardId: string | null;
  /** 結んだ人事の台帳の従業員（社内の人。無ければ `null`）。 */
  hrEmployeeId: string | null;
  /** 社内の窓口（利用者の ID。空なら責任者）。問い合わせを承認して送る人。 */
  contactId: string;
  /** 結んだ従業員が辞めたことを責任者に知らせた時刻。 */
  leftToldAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

/** 協力者の呼び方（「山田さん（見本工務店）」「佐藤さん（社内）」）。 */
export function partnerLabel(p: Pick<ProjectPartner, 'name' | 'company' | 'hrEmployeeId'>): string {
  const where = p.hrEmployeeId ? '社内' : p.company || '社外';
  return `${p.name}さん（${where}）`;
}

/** 協力者への問い合わせ 1 通（第62.19.2節・第62.19.3節）。 */
export interface ProjectPartnerMail {
  id: string;
  projectId: string;
  partnerId: string;
  /** 送った窓口（そのメールボックスで返事を読む）。 */
  senderId: string;
  subject: string;
  /** 送ったメールのスレッド（分からなければ `null`。返事を読めない）。 */
  threadId: string | null;
  /** 問い合わせた作業。 */
  taskIds: string[];
  sentAt: string;
  /** 返事をここまで読んだ（その時刻より後に届いたものだけを読む）。 */
  readUntil: string | null;
  /** 読み終えた（作業が全部終わったか、30 日たった）。 */
  closed: boolean;
}

/** 人事の台帳の 1 人が担当しているプロジェクトの作業（人事の画面に出す。第62.19.1節）。 */
export interface ProjectForEmployee {
  projectId: string;
  name: string;
  status: ProjectStatus;
  tasks: { id: string; title: string; dueOn: string | null; status: ProjectTaskStatus }[];
}

/** 記録 1 つ。 */
export interface ProjectEvent {
  id: string;
  projectId: string;
  taskId: string | null;
  kind: ProjectEventKind;
  text: string;
  /** だれが（利用者の ID。プログラムなら `system:projects`）。 */
  userId: string;
  at: string;
}

/**
 * 作業に結べる M2Office の画面（画面の場所の最初の部分 → 呼び方。第62.6節）。
 * 会社で共有の業務のものだけ。人事・会員・メール・意思決定支援など、本人や限られた人だけのものは結ばない（第62.12節）。
 */
export const PROJECT_REF_KINDS: Record<string, string> = {
  sales: '販売の書類と受注', contracts: '契約', 'print-designs': '販促物', media: '画像と動画', library: '資料', announcements: 'お知らせ',
  columns: 'コラム', inquiries: '問い合わせ', crm: 'お客様', google: 'Google のファイル',
};

/** 作業に結んだもの 1 つ。 */
export interface ProjectTaskRef {
  id: string;
  projectId: string;
  taskId: string;
  /** `PROJECT_REF_KINDS` のキー。 */
  kind: string;
  /** M2Office のものの ID（監査の記録の対象）か、Google のファイルの ID。 */
  refId: string;
  /** 開く場所（M2Office のものは画面の場所だけ。Google のファイルは URL）。 */
  url: string;
  title: string;
  createdBy: string;
  createdAt: string;
  /** ここまでの出来事を記録に写した時刻。 */
  seenAt: string;
}

const REF_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;

/**
 * 貼られた URL か画面の場所を、作業に結べるものとして読む。結べないものは `null`。
 * M2Office のものはホストを捨てて画面の場所だけを持つ（会社ごとにホストが違うため。ほかのサイトを開かせない）。
 */
export function parseProjectRef(input: string): { kind: string; refId: string; url: string } | null {
  const raw = input.trim();
  if (!raw || raw.length > 2000) return null;
  let u: URL;
  try { u = new URL(raw, 'https://m2office.invalid'); } catch { return null; }
  if (u.hostname === 'docs.google.com' || u.hostname === 'drive.google.com') {
    if (u.protocol !== 'https:') return null;
    const id = u.pathname.match(/\/d\/([A-Za-z0-9_-]{10,})/)?.[1] ?? u.searchParams.get('id') ?? '';
    return /^[A-Za-z0-9_-]{10,200}$/.test(id) ? { kind: 'google', refId: id, url: `https://${u.hostname}${u.pathname}` } : null;
  }
  const seg = u.pathname.split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return ''; } });
  const [first, second, third] = seg;
  if (first === 'crm' && second === 'accounts' && third && seg.length === 3 && REF_ID.test(third)) return { kind: 'crm', refId: third, url: `/crm/accounts/${encodeURIComponent(third)}` };
  if (!first || first === 'crm' || first === 'google' || !Object.hasOwn(PROJECT_REF_KINDS, first) || seg.length !== 2 || !second || !REF_ID.test(second)) return null;
  return { kind: first, refId: second, url: `/${first}/${encodeURIComponent(second)}` };
}

/** 遅れの響き（第62.7節）。プログラムが決める。 */
export type ProjectImpact = 'small' | 'medium' | 'large';

/** 響きの呼び方。 */
export const PROJECT_IMPACT_LABELS: Record<ProjectImpact, string> = { small: '小', medium: '中', large: '大' };

/** 遅れの種類。 */
export type ProjectDelayKind = 'overdue' | 'not_started' | 'late_forecast';

/** 遅れ 1 つ（作業ごと・種類ごとに、解けるまで 1 つ）。 */
export interface ProjectAlert {
  id: string;
  projectId: string;
  taskId: string;
  kind: ProjectDelayKind;
  impact: ProjectImpact;
  /** プロジェクトの期日か節目から、何営業日はみ出すか（はみ出さなければ 0）。 */
  slipDays: number;
  /** 打ち手の案（AI。響きが中・大のとき。無ければ空）。 */
  remedies: string[];
  /** 担当に聞いた時刻・責任者に知らせた時刻。 */
  askedAt: string | null;
  escalatedAt: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

/** 会社の設定 `projects`（第62章）。 */
export interface ProjectsSettings {
  /** 使うか（既定は切り）。 */
  enabled: boolean;
}

/** 既定（切り）。 */
export const DEFAULT_PROJECTS_SETTINGS: ProjectsSettings = { enabled: false };

/** 数の上限。暴走を止めるためだけに大きく置く（第62.5節）。 */
export const PROJECT_LIMITS = {
  tasks: 300,
  members: 30,
  nameChars: 200,
  titleChars: 200,
  textChars: 4000,
  doneWhen: 10,
  /** 見込みの日数の上限（営業日）。 */
  estimateDays: 500,
  /** 1 つのプロジェクトの記録を返す数。 */
  events: 300,
  /** 秘書が聞く、足りないことの数（第62.4節）。 */
  questions: 3,
  /** 1 つの作業に結べるものの数。 */
  refs: 20,
  /** 1 つのプロジェクトの協力者の数（第62.19.1節）。 */
  partners: 30,
  /** 取り込む表の行の数（第62.19.4節。作業の上限の 300 を超える分は読まない）。 */
  importRows: 2000,
} as const;
