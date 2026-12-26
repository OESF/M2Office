/**
 * @file ジョブ・実行・ステップ・承認・成果物・ファイルの型。
 *
 * @see 仕様書 第9.3節 実行ライフサイクル
 */

/** 実行の状態。承認待ちで中断し、承認後に別プロセスが再開する。 */
export const RUN_STATUSES = [
  'queued',
  'running',
  'awaiting_approval',
  'completed',
  'failed',
  'cancelled',
  'expired',
] as const;

export type RunStatus = (typeof RUN_STATUSES)[number];

/**
 * ジョブの起動経路。監査と分析に使う。`rule` は宣言で作る拡張機能の決まりから始めたもの（仕様書 第50.6.2節）。
 * `mail` は拡張機能のメールの窓口に、社内の人が送ったメールで始めたもの（第54.5.2節）。
 */
export const JOB_ORIGIN_LABELS = {
  menu: 'メニュー', secretary: '秘書', schedule: '定時実行', rule: '決まり', mail: 'メール', chat: 'Chat', form: 'フォーム', call: '外からの呼び出し', api: 'API',
} as const;

/** 起動経路の ID（呼び名は {@link JOB_ORIGIN_LABELS}）。 */
export type JobOrigin = keyof typeof JOB_ORIGIN_LABELS;

export interface Job {
  id: string;
  tenantId: string;
  agentId: string;
  agentVersion: number;
  requestedBy: string;
  origin: JobOrigin;
  input: Record<string, unknown>;
  createdAt: string;
  /** 秘書の段取りの段として起こしたなら、その段の ID（仕様書 第10.14節）。 */
  planStepId?: string | null;
  /** 依頼のときの業務の名前（業務を削除した後も画面に出すため。移行 078 より前の依頼には無い）。 */
  agentName?: string | null;
  /**
   * 本人が操作して起こしたか（`user`）、システムが起こしたか（`system`。定時実行・会議の後の自動の議事録・先回りの準備・相手からの返事など）。
   * 本人が起こした業務の承認は、一連の流れの中の承認として承認トレイに出さない（仕様書 第47.5節）。移行 209 より前の依頼には無い
   */
  startedBy?: 'user' | 'system' | null;
}

export interface Run {
  id: string;
  jobId: string;
  tenantId: string;
  status: RunStatus;
  /** 次に実行するステップの位置。中断と再開の要になる。 */
  cursor: number;
  startedAt: string;
  endedAt: string | null;
  tokensUsed: number;
  costJpy: number;
  /**
   * 削減時間の推計（分）。完了した時点の、1 件で短くなる時間を記録する。
   * 完了しなかった実行は 0（仕様書 第6.7.12節）。
   */
  savedMinutes: number;
  failureReason: string | null;
}

/**
 * 段の記録の種類。`review`（点検）と `revise`（直し）は、作業の段の中で別の AI が点検し、作業の役が直した 1 回ごとの記録（仕様書 第55.13.7節）。
 *
 * @remarks `review`・`revise` の記録は答えの文（`output.text`）を持たない。答えは作業の段の記録にだけある
 */
export type StepKind = 'agent' | 'approval' | 'review' | 'revise';
/** ステップの状態。`cancelled` は、承認待ちのまま実行が止められたとき（仕様書 第9.3.1節）。 */
export type StepStatus = 'running' | 'succeeded' | 'failed' | 'awaiting' | 'rejected' | 'cancelled';

export interface RunStep {
  id: string;
  runId: string;
  seq: number;
  stepId: string;
  kind: StepKind;
  status: StepStatus;
  input: unknown;
  output: unknown;
  startedAt: string;
  endedAt: string | null;
}

export interface Approval {
  id: string;
  runStepId: string;
  tenantId: string;
  /** 承認できるロール。`approverUserId` があるときは使わない。 */
  approverRole: string[];
  /** 判断できる利用者。`approver: requester` の承認では依頼した本人。それ以外は `null`。 */
  approverUserId: string | null;
  /**
   * 業務の権限区画（第9.2.3節・第16.3.6節）。区画の名前なら、区画に入っている者だけが判断でき、実行の中身を見られる。
   * 空の文字は区画に属さない業務。`null`・無しは区画を持つ前に作った承認（ワーカーが業務の定義から埋める）。
   */
  compartment?: string | null;
  present: string;
  /**
   * `expired` は、承認待ちのまま期限（30 日）を過ぎて止めたもの（仕様書 第14.3.2節）。
   * `cancelled` は、Google の許可がなくなったなどで業務を止めたため、判断が要らなくなったもの（第6.5.2.1節）。
   */
  decision: 'approved' | 'rejected' | 'expired' | 'cancelled' | null;
  decidedBy: string | null;
  comment: string | null;
  decidedAt: string | null;
  createdAt: string;
}

export interface Artifact {
  id: string;
  runId: string;
  tenantId: string;
  kind: string;
  title: string;
  body: string;
  /** 成果物がファイルの場合、その ID。 */
  fileId?: string | null;
  /** 作ったスライドの ID（業務「スライドの作成」。結果の画面でボタンと作り直しを出す。第9.4.2節「作ったスライドの扱い」）。 */
  slideDeckId?: string | null;
  createdAt: string;
}

/** ファイルのメタデータ（仕様書 第9.4.1節）。中身はファイルの置き場にある。 */
export interface StoredFile {
  id: string;
  tenantId: string;
  ownerUserId: string;
  name: string;
  /**
   * `heic`・`webp` は名刺の画像に限る（仕様書 第27.4節）。`mp3`・`m4a`・`wav` は録音で、文字にし終えたら `txt`（文字起こし）に置き換わる（第9.4.5節）。
   */
  kind: 'pdf' | 'xlsx' | 'csv' | 'docx' | 'png' | 'jpeg' | 'heic' | 'webp' | 'mp3' | 'm4a' | 'wav' | 'txt';
  mime: string;
  size: number;
  sha256: string;
  /** `upload` は利用者が上げたもの、`generated` は業務が作ったもの、`card` は名刺の画像（仕様書 第27.11節）。 */
  origin: 'upload' | 'generated' | 'card';
  runId: string | null;
  createdAt: string;
}
