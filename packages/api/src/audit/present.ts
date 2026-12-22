/**
 * @file 監査ログを、管理者が読める言葉にする（仕様書 第6.6.8.1節）。誰が（人の名前・指示した人）、何をしたか（業務の言葉）、何に対して（名前）。
 *
 * 記録そのものは書き換えない。見せるときに言葉を足すだけで、記録の名前と値も並べて返す。
 * 引けない名前は推測で作らず、記録の値のまま出す。
 */

import { agentDisplayName, auditActionLabel, type AuditEvent } from '@m2office/shared';
import { csvText, MACHINE_ADMIN_ACTOR } from '@m2office/core';

/** 操作の種類（絞り込みの単位）。`prefixes` のどれかで始まる操作が当たる。 */
export const AUDIT_CATEGORIES: { id: string; label: string; prefixes: string[] }[] = [
  { id: 'login', label: 'ログイン', prefixes: ['auth.'] },
  { id: 'security', label: 'セキュリティ', prefixes: ['security.'] },
  { id: 'approval', label: '承認', prefixes: ['approval.'] },
  { id: 'run', label: '業務の実行', prefixes: ['job.', 'run.', 'tool.'] },
  { id: 'secretary', label: '秘書', prefixes: ['secretary.'] },
  { id: 'connection', label: '接続', prefixes: ['connection.'] },
  { id: 'extension', label: 'クルーと拡張機能', prefixes: ['extension.'] },
  { id: 'users', label: 'ユーザーと権限', prefixes: ['user.', 'group.', 'compartment.'] },
  { id: 'settings', label: '設定', prefixes: ['settings.', 'me.', 'onboarding.'] },
  { id: 'knowledge', label: '知識と記憶', prefixes: ['knowledge.', 'company_rule.', 'memory.', 'conversation.'] },
  { id: 'schedule', label: '定時実行', prefixes: ['schedule.'] },
  { id: 'cards', label: '名刺', prefixes: ['card.', 'contact.'] },
  { id: 'notices', label: '社内のお知らせ', prefixes: ['notice.'] },
  { id: 'inventory', label: '在庫', prefixes: ['inventory.'] },
  { id: 'hr', label: '人事・給与', prefixes: ['hr.'] },
  { id: 'signage', label: 'サイネージ', prefixes: ['signage.'] },
  { id: 'export', label: '書き出し', prefixes: ['report.'] },
];

/** 仕組みの名前（主体が `system` のとき）。 */
const SYSTEM_LABELS: Record<string, string> = {
  'security-watch': '不正の兆しの見張り',
  'session-check': 'ログインの確かめ',
  scheduler: '定時実行',
  engine: '業務の実行',
  learning: '秘書の学習',
  notifier: '通知',
  retention: 'データの保持期間の処理',
  revocation: '許可の取り消しの後始末',
  connection: '接続の見張り',
  conductor: '秘書の指揮',
  proactive: '秘書の先回り',
  worker: '業務の実行',
  onboarding: 'はじめの設定の案内',
  notify: '通知',
  cards: '名刺の読み取り',
};

/** 秘書の応答の層などの記録の値（`secretary.chat` の `full` など）。 */
const SECRETARY_TARGETS: Record<string, string> = { stock: '在庫の数', low: '残りわずかの品目', settings: '朝のブリーフの中身', create: 'お知らせを出す', withdraw: 'お知らせの取り下げ', list: 'お知らせの一覧', add: 'アプリの一覧に入れる', remove: 'アプリの一覧から削除', hide: 'Google のサービスを出さない', show: 'Google のサービスを出す', done: 'お知らせを済んだにする', ask: '聞き返し', full: '会話', direct: '定型の照会', light: '取次', start: '音声の始まり', end: '音声の終わり' };

/** 見せるための名前を引く口。引けなければ `undefined`（記録の値のまま出す）。 */
export interface AuditNames {
  user(id: string): string | undefined;
  agent(id: string): string | undefined;
  connection(id: string): string | undefined;
  group(id: string): string | undefined;
  compartment(id: string): string | undefined;
  /** 実行の業務の名前と依頼した人の ID。 */
  run(id: string): { agentName: string; requestedBy: string } | undefined;
}

/** 画面と CSV に出す 1 行。記録の名前と値も並べる。 */
export interface AuditRow {
  id: string;
  occurredAt: string;
  who: string;
  what: string;
  target: string;
  category: string;
  action: string;
  actor: string;
  targetRaw: string;
  detail: Record<string, unknown>;
  /** 記録の値そのもの（API を読む側が突き合わせに使う）。 */
  actorType: AuditEvent['actorType'];
  actorId: string;
  targetType: string;
  targetId: string;
}

/** 操作が属する種類。どれにも当たらなければ「その他」。 */
export function categoryOf(action: string): string {
  return AUDIT_CATEGORIES.find((c) => c.prefixes.some((p) => action.startsWith(p)))?.label ?? 'その他';
}

/**
 * 監査ログ 1 件を、誰が・何をしたか・何に対してに直す（仕様書 第6.6.8.1節）。
 *
 * @remarks 秘書と業務が行ったものは、指示した人を添える（第16.6節「本人を主体として記録する」）
 */
export function presentAudit(e: AuditEvent, names: AuditNames): AuditRow {
  const person = (id: string) => names.user(id) ?? id;
  const runId = typeof e.detail?.['runId'] === 'string' ? e.detail['runId'] : null;
  const run = runId ? names.run(runId) : undefined;
  const who = e.actorType === 'user' && e.actorId === MACHINE_ADMIN_ACTOR ? 'サーバーの管理者'
    : e.actorType === 'user' ? person(e.actorId)
    : e.actorType === 'secretary' ? `秘書（${person(e.actorId)}さんの依頼）`
    : e.actorType === 'agent' ? `業務「${names.agent(e.actorId) ?? run?.agentName ?? agentDisplayName(null, e.actorId)}」${run ? `（${person(run.requestedBy)}さんの依頼）` : ''}`
    : e.actorType === 'api_client' ? (e.actorId.startsWith('app:') ? person(e.actorId) : `外部アプリ（${e.actorId}）`)
    // 運営の操作（`ops:<運営者>`）。運営者のメールアドレスが記録にあれば添える
    : e.actorId.startsWith('ops:') ? `運営${typeof e.detail?.['operator'] === 'string' ? `（${e.detail['operator']}）` : ''}`
    : `システム（${SYSTEM_LABELS[e.actorId] ?? e.actorId}）`;
  return {
    id: e.id, occurredAt: e.occurredAt, who, what: whatOf(e), target: targetOf(e, names), category: categoryOf(e.action),
    action: e.action, actor: `${e.actorType}: ${e.actorId}`, targetRaw: `${e.targetType}: ${e.targetId}`, detail: e.detail ?? {},
    actorType: e.actorType, actorId: e.actorId, targetType: e.targetType, targetId: e.targetId,
  };
}

/** 何をしたか（共通の言葉。承認は承認か却下かまで言う）。 */
const whatOf = (e: AuditEvent): string => auditActionLabel(e);

/** 何に対してか。分かるものは名前にする。 */
function targetOf(e: AuditEvent, names: AuditNames): string {
  const id = e.targetId;
  switch (e.targetType) {
    case 'user': return names.user(id) ?? id;
    case 'run': {
      const r = names.run(id);
      return r ? `業務「${r.agentName}」の実行` : `実行 ${id.slice(0, 8)}`;
    }
    case 'agent': return names.agent(id) ? `業務「${names.agent(id)}」` : id;
    case 'approval': {
      // 承認の記録は、どの業務の承認かを添える
      const runId = typeof e.detail?.['runId'] === 'string' ? e.detail['runId'] : '';
      const r = runId ? names.run(runId) : undefined;
      return r ? `業務「${r.agentName}」の承認` : `承認 ${id.slice(0, 8)}`;
    }
    case 'connection': return names.connection(id) ? `接続「${names.connection(id)}」` : id;
    // 外部のアプリは、記録に添えた名前（会社が付けた名前）で出す
    case 'external_app': return typeof e.detail?.['name'] === 'string' ? `外部のアプリ「${e.detail['name']}」` : `外部のアプリ ${id.slice(0, 8)}`;
    case 'group': return names.group(id) ? `グループ「${names.group(id)}」` : id;
    case 'compartment': return names.compartment(id) ? `区画「${names.compartment(id)}」` : id;
    // 従業員の名前は監査ログの画面に出さない（人事区画の外の管理者も見るため）。台帳の ID の頭だけ
    case 'hr_employee': return `従業員 ${id.slice(0, 8)}`;
    // コラムの題名は出さない（テーマは記録の詳細にある）
    case 'web_column': return id.startsWith('col-') ? `コラム ${id.slice(4, 12)}` : 'コラムの作成の設定';
    // 問い合わせはお客様の名前を出さない。ID の頭だけ
    case 'announcement': return `お知らせ ${id.slice(4, 12)}`;
    case 'site_edit': return `サイトの直し ${id.slice(4, 12)}`;
    // 契約は相手の名前を出さない。ID の頭だけ
    case 'contract': return id === 'storage' ? '契約書の置き場' : `契約 ${id.slice(4, 12)}`;
    case 'print-design': return `販促物 ${id.slice(4, 12)}`;
    case 'canva': return '本人の Canva';
    case 'member': return id === 'settings' ? '会員とポイントの設定' : id.startsWith('mrw-') ? `特典 ${id.slice(4, 12)}` : `会員 ${id.slice(4, 12)}`;
    // 相談の中身（お題）は監査に出さない（第43.14節）
    case 'decision': return `意思決定支援の相談 ${id.slice(4, 12)}`;
    case 'subsidy': return id === 'search' ? '補助金・助成金の調べもの' : id === 'settings' ? '補助金・助成金の設定' : `補助金・助成金の候補 ${id.slice(4, 12)}`;
    case 'reservation': return id.startsWith('rsi-') ? `予約できるもの ${id.slice(4, 12)}` : `予約 ${id.slice(4, 12)}`;
    case 'web_review': return 'Webの分析';
    // 資料の題名・送り主・件名は監査に出さない（第44.10節）
    case 'library_item': return `資料 ${id.slice(4, 12)}`;
    case 'library_mail': return 'メールの添付の取り込み';
    case 'library_okf': return '資料の OKF での書き出し';
    case 'competitor': return id === 'settings' ? '競合の分析の設定' : id === 'map-key' ? '競合の分析の地図の鍵' : id === 'discover' ? '競合の分析（探す）' : id === 'all' ? '競合の分析（見回り）' : `競合の分析 ${id.slice(4, 12)}`;
    case 'inquiry': return id === 'mailbox' ? '問い合わせの窓口のアカウント' : id === 'line' ? '問い合わせの LINE 公式アカウント' : `問い合わせ ${id.slice(4, 12)}`;
    case 'tool': {
      // 会社の接続のツール（`slack.slack_send_message`）は接続の名前を添える
      const [head, ...rest] = id.split('.');
      const conn = head ? names.connection(head) : undefined;
      return conn && rest.length > 0 ? `${conn} のツール ${rest.join('.')}` : `ツール ${id}`;
    }
    case 'job': {
      // 依頼の記録は、根拠に業務の ID を持つ
      const agentId = typeof e.detail?.['agentId'] === 'string' ? e.detail['agentId'] : '';
      return agentId ? `業務「${names.agent(agentId) ?? agentId}」` : `依頼 ${id.slice(0, 8)}`;
    }
    // 秘書の記録の対象は、取り次いだ業務か、起こした実行か、応答の層
    case 'secretary': return names.agent(id) ? `業務「${names.agent(id)}」` : names.run(id) ? `業務「${names.run(id)!.agentName}」の実行` : (SECRETARY_TARGETS[id] ?? id);
    case 'session': return 'ログイン中の端末';
    case 'tenant': case 'tenant_settings': return '会社の設定';
    case 'user_settings': return '個人設定';
    case 'audit': return '監査ログ';
    case 'conversation': return '会話ログ';
    // 名刺の相手の名前は出さない。自分だけの名刺の相手を、管理者に知らせないため（第27.7節）
    case 'contact': case 'card': case 'card_batch': return '名刺';
    // お知らせは題名を添える（社内に出したものなので、管理者に見せてよい）
    case 'notice': return typeof e.detail?.['title'] === 'string' ? `お知らせ「${e.detail['title']}」` : 'お知らせ';
    default: return id ? `${id}` : '—';
  }
}

/** CSV の 1 項目。区切り・引用・改行を含む値を囲む。 */
function cell(v: string): string {
  // 表計算で式として動かないようにし、電話番号などを数や式に読み替えさせない（記録の名前や詳細に、利用者が書いた文字が入るため）
  const s = csvText(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * 監査ログを CSV にする（Excel で開けるよう BOM 付き）。列は日時・誰が・何をしたか・何に対して・種類・記録の名前・記録の値・詳細。
 */
export function auditCsv(rows: AuditRow[], timeZone = 'Asia/Tokyo'): string {
  const head = ['日時', '誰が', '何をしたか', '何に対して', '種類', '記録の名前', '記録の主体', '記録の対象', '詳細'];
  const fmt = new Intl.DateTimeFormat('ja-JP', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  const lines = rows.map((r) => [
    fmt.format(new Date(r.occurredAt)), r.who, r.what, r.target, r.category, r.action, r.actor, r.targetRaw, JSON.stringify(r.detail),
  ].map(cell).join(','));
  return `﻿${[head.join(','), ...lines].join('\r\n')}\r\n`;
}
