/**
 * @file 議事録を、お客様の出来事に結ぶときの見分け方（仕様書 第60.18.6節）。
 *
 * 読むのは、会社の知識に登録した議事録（会社のだれでも読めるもの）だけ。会議の予定の相手か、議事録に書かれたアドレスと会社名で、
 * すでにいるお客様に当てる。本文の途中に名前が出ただけでは結ばない（社内の会議で話に出たお客様と、会議の相手を取り違えないため）。
 */

import { meetingTitleKey } from '../meetings/title.js';
import { nameKeyOf } from './match.js';
import type { CrmSourceMinutes } from './sources.js';
import type { StoredAccount, StoredEvent } from './store.js';

/** 会議の予定と議事録の日の、離れてよい日数（会議の次の日に作った議事録も当てる）。 */
const NEAR_DAYS = 3;
/** 会社の名前の鍵が、これより短ければ「様」「社」などが続くときだけ当てる（ふつうの言葉と取り違えないため）。 */
const SHORT_NAME = 3;

const TITLE_DATE = /[（(](?:\d{4}-)?\d{1,2}[-/]\d{1,2}[)）]$/;

/** 題名の終わりに付いた日付（登録の日）を除く。 */
export function minutesTitle(title: string): string {
  let t = title.trim();
  // 1 つずつ外す（「何度も続く」を 1 つの正規表現で探すと、長い文で時間がかかるため）
  for (let m = TITLE_DATE.exec(t); m; m = TITLE_DATE.exec(t)) t = t.slice(0, m.index).trimEnd();
  return t || title.trim();
}

/** 参加者を書いた行（「参加者:」と、その下の箇条書き）。 */
export function participantLines(body: string): string {
  const lines = body.split(/\r?\n/);
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^[\s#*\-・|]*(?:参加者|出席者|出席|参加)/.test(lines[i]!)) continue;
    out.push(lines[i]!);
    for (let j = i + 1; j < Math.min(i + 20, lines.length) && !/^#/.test(lines[j]!) && (lines[j]!.trim() || j === i + 1); j++) out.push(lines[j]!);
  }
  return out.join('\n');
}

/** 決まったことの初めの 1 つ（「決定事項」の下の初めの行。無ければ空）。 */
export function firstDecision(body: string): string {
  const lines = body.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i]!.startsWith('#') || !(lines[i]!.includes('決定') || lines[i]!.includes('決まったこと'))) continue;
    const next = lines.slice(i + 1, i + 20).find((x) => x.trim());
    if (next && !next.startsWith('#')) return next.slice(0, 1000).replace(/^[\s*\-・]+/, '').replaceAll('**', '').trim().slice(0, 200);
  }
  return '';
}

/** 文の中に名前の出てくる会社のお客様。ほかの当たった名前に含まれるだけのものは除く（「見本」と「見本商事」なら「見本商事」）。 */
function namedIn(text: string, accounts: readonly StoredAccount[]): StoredAccount[] {
  const flat = nameKeyOf(text);
  const raw = text.normalize('NFKC');
  const hits = accounts.filter((a) => {
    if (a.kind !== 'company' || !a.nameKey) return false;
    if (a.nameKey.length >= SHORT_NAME) return flat.includes(a.nameKey);
    const name = a.name.normalize('NFKC');
    return ['様', 'さん', '社', '御中'].some((x) => raw.includes(`${name}${x}`));
  });
  return hits.filter((a) => !hits.some((b) => b !== a && b.nameKey !== a.nameKey && b.nameKey.includes(a.nameKey)));
}

/**
 * 議事録の相手のお客様を決める。会議の予定 → 書かれたアドレス → 題名と参加者の会社名の順。
 *
 * @param meetings 許した人の予定から付けた「打ち合わせ」の出来事
 * @param byEmail 本文のアドレスから引いたお客様
 * @returns 相手と、会議の時刻（予定から分かったとき）。分からなければ空
 */
export function matchMinutes(m: CrmSourceMinutes, accounts: readonly StoredAccount[], meetings: readonly StoredEvent[], byEmail: readonly StoredAccount[]): { account: StoredAccount; at: string | null }[] {
  const key = meetingTitleKey(minutesTitle(m.title));
  const at = Date.parse(m.at);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const planned = key
    ? meetings.filter((e) => meetingTitleKey(e.summary) === key && at - Date.parse(e.at) <= NEAR_DAYS * 86_400_000 && Date.parse(e.at) <= at + 86_400_000)
      .sort((x, y) => y.at.localeCompare(x.at))
    : [];
  const seen = new Set<string>();
  const out: { account: StoredAccount; at: string | null }[] = [];
  const put = (a: StoredAccount | undefined, when: string | null) => { if (a && !seen.has(a.id)) { seen.add(a.id); out.push({ account: a, at: when }); } };
  for (const e of planned) if (e.at === planned[0]!.at) put(byId.get(e.accountId), e.at);
  if (out.length) return out;
  for (const a of byEmail) put(a, null);
  if (out.length) return out;
  for (const a of namedIn(`${minutesTitle(m.title)}\n${participantLines(m.body)}`, accounts)) put(a, null);
  return out;
}
