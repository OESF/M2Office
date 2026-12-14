/**
 * @file 拡張機能の入口（仕様書 第54.5節）。時刻の入口（第54.5.1節）とメールの窓口の入口（第54.5.2節）を読む。
 *
 * `triggers/{鍵}.json` に、決まった時刻に、または窓口のアドレスに届いたメールで、同じ拡張機能のスキルを始めることを書く。
 * 時刻は拡張機能を入れた人の定時実行（第9章）として、メールは送った社内の人の頼みとして動かす。
 * 入口ごとの抜け道は作らず、実行・承認・記録はふつうの業務と同じ。
 */

import type { ScheduleRule } from '@m2office/shared';

/** 1 つの拡張機能に書ける入口の数。 */
export const TRIGGER_LIMIT = 5;

/** 入口に共通の項目。 */
interface TriggerBase {
  /** ファイルの名前（入口の鍵）。 */
  key: string;
  /** 名前（「週の段取り」）。 */
  name: string;
  /** 始める業務（ID は `<拡張機能の ID>:<定義の ID>` に置き換え済み）。 */
  agent: string;
}

/** 時刻の入口（`"kind": "time"`。第54.5.1節）。 */
export interface TimeTrigger extends TriggerBase {
  kind: 'time';
  /** 毎日・毎平日・会社の営業日・毎週（曜日）と時刻（日本時間）。 */
  rule: ScheduleRule;
  /** 渡す頼み（決まった文）。無ければ空の頼みで始める。 */
  request?: string;
}

/** メールの窓口の入口（`"kind": "mail"`。第54.5.2節）。 */
export interface MailTrigger extends TriggerBase {
  kind: 'mail';
  /** 窓口のアドレスの名前（`seikyu@…` の `seikyu`）。会社では管理者が秘書に頼んで変えられる（Q-438）。 */
  address: string;
  /**
   * 社外の人のメールも受けるか（`"external": true`。第54.5.3節）。受けると、受け取りの連絡を承認なしに自動で返す（ADR-0160）。
   * 入れるときの同意の画面に出し、新しい版で増えたら同意をやり直す。書かなければ社内の人だけ。
   */
  external?: boolean;
}

/**
 * Chat の窓口の入口（`"kind": "chat"`。第54.5.4節）。
 *
 * @remarks どのスペースで受けるかは宣言に書かない。管理者が、使いたいスペースで Chat アプリに頼んで結びつける（Q-471）
 */
export interface ChatTrigger extends TriggerBase {
  kind: 'chat';
}

/** 入口（`triggers/{鍵}.json`）。 */
export type TriggerDeclaration = TimeTrigger | MailTrigger | ChatTrigger;

/**
 * 窓口のアドレスの名前の形（英小文字で始まり、英小文字・数字・ハイフンで 2〜30 字）。
 *
 * @remarks `hisho` は秘書のアドレスに取っておく（第53.9節）
 */
export const MAIL_WINDOW_NAME = /^[a-z][a-z0-9-]{1,29}$/;

/** 窓口の名前に使えない名前（秘書のアドレスと、よくある受け口）。 */
export const RESERVED_WINDOW_NAMES: readonly string[] = ['hisho', 'postmaster', 'abuse', 'noreply', 'no-reply', 'mailer-daemon'];

const TRIGGER_KEY = /^[a-z][a-z0-9_-]{0,39}$/;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
/** 渡す頼みの長さの上限。 */
const REQUEST_MAX = 500;

/**
 * 入口のファイル（`triggers/*.json`）を読み、確かめる。
 *
 * @param files パス → 中身（文字）。`triggers/` の下だけを見る
 * @param extensionId 拡張機能の ID（業務の ID の頭）
 * @param agentIds この拡張機能の業務の、頭を付ける前の ID
 * @returns 読めた入口と見つかった問題。問題があれば使ってはならない
 */
export function readTriggers(files: Map<string, string>, extensionId: string, agentIds: readonly string[]): { triggers: TriggerDeclaration[]; problems: string[] } {
  const problems: string[] = [];
  const triggers: TriggerDeclaration[] = [];
  const paths = [...files.keys()].filter((p) => /^triggers\/[^/]+\.json$/.test(p)).sort();
  if (paths.length > TRIGGER_LIMIT) problems.push(`入口は ${TRIGGER_LIMIT} までです（${paths.length} あります）`);
  for (const path of paths) {
    const key = path.slice('triggers/'.length, -'.json'.length);
    const p = (s: string) => problems.push(`${path}: ${s}`);
    if (!TRIGGER_KEY.test(key)) { p('ファイルの名前（入口の鍵）は英小文字で始め、英小文字・数字・下線・ハイフンで書いてください（40 字まで）'); continue; }
    let raw: Record<string, unknown>;
    try {
      const v = JSON.parse(files.get(path) ?? '') as unknown;
      if (!v || typeof v !== 'object' || Array.isArray(v)) { p('JSON のオブジェクトで書いてください'); continue; }
      raw = v as Record<string, unknown>;
    } catch (err) {
      p(`JSON として読めません: ${(err as Error).message}`);
      continue;
    }
    const name = typeof raw['name'] === 'string' ? raw['name'].trim() : '';
    if (!name) p('name（入口の名前）を書いてください');
    // 業務は、書かなければこの拡張機能の業務が 1 つのときだけそれにする
    const named = typeof raw['agent'] === 'string' ? raw['agent'].trim() : '';
    const local = named || (agentIds.length === 1 ? agentIds[0]! : '');
    if (!local) p('agent（始める業務）を書いてください（この拡張機能の業務が 2 つ以上あるため）');
    else if (!agentIds.includes(local)) p(`agent の ${local} は、この拡張機能の業務ではありません（ほかの拡張機能と内蔵の業務は始めません）`);
    const kind = raw['kind'] ?? 'time';
    if (kind === 'mail') {
      const address = typeof raw['address'] === 'string' ? raw['address'].trim().toLowerCase() : '';
      if (!MAIL_WINDOW_NAME.test(address)) { p('address（窓口のアドレスの名前）は英小文字で始め、英小文字・数字・ハイフンで 2〜30 字にしてください（例: seikyu）'); continue; }
      if (RESERVED_WINDOW_NAMES.includes(address)) { p(`address の ${address} は使えません（取っておく名前です）`); continue; }
      if (triggers.some((t) => t.kind === 'mail' && t.address === address)) { p(`address の ${address} は、ほかの入口で使っています`); continue; }
      if (raw['external'] !== undefined && typeof raw['external'] !== 'boolean') { p('external は true か false にしてください'); continue; }
      if (!name || !local || !agentIds.includes(local)) continue;
      triggers.push({ key, name, kind: 'mail', address, agent: `${extensionId}:${local}`, ...(raw['external'] === true ? { external: true } : {}) });
      continue;
    }
    if (kind === 'chat') {
      if (triggers.some((t) => t.kind === 'chat' && t.name === name)) { p(`name の ${name} は、ほかの Chat の窓口で使っています`); continue; }
      if (!name || !local || !agentIds.includes(local)) continue;
      triggers.push({ key, name, kind: 'chat', agent: `${extensionId}:${local}` });
      continue;
    }
    if (kind !== 'time') { p('kind は time（時刻）・mail（メールの窓口）・chat（Chat の窓口）のどれかです'); continue; }
    const when = raw['when'] && typeof raw['when'] === 'object' ? raw['when'] as Record<string, unknown> : null;
    const rule = when ? ruleOf(when, p) : (p('when（いつ始めるか）を書いてください'), null);
    const request = typeof raw['request'] === 'string' ? raw['request'].trim() : '';
    if (request.length > REQUEST_MAX) p(`request は ${REQUEST_MAX} 字までです`);
    if (!name || !rule || !local || !agentIds.includes(local) || request.length > REQUEST_MAX) continue;
    triggers.push({ key, name, kind: 'time', rule, agent: `${extensionId}:${local}`, ...(request ? { request } : {}) });
  }
  return { triggers, problems };
}

/** `when` を定時実行の規則にする（毎日・毎平日・営業日・毎週と時刻）。 */
function ruleOf(w: Record<string, unknown>, p: (s: string) => void): ScheduleRule | null {
  const m = typeof w['time'] === 'string' ? TIME.exec(w['time'].trim()) : null;
  if (!m) { p('when.time は「09:00」の形で書いてください（日本時間）'); return null; }
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  switch (w['every']) {
    case 'daily': return { kind: 'daily', hour, minute };
    case 'weekdays': return { kind: 'weekdays', hour, minute };
    case 'business': return { kind: 'business', hour, minute };
    case 'weekly': {
      const weekday = Number(w['weekday']);
      if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) { p('毎週の入口には weekday（0 が日曜〜6 が土曜）を書きます'); return null; }
      return { kind: 'weekly', weekday, hour, minute };
    }
    default:
      p('when.every は daily・weekdays・business・weekly のどれかです');
      return null;
  }
}
