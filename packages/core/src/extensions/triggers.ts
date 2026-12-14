/**
 * @file 拡張機能の入口（仕様書 第54.5節）。時刻（第54.5.1節）・メールの窓口（第54.5.2節）・Chat の窓口（第54.5.4節）・Web のフォーム（第54.5.5節）・外からの呼び出し（第54.5.6節）を読む。
 *
 * `triggers/{鍵}.json` に、決まった時刻に、窓口のアドレスに届いたメールで、結びつけたスペースの頼みで、公開したフォームで、または外のシステムからの呼び出しで、同じ拡張機能のスキルを始めることを書く。
 * 時刻・フォーム・外からの呼び出しは拡張機能を入れた人の業務として、メールと Chat は送った社内の人の頼みとして動かす。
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

/** フォームの項目の種類（1 行の文・長い文・メールアドレス・電話・日付・数・選択肢・同意のチェック）。 */
export const FORM_FIELD_TYPES = ['text', 'textarea', 'email', 'tel', 'date', 'number', 'select', 'consent'] as const;
/** フォームの項目の種類。 */
export type FormFieldType = (typeof FORM_FIELD_TYPES)[number];
/** 1 つのフォームの項目の数の上限。 */
export const FORM_FIELD_LIMIT = 20;
/** 選択肢の数の上限。 */
export const FORM_OPTION_LIMIT = 20;
/** 送った後に出す文の長さの上限。 */
export const FORM_DONE_MAX = 200;

/** フォームの項目 1 つ。 */
export interface FormField {
  /** 鍵（英小文字で始まる）。`name`・`company`・`email`・`phone` は問い合わせの相手に当てる。 */
  key: string;
  /** 見出し（フォームに出す）。同意のチェックでは、同意する文。 */
  label: string;
  type: FormFieldType;
  required: boolean;
  /** 選択肢（`select` だけ）。 */
  options?: string[];
}

/**
 * Web のフォームの入口（`"kind": "form"`。第54.5.5節）。
 *
 * @remarks フォームは M2Office が公開のページとして出す。出すのは社外に出るものなので、管理者が承認して公開するまで出さない（Q-472）
 */
export interface FormTrigger extends TriggerBase {
  kind: 'form';
  fields: FormField[];
  /** 受けたものを問い合わせの記録に残すか。既定は残す（Q-472）。採用の応募など、問い合わせを見る人に見せたくないものは `false`。 */
  inquiry: boolean;
  /** 送った後に出す文。無ければ決まった文。 */
  done?: string;
}

/**
 * 外からの呼び出しの入口（`"kind": "call"`。第54.5.6節）。
 *
 * @remarks 呼ぶ URL は宣言に書かない。管理者が秘書に頼んで、入口ごとに鍵を含む URL を作る（Q-473）
 */
export interface CallTrigger extends TriggerBase {
  kind: 'call';
  /** 業務に渡す決まった頼み。無ければ決まった文。 */
  request?: string;
}

/** 入口（`triggers/{鍵}.json`）。 */
export type TriggerDeclaration = TimeTrigger | MailTrigger | ChatTrigger | FormTrigger | CallTrigger;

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
    if (kind === 'form') {
      if (triggers.some((t) => t.kind === 'form' && t.name === name)) { p(`name の ${name} は、ほかのフォームで使っています`); continue; }
      const fields = formFieldsOf(raw['fields'], p);
      if (raw['inquiry'] !== undefined && typeof raw['inquiry'] !== 'boolean') { p('inquiry は true か false にしてください'); continue; }
      const done = typeof raw['done'] === 'string' ? raw['done'].trim() : '';
      if (raw['done'] !== undefined && typeof raw['done'] !== 'string') { p('done は文字で書いてください'); continue; }
      if (done.length > FORM_DONE_MAX) { p(`done は ${FORM_DONE_MAX} 字までです`); continue; }
      if (!fields || !name || !local || !agentIds.includes(local)) continue;
      triggers.push({ key, name, kind: 'form', agent: `${extensionId}:${local}`, fields, inquiry: raw['inquiry'] !== false, ...(done ? { done } : {}) });
      continue;
    }
    if (kind === 'call') {
      if (triggers.some((t) => t.kind === 'call' && t.name === name)) { p(`name の ${name} は、ほかの外からの呼び出しで使っています`); continue; }
      if (raw['request'] !== undefined && typeof raw['request'] !== 'string') { p('request は文字で書いてください'); continue; }
      const request = typeof raw['request'] === 'string' ? raw['request'].trim() : '';
      if (request.length > REQUEST_MAX) { p(`request は ${REQUEST_MAX} 字までです`); continue; }
      if (!name || !local || !agentIds.includes(local)) continue;
      triggers.push({ key, name, kind: 'call', agent: `${extensionId}:${local}`, ...(request ? { request } : {}) });
      continue;
    }
    if (kind !== 'time') { p('kind は time（時刻）・mail（メールの窓口）・chat（Chat の窓口）・form（Web のフォーム）・call（外からの呼び出し）のどれかです'); continue; }
    const when = raw['when'] && typeof raw['when'] === 'object' ? raw['when'] as Record<string, unknown> : null;
    const rule = when ? ruleOf(when, p) : (p('when（いつ始めるか）を書いてください'), null);
    const request = typeof raw['request'] === 'string' ? raw['request'].trim() : '';
    if (request.length > REQUEST_MAX) p(`request は ${REQUEST_MAX} 字までです`);
    if (!name || !rule || !local || !agentIds.includes(local) || request.length > REQUEST_MAX) continue;
    triggers.push({ key, name, kind: 'time', rule, agent: `${extensionId}:${local}`, ...(request ? { request } : {}) });
  }
  return { triggers, problems };
}

const FIELD_KEY = /^[a-z][a-z0-9_]{0,39}$/;

/** フォームの項目（`fields`）を読む。問題があれば `null`。 */
function formFieldsOf(v: unknown, p: (s: string) => void): FormField[] | null {
  if (!Array.isArray(v) || v.length === 0) { p('fields（フォームの項目）を 1 つ以上書いてください'); return null; }
  if (v.length > FORM_FIELD_LIMIT) { p(`fields は ${FORM_FIELD_LIMIT} までです`); return null; }
  const out: FormField[] = [];
  let ok = true;
  v.forEach((x, i) => {
    const at = `fields[${i}]`;
    if (!x || typeof x !== 'object' || Array.isArray(x)) { p(`${at} はオブジェクトで書いてください`); ok = false; return; }
    const f = x as Record<string, unknown>;
    const key = typeof f['key'] === 'string' ? f['key'].trim() : '';
    const label = typeof f['label'] === 'string' ? f['label'].trim() : '';
    const type = (f['type'] ?? 'text') as FormFieldType;
    if (!FIELD_KEY.test(key)) { p(`${at}.key は英小文字で始め、英小文字・数字・下線で書いてください（40 字まで）`); ok = false; return; }
    if (out.some((o) => o.key === key)) { p(`${at}.key の ${key} は、ほかの項目で使っています`); ok = false; return; }
    if (!label || label.length > 100) { p(`${at}.label（見出し）を 1〜100 字で書いてください`); ok = false; return; }
    if (!FORM_FIELD_TYPES.includes(type)) { p(`${at}.type は ${FORM_FIELD_TYPES.join('・')} のどれかです`); ok = false; return; }
    if (f['required'] !== undefined && typeof f['required'] !== 'boolean') { p(`${at}.required は true か false にしてください`); ok = false; return; }
    const field: FormField = { key, label, type, required: f['required'] === true };
    if (type === 'select') {
      const options = Array.isArray(f['options']) ? f['options'].filter((o): o is string => typeof o === 'string').map((o) => o.trim()).filter(Boolean) : [];
      if (options.length === 0 || options.length > FORM_OPTION_LIMIT || options.some((o) => o.length > 100) || new Set(options).size !== options.length) {
        p(`${at}.options（選択肢）は、重ならない 1〜100 字の文字を 1〜${FORM_OPTION_LIMIT} 個書いてください`); ok = false; return;
      }
      field.options = options;
    }
    out.push(field);
  });
  return ok ? out : null;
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
