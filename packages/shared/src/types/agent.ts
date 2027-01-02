/**
 * @file エージェント定義のスキーマ（`schema_version: 1`）と、危険度の定数。
 *
 * 定義は宣言的であり、任意のコードを含まない。条件分岐と繰り返しは持たず、
 * 制御は `onEmpty` / `onError` / `onReject` の 3 つの宣言だけで表す。
 *
 * @see 仕様書 第9.2節 エージェント定義のスキーマ
 */

import type { EffectWork } from './effect.js';
import { ANNOUNCEMENTS_EXTENSION_ID } from './announcements.js';
import { CARDS_EXTENSION_ID } from './cards.js';
import { COMPETITORS_EXTENSION_ID } from './competitors.js';
import { CONTRACTS_EXTENSION_ID } from './contracts.js';
import { SALES_DOCS_EXTENSION_ID } from './sales-docs.js';
import { HR_EXTENSION_ID } from './hr.js';
import { INQUIRIES_EXTENSION_ID } from './inquiries.js';
import { INVENTORY_EXTENSION_ID } from './inventory.js';
import { MEMBERS_EXTENSION_ID } from './members.js';
import { PRINT_DESIGNS_EXTENSION_ID } from './print-designs.js';
import { MEDIA_STUDIO_EXTENSION_ID } from './media-studio.js';
import { RESERVATIONS_EXTENSION_ID } from './reservations.js';
import { RECEPTION_EXTENSION_ID } from './reception.js';
import { EXPENSES_EXTENSION_ID } from './expenses.js';
import { ACCOUNTING_EXTENSION_ID, SOLE_ACCOUNTING_EXTENSION_ID } from './accounting.js';
import { CRM_EXTENSION_ID } from './crm.js';
import { PROJECTS_EXTENSION_ID } from './projects.js';
import { SIGNAGE_EXTENSION_ID } from './signage.js';
import { SUBSIDIES_EXTENSION_ID } from './subsidies.js';
import { DECISIONS_EXTENSION_ID } from './decisions.js';
import { LIBRARY_EXTENSION_ID } from './library.js';
import { SITE_UPDATES_EXTENSION_ID } from './site-updates.js';
import { WEB_COLUMNS_EXTENSION_ID } from './web-columns.js';
import { WEB_REVIEW_EXTENSION_ID } from './web-review.js';

/** ツールの危険度。承認の要否を決める（仕様書 第9.4節）。 */
export const RISK_LEVELS = [
  'read',
  'draft',
  'write-internal',
  'external-send',
  'financial',
] as const;

export type RiskLevel = (typeof RISK_LEVELS)[number];

/**
 * 危険度の強さ。大きいほど制限が強い。
 *
 * @remarks
 * `external-send` 以上は、テナント設定によっても承認を省略できない。
 */
export const RISK_ORDER: Record<RiskLevel, number> = {
  read: 0,
  draft: 1,
  'write-internal': 2,
  'external-send': 3,
  financial: 4,
};

/** 承認が必ず必要な危険度かどうかを判定する。 */
export function alwaysRequiresApproval(risk: RiskLevel): boolean {
  return RISK_ORDER[risk] >= RISK_ORDER['external-send'];
}

/** `agent` ステップ。推論で処理を進める。 */
/**
 * 推論に選ばせず、プログラムが呼ぶ道具（仕様書 第9.2.9節、ADR-0243）。
 *
 * @remarks 呼ぶ道具と引数が始めから決まっているものに使う。**読むだけの道具（危険度 `read`）に限る**。定義の `tools` の中から選ぶ
 */
export interface StepCall {
  tool: string;
  /** 渡す引数。決まった値だけを書く */
  args?: Record<string, unknown>;
  /** 入力の欄の値を渡す引数（引数の名前 → 入力の欄の名前）。欄が空なら渡さない。それで要る引数が欠ければ、呼ばずに推論に任せる */
  fromInput?: Record<string, string>;
  /** 書けば、条件に合うときだけ呼ぶ（合わなければ、何も記録しない） */
  when?: StepCondition;
}

/** 道具の答えを見て決める条件（仕様書 第9.2.9節）。その道具をまだ呼んでいないか、失敗していれば、合わないとみなす。 */
export interface StepCondition {
  tool: string;
  /** 答えの項目の名前 */
  field: string;
  /** `filled` は 1 件以上ある一覧、`empty` は 0 件の一覧。真偽の値なら、その値と同じとき */
  is: 'filled' | 'empty' | boolean;
}

export interface AgentStep {
  id: string;
  type: 'agent';
  /** 画面に出す短い名前（例: 取得）。省略時はステップ ID（仕様書 第9.2.4節）。 */
  label?: string;
  /**
   * 動いている間に出す言葉（例: 作成中）。ツールを呼んでいない間に「〇〇…」と出す。省略時は `label`（仕様書 第6.2.2.2節、第9.4.2節「作ったスライドの扱い」）。
   */
  activityLabel?: string;
  /** 推論に与える指示。Markdown で記述する。 */
  instruction: string;
  /**
   * この段で使えるツール（仕様書 第9.2.7節）。定義の `tools` の一部。省略時は定義の `tools` のすべて。
   *
   * @remarks **段の区切りを推論の行儀に頼らないため**に宣言する。宣言した段では、それ以外を呼ばせない。
   */
  tools?: string[];
  /**
   * この段で必ず呼ぶツール（仕様書 第9.2.7節）。呼ばずに終えようとしたら、エンジンが一度だけ呼ぶよう促す。
   *
   * @remarks 推論が呼び忘れると業務の目的が欠けるツールに付ける（議事録の知識への登録など）。`tools` の中から選ぶ
   */
  required?: string[];
  /**
   * 何かを調べる段か（仕様書 第9.2.7節）。道具を 1 つも呼ばずに終えようとしたら、エンジンが一度だけ促す。
   * それでも呼ばなければ、何も調べていないことを段の出力に残し、次の段に伝える。
   *
   * @remarks どの道具を呼ぶかが頼みによって変わり、`required` で名指しできない段に付ける。道具の要らない頼みもあるので、呼ばせはしない
   */
  looksUp?: boolean;
  /**
   * 推論に頼む前に、プログラムが呼ぶ道具（仕様書 第9.2.9節）。同時に呼び、答えを推論に渡す。
   *
   * @remarks 推論が道具を選ぶ往復が無くなり、呼び忘れも起きない。ここに書いた道具は、`tools` に無ければ推論には見せない
   */
  calls?: StepCall[];
  /**
   * 段の答え（仕様書 第9.2.9節）。既定の `text` は、推論が文を書いて終わる。
   * `tools` は道具の答えだけを残し、`required` の道具がすべて答えたら、文を書かせずに段を終える。
   *
   * `final` は、次の段（業務の最後の、答えを書くだけの段）の指示も渡し、道具を呼び終えたら、そのまま業務の答えを書かせる。
   * 次の段は、その文を受け取って推論を呼ばない。確認待ちなどで答えが書けなかったときだけ、次の段が書く（第9.2.10節）。
   *
   * @remarks `tools` は、後の段が道具の答えをそのまま読むときに使う。`calls` だけで足りれば、推論を 1 度も呼ばない
   */
  answer?: 'text' | 'tools' | 'final';
  /**
   * `answer: 'tools'` の段で、どれかに合うときだけ推論に頼む（仕様書 第9.2.9節）。合わなければ `fallback` だけを呼んで段を終える。
   *
   * @remarks 読み取る材料（予定など）が無い日に、推論を呼ばないため。`fallback` の答えを見て、もう一度確かめる
   */
  askWhen?: StepCondition[];
  /** `answer: 'tools'` の段で、推論に頼まないとき・推論が必ず呼ぶ道具を呼べなかったときに、プログラムが代わりに呼ぶ道具 */
  fallback?: StepCall[];
  /**
   * 1 本の会話の段（仕様書 第48章、ADR-0149）。会社の接続の道具を使う業務が持つ。
   *
   * @remarks
   * 段の型（往復 4 回まで・承認の前の組み立て）ではなく、相手の道具の説明どおりに 1 本の会話で進め、
   * 見える状態を変える呼び出しの所でだけ止める。`present` は、その承認の画面の 1 行目（どのサイト・接続か）
   */
  conversation?: { present: string; maxRounds?: number };
  /**
   * 点検の観点（拡張機能の `REVIEW.md` の本文。仕様書 第55.13.1節）。あれば、この段の答えを別の AI が点検し、作業の役が直してから段を進める。
   *
   * @remarks 公式の拡張機能だけで効く（第55.13.1節、Q-487）。作業の役には見せない
   */
  review?: string;
  /** 結果が空だった場合の扱い。既定は `continue`。 */
  onEmpty?: 'continue' | 'stop';
  /** 失敗した場合の扱い。既定は `stop`。 */
  onError?: 'stop' | 'continue';
}

/** `approval` ステップ。人の承認を待って中断する。 */
export interface ApprovalStep {
  id: string;
  type: 'approval';
  /** 画面に出す短い名前。省略時は「承認」（仕様書 第9.2.4節）。 */
  label?: string;
  /**
   * 誰が判断するか。既定は `role`（仕様書 第9.2.3節）。
   * `requester` では実行を依頼した本人だけが判断でき、`approverRole` は使わない。
   */
  approver?: 'role' | 'requester';
  /** 承認できるロール。`approver` が `role` のときに使う。 */
  approverRole: string[];
  /** 承認画面に提示する内容の説明。 */
  present: string;
  /** 却下された場合の扱い。既定は `stop`。 */
  onReject?: 'stop' | { restartFrom: string };
  /**
   * 会社の設定が入なら、本人（`requester`）が承認したあとに、同じ段で管理者の承認を加える（仕様書 第9.2.3節）。
   *
   * @remarks 公式・内蔵の業務だけが使う。条件で段を分ける仕組みではない（段の並びは変わらない）
   */
  adminAlsoWhen?: AdminApprovalSetting;
}

/** 管理者の承認を加えるかを決める会社の設定（{@link ApprovalStep.adminAlsoWhen}）。 */
export type AdminApprovalSetting = 'cards.bulkMailAdminApproval' | 'siteUpdates.adminApproval';

export type Step = AgentStep | ApprovalStep;

/** 実行上の上限。いずれかに達したら実行を打ち切る。 */
export interface Limits {
  maxSteps: number;
  maxTokens: number;
  timeoutSec: number;
}

/**
 * 利用者向けのヘルプの補足（仕様書 第9.2.5節）。
 *
 * @remarks
 * 業務のヘルプの大部分は定義の他の項目から自動で作る（第6.10.5節）。
 * ここには定義から読み取れないことだけを書く。
 */
export interface AgentHelp {
  /** 1〜2 文の概要。業務のカードに出す。 */
  summary: string;
  /**
   * できること（仕様書 第6.10.5節、ADR-0220）。使う人の目的の言葉で、1 行に 1 つ、7 つまで。
   *
   * @remarks 概要と実行例で足りる業務には書かない。道具の名前や仕組みは書かない
   */
  can?: string[];
  /** 実行例。押すと入力欄に入る。 */
  examples?: { title: string; input: Record<string, unknown> }[];
  /** 注意点。止まる条件や、できないこと。 */
  notes?: string[];
  faq?: { q: string; a: string }[];
  /** 効果の推計に使う時間（仕様書 第6.7.12節）。クルーが `metadata.m2office-effect` で持つ。公式の業務は `core` の表に置く。 */
  effect?: EffectWork;
  /**
   * 書き手が書いた利用者向けの説明（Markdown。スキルの `HELP.md`。仕様書 第12.12.4節）。
   *
   * @remarks あれば業務の説明の本文にし、「進み方」は出さない
   */
  body?: string;
  /**
   * AI がクルーの中身から書いた使い方（Markdown。仕様書 第6.10.5.2節）。書き手の説明が足りないときだけある。
   *
   * @remarks 書き手の説明の下に、出どころを付けて出す。クルーのファイルには無く、会社ごとの組み立てのときに足す
   */
  aiBody?: string;
}

/** AI がクルーの中身から書いた使い方の記録（導入の記録に持つ。仕様書 第6.10.5.2節）。 */
export interface CrewGuide {
  /** 元にしたクルーの版。いまの版と違えば出さない。 */
  version?: string;
  madeAt?: string;
  /** 使い方（Markdown）。書き手の説明で足りていれば空。 */
  text?: string;
  /** 管理者が出さないことにした。 */
  hidden?: boolean;
}

/** 品質検証用のテストケース（仕様書 第18.2節）。 */
export interface EvalCase {
  name: string;
  input: Record<string, unknown>;
  expect: string;
  /**
   * 見本の応答。ステップ ID ごとの、ツールの呼び出し（仕様書 第12.9.4節）。
   *
   * @remarks
   * LLM の鍵が無い開発環境で、スタブが入力の一致したケースの見本を再生する。
   * 本物の LLM は使わない。定義の一部ではなく、開発と試験のためのもの。
   */
  stub?: Record<string, { name: string; args: Record<string, unknown> }[]>;
  /**
   * 決まった規則での採点（本物の推論に通したときに使う。仕様書 第28.15節「評価を自動で回す」）。
   *
   * @remarks
   * `points` は期待する点の一覧。答えを作った AI とは別の判定の役が、意味で判定する（仕様書 第55.7節）。
   * `avoid` は答えに出てはならない言い回し（形で決まるので規則で見る）。
   * `mention` は「どれか 1 つが答えに出ること」の言葉の組の並び。言い方が違う正しい答えを落とすため、`points` に移していく
   */
  checks?: { points?: string[]; mention?: string[][]; avoid?: string[] };
  /**
   * 判定の役そのものを確かめる見本の答え（仕様書 第55.7節、Q-479）。
   *
   * @remarks `pass` と `fail` はリポジトリの直下からのファイルの道筋。`misses` は不合格のはずの答えが満たさない点の番号（1 から）
   */
  calibration?: { pass: string; fail: string; misses: number[] };
}

/**
 * 同梱している業務エージェントの絵の数（仕様書 第6.7.4.3節）。
 *
 * @remarks
 * `packages/web/public/agents/agent01.png`〜`agent80.png` に対応する（第 0.140.1 版で 25 から 50 に、第 0.458.0 版で 60 に、第 0.618.1 版で 80 に増やした。51〜60 は既存の絵の色違い）。
 * **ここを増やすときは、画像を先に置くこと。** 番号だけ増やすと、絵の出ない業務ができる。
 */
export const AGENT_FACE_COUNT = 80;

/**
 * エージェント定義の本体。
 *
 * @remarks
 * 定義から指定できないものがある（仕様書 第9.2.2節）。
 * モデル階層・ツールの危険度・承認ゲートの省略は基盤側が決め、
 * 定義から上書きできない。
 */
export interface AgentDefinition {
  schemaVersion: 1;
  id: string;
  version: number;
  name: string;
  category: string;
  /** 画面の一覧に出す 1 文（30 字前後にそろえる。仕様書 第9.2節）。秘書が業務を選ぶときも、`routeHint` が無ければこれを読む。 */
  description: string;
  /**
   * 秘書が業務を選ぶとき（取り次ぎと段取り）に、`description` の代わりに読む詳しい説明（仕様書 第9.2節。第 0.538.0 版）。
   *
   * @remarks 画面には出さない。依頼の言い回しの例や、扱わないことを書く。スキルの `when_to_use` もここに入る
   */
  routeHint?: string;
  locale: string;
  /** 権限区画。区画外は `null`（仕様書 第16.3.6節）。 */
  compartment: string | null;
  /**
   * 秘書が取次の候補にしてよいか（仕様書 第10.9.4.1節）。既定は `true`。
   *
   * @remarks
   * `false` にすると、秘書はこの業務を提案しない。メニューからは使える。
   * **秘書が自分で答えられることには使う。** ひと言の照会に本人の確認を求めると、会話にならない。
   */
  secretaryRoute?: boolean;
  /**
   * 外部の AI を使ってよい業務（仕様書 第16.3.7.1節、ADR-0059）。会社の AI の方針が「ローカルを既定」のときだけ意味を持つ。
   *
   * @remarks 会社のデータを読むツールとファイルの欄を持たない業務だけに効く。満たさなければ印は無視してローカル AI で動かす。
   * スキルでは `metadata.m2office-external-ai: true`
   */
  externalAi?: boolean;
  /**
   * 読むだけとして使う会社の接続の道具（仕様書 第54.4.7節）。スキルでは `metadata.m2office-reads`。
   *
   * @remarks 承認の段を置かずに作業の段で使う。会社で危険度が「読む」でなくなったら、この業務は使えない（足りない道具として扱う）
   */
  connectionReads?: string[];
  /**
   * メニューに出すか（仕様書 第12.12.2節）。既定は `true`。スキルの `user-invocable: false` で `false` になる。
   *
   * @remarks `false` の業務は、秘書が取り次いだときだけ使う
   */
  menu?: boolean;
  /**
   * 学ばない業務（仕様書 第12.12.3節 `m2office-private`）。契約書など機密の中身を扱う業務に付ける。
   *
   * @remarks `true` の業務の結果からは、秘書が学ばず（第10.13節）、秘書の答えに結果の要点を添えない（第10.7.3節）
   */
  private?: boolean;
  /** 段の推論の強さ（仕様書 第20.2.2節）。既定は `standard`。スキルの `effort` から決まる。 */
  tier?: 'fast' | 'standard' | 'advanced';
  /**
   * スキルの形式（SKILL.md）から組み立てた業務の、実行のときに使うもの（仕様書 第12.12節）。
   *
   * @remarks
   * `arguments` は指示の `$名前`・`$N` を入力で置き換えるための欄の名前の並び。
   * `files` は本文から参照する補助のファイル（読むだけのツール `skill.read` で開く）
   */
  skill?: { arguments: string[]; files: { path: string; text: string }[] };
  /** 入力フォームを自動生成するための JSON Schema。 */
  inputs: Record<string, unknown>;
  /** 呼び出しを許可するツール。ここにないものは呼べない。 */
  tools: string[];
  /** 参照する知識のまとまり。 */
  knowledge?: { collections: string[] };
  steps: Step[];
  /** 常時プロンプトへ注入される禁止事項。 */
  constraints: string[];
  limits: Limits;
  evals?: EvalCase[];
  /** 利用者向けのヘルプの補足。拡張機能では必須（仕様書 第9.2.5節）。 */
  help?: AgentHelp;
  /**
   * ダッシュボードに出す絵の番号（1〜{@link AGENT_FACE_COUNT}。仕様書 第6.7.4.3節）。
   *
   * @remarks
   * **業務を 1 つ足すたびに、まだ使っていない番号を 1 つ割り当てる。**
   * 省いたときは ID から機械的に決めるため、絵は必ず出るが、
   * 他の業務と重なることがある。公式のカタログでは必ず書く。
   */
  face?: number;
}

/**
 * 業務の入力のうち、ファイルを受け取る欄の名前（仕様書 第10.10.3節）。無ければ `null`。
 *
 * @remarks
 * 公式の業務は `fileId`、スキルの業務は `m2office-inputs` で型を `file` にした欄（名前は「契約書」など）。
 * 秘書に渡したファイルは、この欄に入れる
 */
export function fileInputKey(def: Pick<AgentDefinition, 'inputs'>): string | null {
  const props = ((def.inputs as { properties?: Record<string, { format?: string }> }).properties) ?? {};
  if ('fileId' in props) return 'fileId';
  return Object.entries(props).find(([, p]) => p?.format === 'file')?.[0] ?? null;
}

/**
 * 業務の入力のうち、2 つ目からのファイルをまとめて受け取る欄の名前（仕様書 第10.10.7節）。無ければ `null`。
 *
 * @remarks
 * 採用支援の `moreFileIds`（ほかの応募書類）のように、ファイルの ID を「,」で区切って入れる。この欄を持つ業務には、比べる・まとめる依頼を 1 回で頼める
 */
export function moreFilesInputKey(def: Pick<AgentDefinition, 'inputs'>): string | null {
  const props = ((def.inputs as { properties?: Record<string, unknown> }).properties) ?? {};
  return 'fileId' in props && 'moreFileIds' in props ? 'moreFileIds' : null;
}

/** 秘書に一度に渡せるファイルの数（仕様書 第10.10.2節・第10.10.7節）。 */
export const SECRETARY_FILES_MAX = 5;

/** 秘書への依頼の文の長さの上限（字。仕様書 第10.9.9節）。長い文書はファイルにして渡す。 */
export const SECRETARY_MESSAGE_MAX = 20_000;

/** 依頼の文が長すぎるときの答え（API と秘書の入口で同じ文を返す。仕様書 第10.9.9節）。 */
export const SECRETARY_MESSAGE_TOO_LONG = `依頼の文が長すぎます（${SECRETARY_MESSAGE_MAX.toLocaleString('ja-JP')} 字まで）。長い文書はファイルにして渡してください`;

/**
 * 決まった言い回しで見分ける部分が見る、依頼の文の頭の長さ（字。仕様書 第10.9.9節）。
 * 見分けに使う正規表現の中には、特定の文字が長く続くと時間が文の長さの 2 乗で伸びるものがあるため、頭だけを見る。
 */
export const SECRETARY_COMMAND_CHARS = 2_000;

/**
 * 業務の入力のうち、2 つ目のファイルの欄の名前（契約書チェックの「前の版」など。仕様書 第28.13節）。無ければ `null`。
 *
 * @remarks
 * 秘書に渡したファイルは 1 つ目の欄（{@link fileInputKey}）に入る。2 つ目の欄は、本人が「前の版と比べて」と頼んだときに、
 * 同じ業務に前に渡したファイルで秘書が埋める
 */
export function secondFileInputKey(def: Pick<AgentDefinition, 'inputs'>): string | null {
  const first = fileInputKey(def);
  const props = ((def.inputs as { properties?: Record<string, { format?: string }> }).properties) ?? {};
  return Object.entries(props).find(([k, p]) => k !== first && p?.format === 'file')?.[0] ?? null;
}


/**
 * ダッシュボードの「業務の状態」で、公式の業務をまとめる分野の名前（仕様書 第6.7.4.2.1節、ADR-0061）。
 *
 * @remarks
 * 鍵はエージェント定義の `category`。ここに無い分野の公式の業務は、業務 1 つの囲みで出す。
 * 拡張機能の業務は分野ではなく、その拡張機能でまとめる
 */
export const AGENT_GROUP_LABELS: Readonly<Record<string, string>> = {
  mail: 'メール',
  calendar: '予定',
  meeting: '会議',
  briefing: 'ブリーフ',
  document: '資料',
  knowledge: '知識と調べもの',
  rules: '会社の決まり',
};

/** ダッシュボードの「業務の状態」の 1 つの囲みにまとめる分野（仕様書 第6.7.4.2.1節、ADR-0075）。 */
export interface AgentArea {
  id: string;
  name: string;
  /** 公式の業務の分野（エージェント定義の `category`） */
  categories: readonly string[];
  /** 拡張機能の ID（内蔵の拡張と公式の拡張機能） */
  extensions: readonly string[];
}

/**
 * ダッシュボードで業務をまとめる分野（運営が持つ。第 0.292.0 版）。
 *
 * @remarks
 * オーナーが「いま何が行われているか」を一瞥でつかむための区切り。1 つの囲みに業務を詰め込みすぎない（目安は 6 業務まで）。
 * ここに無い拡張機能（取り込んだスキルなど）の業務は、名前と説明から「調べもの」「資料の作成」に入れ（{@link agentAreaOf}）、
 * どちらでもなければ、これまでどおりその拡張機能の囲み（ADR-0061）
 */
export const AGENT_AREAS: readonly AgentArea[] = [
  { id: 'mail', name: 'メール', categories: ['mail'], extensions: [] },
  { id: 'schedule', name: '予定と会議', categories: ['calendar', 'meeting'], extensions: [] },
  { id: 'briefing', name: 'ブリーフ', categories: ['briefing'], extensions: [] },
  { id: 'documents', name: '資料の作成', categories: ['document'], extensions: [] },
  { id: 'research', name: '調べもの', categories: ['knowledge'], extensions: [LIBRARY_EXTENSION_ID] },
  // 会社の決まりづくり（第63章）。「調べもの」が 6 業務を超えるため、分けて置く
  { id: 'rules', name: '会社の決まり', categories: ['rules'], extensions: [] },
  { id: 'cards', name: '名刺管理', categories: [], extensions: [CARDS_EXTENSION_ID] },
  // お客様との関係（第60章）。名刺・問い合わせ・販売の書類をつなぐ核なので、名刺の次に置く
  { id: 'crm', name: 'お客様', categories: [], extensions: [CRM_EXTENSION_ID] },
  // プロジェクト管理（第62章）。チームの仕事の段取り
  { id: 'projects', name: 'プロジェクト', categories: [], extensions: [PROJECTS_EXTENSION_ID] },
  // 第 0.702.0 版で、サイトのチャットの業務が増えて 6 業務を超えたため、会員とポイントを分けた
  { id: 'customers', name: '問い合わせの記録', categories: [], extensions: [INQUIRIES_EXTENSION_ID] },
  { id: 'members', name: '会員とポイント', categories: [], extensions: [MEMBERS_EXTENSION_ID] },
  { id: 'columns', name: 'コラムの作成', categories: [], extensions: [WEB_COLUMNS_EXTENSION_ID] },
  { id: 'promotion', name: 'お知らせと販促', categories: [], extensions: [ANNOUNCEMENTS_EXTENSION_ID, SITE_UPDATES_EXTENSION_ID, PRINT_DESIGNS_EXTENSION_ID, MEDIA_STUDIO_EXTENSION_ID, SIGNAGE_EXTENSION_ID] },
  { id: 'market', name: 'Webと競合の分析', categories: [], extensions: [WEB_REVIEW_EXTENSION_ID, COMPETITORS_EXTENSION_ID] },
  {
    id: 'admin', name: '契約と総務', categories: [],
    // 契約書チェックは公式の拡張機能（jp.m2office.legal.contract-review）
    extensions: [CONTRACTS_EXTENSION_ID, 'jp.m2office.legal.contract-review', RESERVATIONS_EXTENSION_ID, RECEPTION_EXTENSION_ID, SUBSIDIES_EXTENSION_ID, DECISIONS_EXTENSION_ID],
  },
  // 「契約と総務」が 6 業務になっているため、経費と帳簿は分けて置く
  { id: 'expenses', name: '経費と帳簿', categories: [], extensions: [EXPENSES_EXTENSION_ID, ACCOUNTING_EXTENSION_ID, SOLE_ACCOUNTING_EXTENSION_ID] },
  { id: 'sales', name: '販売の書類と受注', categories: [], extensions: [SALES_DOCS_EXTENSION_ID] },
  { id: 'inventory', name: '在庫管理', categories: [], extensions: [INVENTORY_EXTENSION_ID] },
  { id: 'hr', name: '人事・給与', categories: [], extensions: [HR_EXTENSION_ID] },
];

/** 調べものの業務とみなす言葉（取り込んだスキルの名前と説明から）。 */
const RESEARCH_WORDS = /調べ|調査|リサーチ|尋ね|質問し|論文|文献|検索/;
/** 資料の作成の業務とみなす言葉（名前から）。 */
const DOCUMENT_WORDS = /資料|スライド|文書|表の作成|報告書/;

/**
 * 業務の分野を返す（純粋な関数）。
 *
 * @param extensionId 業務が入っている拡張機能の ID（公式の業務なら `null`）
 * @param def 業務の名前と説明（分野の決まっていない拡張機能の業務を、言葉から「調べもの」「資料の作成」に入れる）
 * @returns 分野の ID（`area:<id>`）と名前。どの分野にも入らなければ `null`
 */
export function agentAreaOf(category: string, extensionId: string | null, def?: { name: string; description: string }): { id: string; name: string } | null {
  const view = (id: string) => { const a = AGENT_AREAS.find((x) => x.id === id)!; return { id: `area:${a.id}`, name: a.name }; };
  const a = AGENT_AREAS.find((x) => (extensionId ? x.extensions.includes(extensionId) : x.categories.includes(category)));
  if (a) return view(a.id);
  if (!extensionId || !def) return null;
  // 名前を先に見る（「スライドの作成」は Web で調べても資料の作成）。名前で決まらなければ説明を見る
  if (RESEARCH_WORDS.test(def.name)) return view('research');
  if (DOCUMENT_WORDS.test(def.name)) return view('documents');
  if (RESEARCH_WORDS.test(def.description)) return view('research');
  return null;
}

/**
 * 秘書が業務を選ぶとき（取り次ぎ・段取り・入力の読み取り）に読む説明（仕様書 第9.2節）。
 * 詳しい手がかり（`routeHint`）があればそれを、無ければ画面と同じ `description` を返す。
 */
export function routeText(def: Pick<AgentDefinition, 'description' | 'routeHint'>): string {
  return def.routeHint?.trim() || def.description;
}
