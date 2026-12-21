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
export type ProjectEventKind = 'report' | 'comment' | 'change' | 'check' | 'meeting' | 'delay' | 'plan';

/** 記録の種類の呼び方。 */
export const PROJECT_EVENT_KIND_LABELS: Record<ProjectEventKind, string> = {
  report: '報告', comment: 'やり取り', change: '変更', check: '聞き取り', meeting: '会議', delay: '遅れ', plan: '計画',
};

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
} as const;
