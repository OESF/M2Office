/**
 * @file 拡張機能（クルー）が足す会社の決まり（`company-rules/{鍵}.json`。仕様書 第63.19.6節、Q-661）。
 *
 * 書けるのは、問い・条の文・入れる条件・約束の文だけで、プログラムは書けない（不変則 I-7）。読み取って、本体の部品と同じ形に組み立てる。
 *
 * - 足せるのは新しい決まりだけ。本体の決まり（就業規則・ハラスメント・旅費と経費・決裁・情報）と同じ名前は付けられない
 * - 給料・働く時間・休み・処分・解雇は、就業規則に書くことなので、言葉で見つけて断る
 * - お金や義務が生まれる条には約束の文が要る。額は文に直に書けず、会社の答えからだけ入れる
 * - 文の差し込み（`{問い.欄}`）に入れる値が無いとき（「まだ決めていない」など）は、その文を入れない
 */

import type { CompanyRuleField, CompanyRuleOrigin, ExtensionRuleKind } from '@m2office/shared';
import { dayText, timeText, yen, type QuestionDef, type RuleAnswers } from './answers.js';
import { bannedReason, cautionOf, yenIn } from './compose.js';
import type { PartContext, RulePart } from './parts.js';
import { builtinRuleOfTitle } from './recommend.js';

/** 上限。 */
export const EXTENSION_RULE_LIMITS = { files: 5, questions: 10, choices: 12, fields: 6, parts: 30, lines: 15, line: 300, label: 60, reason: 80 } as const;
/** 決まりのファイル。 */
export const COMPANY_RULE_FILE = /^company-rules\/[^/]+\.json$/;

/** 拡張機能が足した決まり 1 つ。 */
export interface ExtensionRule {
  kind: ExtensionRuleKind;
  title: string;
  /** 何のための決まりか（1 行。無ければ空）。 */
  reason: string;
  questions: QuestionDef[];
  parts: RulePart[];
  /** 部品の版を上げたわけ（ID ごと）。 */
  changes: Record<string, string>;
  origin: CompanyRuleOrigin;
}

/** 就業規則に書くこと（給料・働く時間・休み・処分・解雇）。鍵を返す時期のような「辞めたとき」は断らない。 */
const LABOUR = /給料|給与|賃金|時給|日給|月給|賞与|ボーナス|手当(?!て)|退職金|残業|時間外労働|労働時間|勤務時間|働く時間|始業|終業|休憩時間|有給|年休|休暇|休業手当|欠勤|遅刻|休日出勤|(従業員|社員|スタッフ|働く人)[^。]{0,12}休(み|日)|懲戒|減給|降格|出勤停止|処罰|罰する|(人|者|従業員|社員|スタッフ)(は|を|に)[^。]{0,12}処分|解雇|クビ|雇い?止め|辞めさせ|辞めてもら/;
/** お金か、会社の義務が生まれる文。 */
const DUTY = /会社(は|が|の負担)|払う|支払|負担|弁償|補償|賠償|返金|立て替え/;
const ID = /^[a-z][a-zA-Z0-9-]{0,39}$/;
const SLOT = /\{([a-z][a-zA-Z0-9-]*)(?:\.([a-z][a-zA-Z0-9-]*))?\}/g;
const FIELD_TYPES = ['text', 'yen', 'day', 'time', 'number'] as const;

/** 条件 1 つ。`picked` のどれかを選んだ、または `not` のどれも選んでいない（答えていることが要る）。 */
interface Cond { question: string; picked?: string[]; not?: string[] }
/** 条件つきの文。条件が並べば、すべてに当てはまるとき。 */
interface Line { text: string; when: Cond[] }

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Raw : null);
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const strs = (v: unknown): string[] | null => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? v as string[] : null);

/** 問いの答えの読み方（条件と差し込みの両方で使う）。 */
class Answers {
  constructor(private readonly questions: QuestionDef[], private readonly defaults: Map<string, string[]>, private readonly conds: Map<string, Cond[]>) {}

  /** 選んだ答え。決めていない・聞いていない問いは `null`。 */
  picks(a: RuleAnswers, id: string): string[] | null {
    if (!this.meets(a, this.conds.get(id) ?? [])) return null;
    const x = a[id];
    return x?.state === 'answered' ? x.picks : x?.state === 'omakase' ? this.defaults.get(id) ?? null : null;
  }

  meets(a: RuleAnswers, conds: Cond[]): boolean {
    return conds.every((c) => {
      const p = this.picks(a, c.question);
      return !!p && (c.picked ? c.picked.some((x) => p.includes(x)) : !(c.not ?? []).some((x) => p.includes(x)));
    });
  }

  /** 差し込みを値にする。値の無い差し込みが 1 つでもあれば `null`（その文を入れない）。 */
  fill(a: RuleAnswers, text: string): string | null {
    let ok = true;
    const out = text.replace(SLOT, (_m, id: string, field?: string) => {
      const v = this.value(a, id, field);
      if (!v) ok = false;
      return v ?? '';
    });
    return ok ? out : null;
  }

  private value(a: RuleAnswers, id: string, field?: string): string | null {
    const picks = this.picks(a, id);
    const q = this.questions.find((x) => x.id === id);
    if (!picks || !q) return null;
    if (!field) return (q.choices ?? []).filter((c) => picks.includes(c.id)).map((c) => c.label).join('、') || null;
    const f = q.defs?.find((x) => x.id === field);
    const x = a[id]!;
    // 選び直して、いまは出していない欄の古い値を使わない
    if (!f || !((q.fields ?? []).includes(field) || (q.choices ?? []).some((c) => picks.includes(c.id) && c.fields?.includes(field)))) return null;
    if (f.type === 'text') return x.texts[field] || null;
    if (f.type === 'time') return x.texts[field] ? timeText(x.texts[field]) : null;
    const n = x.numbers[field];
    return n === undefined ? null : f.type === 'yen' ? yen(n) : f.type === 'day' ? dayText(n) : `${n} ${f.unit ?? ''}`.trim();
  }

  lines(a: RuleAnswers, lines: Line[]): string[] {
    return lines.filter((l) => this.meets(a, l.when)).map((l) => this.fill(a, l.text)).filter((x): x is string => !!x);
  }
}

/** 1 つのファイルを読む。 */
function readOne(path: string, raw: Raw, extensionId: string, origin: CompanyRuleOrigin): { rule: ExtensionRule | null; problems: string[] } {
  const problems: string[] = [];
  const no = (s: string) => { problems.push(`${path}: ${s}`); };
  const L = EXTENSION_RULE_LIMITS;
  /** 会社の人が読む文を確かめる。 */
  const say = (at: string, v: unknown, max: number, optional = false): string => {
    const s = str(v);
    if (!s) { if (!optional) no(`${at} を書いてください`); return ''; }
    if (s.length > max) no(`${at} は ${max} 字までです`);
    const n = s.normalize('NFKC');
    const labour = LABOUR.exec(n)?.[0];
    if (labour) no(`${at} に「${labour}」があります。給料・働く時間・休み・処分・解雇は就業規則に書くことなので、クルーの決まりには書けません`);
    const banned = bannedReason(s);
    if (banned) no(`${at}: ${banned}`);
    else if (cautionOf(s)) no(`${at} に、もめやすいことがあります。クルーの決まりには書けません`);
    return s;
  };

  const title = say('title（決まりの題名）', raw['title'], L.label);
  const taken = title ? builtinRuleOfTitle(title) : null;
  if (taken) no(`title の「${title}」は、M2Office にある決まり（${taken}）と重なります。クルーが足せるのは、新しい決まりだけです`);
  const reason = say('reason（何のための決まりか）', raw['reason'], L.reason, true);

  // ── 問い ──
  const questions: QuestionDef[] = [];
  const defaults = new Map<string, string[]>();
  const conds = new Map<string, Cond[]>();
  /** 条件を読む。書けるのは、もう出てきた問いだけ（後の問いで、前の問いの有無を決めさせないため）。 */
  const readWhen = (at: string, v: unknown): Cond[] => {
    if (v === undefined) return [];
    return (Array.isArray(v) ? v : [v]).flatMap((x): Cond[] => {
      const o = obj(x);
      const q = questions.find((y) => y.id === o?.['question']);
      const picks = strs(o?.['picked']);
      const not = strs(o?.['not']);
      const ids = picks ?? not;
      if (!q || !ids?.length || (picks && not)) { no(`${at} の when は {"question": "前に書いた問いの id", "picked": ["答えの id"]} か、"not" で書いてください`); return []; }
      const unknown = ids.filter((id) => !q.choices?.some((c) => c.id === id));
      if (unknown.length) { no(`${at} の when: 問い ${q.id} に、答え ${unknown.join('・')} がありません`); return []; }
      return [{ question: q.id, ...(picks ? { picked: picks } : { not: not! }) }];
    });
  };
  const qs = Array.isArray(raw['questions']) ? raw['questions'] : [];
  if (qs.length < 1 || qs.length > L.questions) no(`questions（聞くこと）は 1〜${L.questions} にしてください`);
  for (const [i, v] of qs.slice(0, L.questions).entries()) {
    const o = obj(v) ?? {};
    const id = str(o['id']);
    const at = `questions の ${i + 1} 番目`;
    if (!ID.test(id)) { no(`${at}: id は英小文字で始まる英数字とハイフンで書いてください`); continue; }
    if (questions.some((q) => q.id === id)) { no(`${at}: id の ${id} が重なっています`); continue; }
    const defs: CompanyRuleField[] = [];
    const readFields = (where: string, list: unknown): string[] => {
      if (list === undefined) return [];
      if (!Array.isArray(list) || list.length > L.fields) { no(`${where}: fields は ${L.fields} つまでの並びで書いてください`); return []; }
      return list.flatMap((w): string[] => {
        const f = obj(w) ?? {};
        const fid = str(f['id']);
        const type = FIELD_TYPES.find((t) => t === f['type']);
        if (!ID.test(fid) || defs.some((d) => d.id === fid)) { no(`${where}: 欄の id（${fid || '空'}）が正しくないか、重なっています`); return []; }
        if (!type) { no(`${where}: 欄 ${fid} の type は ${FIELD_TYPES.join('・')} のどれかです`); return []; }
        const num = (k: string) => (Number.isInteger(f[k]) ? { [k]: f[k] as number } : {});
        const unit = str(f['unit']);
        if (type === 'number' && (!unit || unit.length > 10)) no(`${where}: 欄 ${fid} には unit（単位）を 10 字までで書いてください`);
        const placeholder = say(`${where} の欄 ${fid} の placeholder`, f['placeholder'], L.label, true);
        defs.push({ id: fid, label: say(`${where} の欄 ${fid} の label`, f['label'], L.label), type, ...(type === 'number' ? { unit, ...num('min'), ...num('max') } : {}), ...(placeholder ? { placeholder } : {}) });
        return [fid];
      });
    };
    const text = say(`${at} の text`, o['text'], 150);
    const topic = say(`${at} の topic`, o['topic'], L.label);
    const hint = say(`${at} の hint`, o['hint'], 150, true);
    const list = o['choices'] === undefined ? [] : Array.isArray(o['choices']) ? o['choices'] : null;
    if (!list || list.length > L.choices) { no(`${at}: choices は ${L.choices} までの並びで書いてください`); continue; }
    const choices = list.flatMap((w) => {
      const c = obj(w) ?? {};
      const cid = str(c['id']);
      if (!ID.test(cid)) { no(`${at}: 答えの id（${cid || '空'}）が正しくありません`); return []; }
      const fields = readFields(`${at} の答え ${cid}`, c['fields']);
      return [{ id: cid, label: say(`${at} の答え ${cid} の label`, c['label'], L.label), ...(fields.length ? { fields } : {}) }];
    });
    if (new Set(choices.map((c) => c.id)).size !== choices.length) no(`${at}: 答えの id が重なっています`);
    const fields = readFields(at, o['fields']);
    if (choices.length === 0 && fields.length === 0) no(`${at}: choices か fields が要ります`);
    const def = o['default'] === undefined ? null : strs(o['default']);
    if (o['default'] !== undefined && (!def?.length || fields.length > 0 || def.some((d) => !choices.some((c) => c.id === d && !c.fields)) || (o['multiple'] !== true && def.length > 1))) {
      no(`${at}: default（「おまかせ」で選ぶ答え）は、欄の無い答えの id の並びにしてください`);
    } else if (def) defaults.set(id, def);
    const when = readWhen(at, o['when']);
    conds.set(id, when);
    questions.push({
      id, text, topic, choices, multiple: o['multiple'] === true, required: o['required'] === true, own: !def,
      ...(fields.length ? { fields } : {}), ...(defs.length ? { defs } : {}), ...(hint ? { hint } : {}),
    });
  }
  const answers = new Answers(questions, defaults, conds);
  for (const q of questions) if (conds.get(q.id)!.length) q.when = (a) => answers.meets(a, conds.get(q.id)!);

  // ── 直したわけ ──
  const changes: Record<string, string> = {};
  for (const [id, v] of Object.entries(obj(raw['changes']) ?? {})) {
    if (!ID.test(id)) { no(`changes の ${id}: 鍵は英小文字で始まる英数字とハイフンで書いてください`); continue; }
    changes[id] = say(`changes の ${id}`, v, 150);
  }

  // ── 部品 ──
  const parts: RulePart[] = [];
  /** 文の並びを読む。差し込みの問いと欄が、書いてあるとおりに答えられるかも確かめる。 */
  const readLines = (at: string, v: unknown, outer: Cond[]): Line[] => {
    const list = Array.isArray(v) ? v : [];
    if (list.length < 1 || list.length > L.lines) { no(`${at} は 1〜${L.lines} 個の文の並びにしてください`); return []; }
    return list.map((w): Line => {
      const o = typeof w === 'string' ? { text: w } : obj(w) ?? {};
      const text = say(at, o['text'], L.line);
      const when = readWhen(at, (o as Raw)['when']);
      if (yenIn(text.replace(SLOT, '')).length) no(`${at}: 額は文に直に書けません。問いの欄（type が yen）で会社に聞き、{問い.欄} で入れてください`);
      for (const m of text.matchAll(SLOT)) {
        const q = questions.find((x) => x.id === m[1]);
        const holders = m[2] ? (q?.choices ?? []).filter((c) => c.fields?.includes(m[2]!)).map((c) => c.id) : [];
        if (!q || (m[2] && !q.fields?.includes(m[2]) && holders.length === 0)) { no(`${at}: 差し込み ${m[0]} の問いか欄がありません`); continue; }
        if (!m[2] && !q.choices?.length) no(`${at}: 差し込み ${m[0]} の問いには、選ぶ答えがありません。欄の id も書いてください`);
        // 答えによって出る欄は、その答えのときだけ入る文にする（入らない文があることに、書く人が気づけるように）
        if (m[2] && holders.length && !q.fields?.includes(m[2]) && ![...outer, ...when].some((c) => c.question === q.id && c.picked?.every((p) => holders.includes(p)))) {
          no(`${at}: 差し込み ${m[0]} は、答え ${holders.join('・')} を選んだときだけの欄です。when を {"question": "${q.id}", "picked": ${JSON.stringify(holders)}} にしてください`);
        }
      }
      if (/[{}]/.test(text.replace(SLOT, ''))) no(`${at}: 差し込みは {問い} か {問い.欄} の形で書いてください`);
      return { text, when };
    });
  };
  const usesYen = (l: Line) => [...l.text.matchAll(SLOT)].some((m) => m[2] && questions.find((q) => q.id === m[1])?.defs?.find((d) => d.id === m[2])?.type === 'yen');
  const ps = Array.isArray(raw['parts']) ? raw['parts'] : [];
  if (ps.length < 1 || ps.length > L.parts) no(`parts（条）は 1〜${L.parts} にしてください`);
  for (const [i, v] of ps.slice(0, L.parts).entries()) {
    const o = obj(v) ?? {};
    const id = str(o['id']);
    const at = `parts の ${i + 1} 番目${id ? `（${id}）` : ''}`;
    if (!ID.test(id)) { no(`${at}: id は英小文字で始まる英数字とハイフンで書いてください`); continue; }
    if (parts.some((p) => p.id === id)) { no(`${at}: id が重なっています`); continue; }
    const version = o['version'];
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) { no(`${at}: version（部品の版）は 1 からの整数で書いてください`); continue; }
    const heading = say(`${at} の heading`, o['heading'], L.label);
    const when = readWhen(at, o['when']);
    const text = readLines(`${at} の text`, o['text'], when);
    if (typeof o['obligation'] !== 'boolean') no(`${at}: obligation（お金や義務が生まれるか）を true か false で書いてください`);
    else if (!o['obligation'] && text.some((l) => usesYen(l) || DUTY.test(l.text))) no(`${at}: お金か会社の義務が生まれる文なので、obligation を true にし、promise（約束の文）を書いてください`);
    if (o['obligation'] === true && o['promise'] === undefined) no(`${at}: obligation が true の条には、promise（約束の文）が要ります`);
    const promise = o['promise'] === undefined ? [] : readLines(`${at} の promise`, o['promise'], when);
    const why = (Array.isArray(o['changes']) ? o['changes'] : []).flatMap((w) => {
      const c = obj(w) ?? {};
      const ok = Number.isInteger(c['version']) && typeof c['change'] === 'string' && !!changes[c['change']];
      if (!ok) no(`${at} の changes は {"version": 2, "change": "changes に書いた鍵"} の並びにしてください`);
      return ok ? [{ version: c['version'] as number, change: c['change'] as string }] : [];
    });
    for (let n = 2; n <= Math.min(version, 100); n++) if (!why.some((c) => c.version === n)) no(`${at}: 版 ${n} に上げたわけを changes に書いてください（使っている会社に知らせるため）`);
    const body = (c: PartContext) => answers.lines(c.a, text);
    parts.push({
      id, version, doc: 'main', heading, question: when[0]?.question ?? '', obligation: o['obligation'] === true, sources: ['own'], law: '',
      when: (c) => answers.meets(c.a, when) && body(c).length > 0, text: body,
      ...(o['obligation'] === true ? {
        promise: (c) => {
          const told = answers.lines(c.a, promise);
          const shown = new Set(told.flatMap(yenIn));
          // 約束の文が入らないときや、額が出ていないときは、条の文をそのまま並べる（見落としたまま決めないため）
          return told.length ? [...told, ...body(c).filter((l) => yenIn(l).some((n) => !shown.has(n)))] : body(c);
        },
      } : {}),
      ...(why.length ? { changes: why } : {}),
    });
  }
  const key = path.slice('company-rules/'.length, -'.json'.length);
  return { rule: problems.length ? null : { kind: `ext:${extensionId}:${key}`, title, reason, questions, parts, changes, origin }, problems };
}

/**
 * 拡張機能の `company-rules/*.json` を読み、確かめる。
 *
 * @param files パス → 中身（文字）。`company-rules/` の下だけを見る
 * @returns 読めた決まりと、見つかった問題（問題があれば取り込まない）
 */
export function readExtensionRules(files: Map<string, string>, extensionId: string, origin: CompanyRuleOrigin): { rules: ExtensionRule[]; problems: string[] } {
  const paths = [...files.keys()].filter((p) => COMPANY_RULE_FILE.test(p)).sort();
  const problems: string[] = [];
  const rules: ExtensionRule[] = [];
  if (paths.length > EXTENSION_RULE_LIMITS.files) problems.push(`会社の決まりは ${EXTENSION_RULE_LIMITS.files} までです（${paths.length} あります）`);
  for (const path of paths.slice(0, EXTENSION_RULE_LIMITS.files)) {
    if (!/^company-rules\/[a-z][a-z0-9-]{0,39}\.json$/.test(path)) { problems.push(`${path}: ファイルの名前は英小文字・数字・ハイフンで書いてください（40 字まで）`); continue; }
    let raw: Raw | null;
    try {
      raw = obj(JSON.parse(files.get(path) ?? ''));
    } catch (err) {
      problems.push(`${path}: JSON として読めません: ${(err as Error).message}`);
      continue;
    }
    if (!raw) { problems.push(`${path}: JSON のオブジェクトで書いてください`); continue; }
    const r = readOne(path, raw, extensionId, origin);
    problems.push(...r.problems);
    if (r.rule && rules.some((x) => x.title === r.rule!.title)) problems.push(`${path}: title がほかの決まりと重なっています`);
    else if (r.rule) rules.push(r.rule);
  }
  return { rules, problems };
}
