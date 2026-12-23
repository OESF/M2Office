/**
 * @file 答えから会社の決まりの文書を組み立て、確かめる（仕様書 第63.5節・第63.7節・第63.18.3節）。推論は使わない。
 *
 * 部品を選んで並べ、数を埋め、条の番号を付ける。空欄・答えに無い額・「約束になること」に出ていない義務・入れてはいけない文が
 * あれば `problems` に並べ、決められないようにする。
 */

import type {
  AnyCompanyRuleKind, CompanyRuleAddition, CompanyRuleDoc, CompanyRuleDocKind, CompanyRulePartRef, CompanyRulePromise, CompanyRuleTerms,
} from '@m2office/shared';
import { isBuiltinRuleKind } from '@m2office/shared';
import { numbersIn } from '../expenses/rules.js';
import type { RuleAnswers, RuleFacts } from './answers.js';
import type { ExtensionRule } from './extension.js';
import { questionsFor } from './questions.js';
import { partsOf, RULE_SOURCES, titlesOf, type PartContext, type RulePart } from './parts.js';
import { ARTICLE_89, legalProblems, requiredBy89 } from './work-rules/legal.js';
import { filingDoc, needsFiling, opinionDoc } from './work-rules/papers.js';

/** 組み立てに渡すもの。 */
export interface ComposeInput {
  kind: AnyCompanyRuleKind;
  answers: RuleAnswers;
  additions: CompanyRuleAddition[];
  terms: CompanyRuleTerms;
  facts: RuleFacts;
  company: string;
  /** 決めたときの施行日と、決めた日（`YYYY-MM-DD`）。下書きでは渡さない。 */
  decided?: { effectiveFrom: string; on: string };
  /** 前に決めたものを直しているか（届が「変更」になる）。 */
  revising?: boolean;
  /** 部品（テストで差し替える）。 */
  parts?: RulePart[];
}

/** 組み立てた結果。 */
export interface Composed {
  docs: CompanyRuleDoc[];
  promises: CompanyRulePromise[];
  later: string[];
  problems: string[];
  parts: CompanyRulePartRef[];
}

/** 書かれた数と月の形の日付（「2027 年 1 月 1 日」）。 */
export const longDate = (day: string): string => `${day.slice(0, 4)} 年 ${Number(day.slice(5, 7))} 月 ${Number(day.slice(8, 10))} 日`;

/** もめやすいことに触れた文に添える、公的な無料の相談先（第63.11節）。 */
export const PUBLIC_CONSULT = '総合労働相談コーナー・働き方改革推進支援センター・法テラス（どれも公的で、無料で相談できます）';

/** 入れてはいけない文（法律がはっきり禁じていること）。`unless` は、しないと書いた文を見分ける。 */
const BANNED: { re: RegExp; unless?: RegExp; why: string }[] = [
  { re: /罰金|違約金|ペナルティ/, unless: /(取ら|求め|科さ|課さ|決め|設け|徴収し)ない/, why: '働く人が決まりを破ったときの罰金や違約金を前もって決めることは、労働基準法 第16条で禁じられています' },
  { re: /(弁償|賠償).{0,20}[\d〇一二三四五六七八九十百千万]\s*(万|千)?\s*円/, why: '弁償の額を前もって決めることは、労働基準法 第16条で禁じられています' },
  { re: /(給与|給料|賃金|時給|月給).{0,15}(差し引|さし引|天引|控除|から引)/, unless: /(差し引か|さし引か|天引きし|控除し|から引か)ない/, why: '会社の決まりだけで給与から差し引くことは、労働基準法 第24条でできません' },
  { re: /(有給|年休).{0,20}(取れない|取らせない|認めない|与えない|無い|ない)/, unless: /不利/, why: '年次有給休暇を取らせない決まりは、労働基準法 第39条に反します' },
  { re: /(残業代|残業手当|割増).{0,15}(払わない|支払わない|出さない|無し|なし)/, why: '残業代を払わない決まりは、労働基準法 第37条に反します' },
  { re: /(結婚|妊娠|出産).{0,20}(退職|辞め|やめ|解雇)/, unless: /(退職|解雇|辞め|やめ)(させ|し|さ)ない/, why: '結婚や妊娠、出産を理由に辞めさせることは、男女雇用機会均等法 第9条で禁じられています' },
  { re: /(相談|通報|申告).{0,25}(解雇|クビ|減給|降格|処分)/, unless: /(し|さ)ない|行わない/, why: '相談したことを理由にした不利な扱いは、法律で禁じられています' },
];
/** もめやすいこと（第63.11節）。止めずに、わけと相談先を添える。 */
const TOUCHY = /解雇|懲戒|減給|固定残業|みなし残業|定額残業|残業代込み|変形労働|フレックス|裁量労働|競業|同業他社|競合他社/;
/** 就業規則に部品を用意していないもの（第63.18.4節）と、そのわけ。 */
const NOT_MADE: { re: RegExp; why: string }[] = [
  { re: /固定残業|みなし残業|定額残業|残業代込み/, why: '固定の残業代は、何時間分で、いくらかを分けて示し、超えた分を足して払わないと、認められません。' },
  { re: /競業|同業他社|競合他社/, why: '辞めた後の仕事を縛る決まりは、期間や場所、見返りが釣り合わないと、認められません。' },
  { re: /裁量労働/, why: '裁量労働は、使える仕事が決まっていて、協定か決議と、届出が要ります。' },
  { re: /フレックス|1 ?年単位/, why: 'フレックスタイムと 1 年単位の変形労働時間は、この文だけでは使えず、従業員の代表との協定が要ります。' },
];

/** 会社が足す文に、法律がはっきり禁じていることが入っていないか。入っていれば、わけを返す。 */
export function bannedReason(text: string): string | null {
  const s = text.normalize('NFKC');
  // 文ごとに見る（「罰金は取らない。」の後ろの文で見落とさないため）
  for (const line of s.split(/[。\n]/)) {
    const hit = BANNED.find((b) => b.re.test(line) && !(b.unless?.test(line)));
    if (hit) return hit.why;
  }
  return null;
}

/** もめやすいことに触れていれば、添える案内を返す。無ければ空。 */
export function cautionOf(text: string): string {
  const said = text.normalize('NFKC');
  const why = NOT_MADE.find((x) => x.re.test(said))?.why ?? '';
  return why || TOUCHY.test(said) ? `もめやすい決まりです。${why || '書き方と当てはめ方で、認められないことがあります。'}決める前に相談できます: ${PUBLIC_CONSULT}` : '';
}

/** 言い方を置き換える（第63.7節「会社の言い方に合わせる」）。 */
export function applyTerms(text: string, terms: CompanyRuleTerms): string {
  let out = text;
  for (const from of ['従業員', '社長', '会社'] as const) {
    const to = terms[from];
    if (to && to !== from) out = out.split(from).join(to);
  }
  return out;
}

const BLANK = /[＿_]{2,}|undefined|NaN|\[object|（）|「」/;

/** 文書の末尾の表示（第63.11節）。国が作った文書に見せないため、だれが作り、だれが決めたかを書く。 */
function footer(kind: AnyCompanyRuleKind, used: RulePart[], decidedOn: string, custom?: ExtensionRule): string[] {
  if (custom) {
    const { crew, author, version } = custom.origin;
    return [
      `この文書は、クルー「${crew}」（作った人: ${author}、第 ${version} 版）が足した部品を、M2Office が会社の答えで組み立て、会社が中身を確かめて、${longDate(decidedOn)}に決めたもの。国や専門家が作ったものではなく、M2Office の運営が書いた文でもない。`,
      `部品: ${used.map((p) => `${p.id}-${p.version}`).join('、')}`,
    ];
  }
  const ids = [...new Set(used.flatMap((p) => p.sources))].filter((id) => id !== 'own');
  return [
    `この文書は、M2Office の部品を会社の答えで組み立て、会社が中身を確かめて、${longDate(decidedOn)}に決めたもの。国や専門家が作ったものではない。`,
    ...(ids.length ? [`元にした資料: ${ids.map((id) => RULE_SOURCES[id]!.title).join('、')}。文は M2Office の運営が書いた。`] : []),
    `部品の版: ${[...new Set(used.map((p) => `${kind}-${p.version}`))].join('、')}（${used.length} 個）`,
  ];
}

/**
 * 答えから文書を組み立てる。
 *
 * @remarks
 * 「まだ決めていない」は条文にせず `later` に並べる。会社が足した文は、本文のいちばん後ろの条に入れ、約束の一覧に「会社が足した文」として出す。
 * `problems` が空でなければ、呼ぶ側は会社の決まりにしてはいけない
 */
export function composeRule(input: ComposeInput): Composed {
  const { kind, additions, terms, facts } = input;
  const problems: string[] = [];
  const questions = questionsFor(kind, input.answers, facts);
  // 就業規則は、いま聞いている問いの答えだけを使う（短い形では、前にふつうの形で答えた分を条文にしない）。クルーが足した決まりも同じ
  const answers = kind === 'work-rules' || facts.custom ? Object.fromEntries(questions.flatMap((q) => (input.answers[q.id] ? [[q.id, input.answers[q.id]!]] : []))) : input.answers;
  const c: PartContext = { a: answers, facts, company: input.company };
  const later = questions.filter((q) => answers[q.id]?.state === 'undecided').map((q) => q.topic);
  if (questions.some((q) => !answers[q.id])) problems.push('まだ聞いていないことがあります');
  // 相談の窓口は、人を雇う会社に必ず要る。決めないまま方針だけを出さない（法律の下限）
  if (kind === 'harassment' && answers['contact']?.state === 'undecided') {
    problems.push('相談を受ける人を決めてください。相談の窓口は、法律で必ず要ります（迷うときは「おまかせ」にすると社長になります）');
  }

  if (kind === 'work-rules') {
    if (facts.headcount === null || facts.headcount === undefined) problems.push('働いている人の数を入れてください。10 人以上かどうかで、書くことが変わります');
    problems.push(...legalProblems(answers, facts).map((x) => x.message));
  }

  const used = questions.some((q) => !answers[q.id]) && kind === 'work-rules' ? [] : (input.parts ?? partsOf(kind, facts)).filter((p) => p.when?.(c) ?? true);
  if (!isBuiltinRuleKind(kind) && !facts.custom) problems.push('この決まりを足したクルーが入っていません');
  const titles = titlesOf(kind, facts);
  const promises: (CompanyRulePromise & { group?: RulePart['group'] })[] = [];
  const say = (s: string) => applyTerms(s, terms);
  const written = new Map<CompanyRuleDocKind, { heading: string; lines: string[] }[]>();
  for (const p of used) {
    const lines = p.text(c).map(say);
    if (lines.some((l) => BLANK.test(l))) problems.push(`空欄が残っています（${say(p.heading)}）`);
    // クルーの文に、会社の答えが差し込まれた後の形でも確かめる
    const banned = facts.custom ? bannedReason(lines.join('\n')) : null;
    if (banned) problems.push(`入れられない文があります（${say(p.heading)}）: ${banned}`);
    const list = written.get(p.doc) ?? [];
    list.push({ heading: say(p.heading), lines });
    written.set(p.doc, list);
    const own = (p.promise?.(c) ?? []).map(say).filter(Boolean);
    const law = (p.lawPromise?.(c) ?? []).map(say).filter(Boolean);
    const told = [...own, ...law];
    if (p.obligation && told.length === 0) problems.push(`約束の一覧に出ていない条があります（${say(p.heading)}）`);
    // 条文の額は、約束の一覧にも必ず出す（見落としたまま決めないため）
    const shown = new Set(told.flatMap(numbersIn));
    const missing = yenIn(lines.join('\n')).filter((n) => !shown.has(n));
    if (missing.length) problems.push(`約束の一覧に出ていない額があります（${say(p.heading)}）`);
    promises.push(...own.map((text) => ({ text, added: false, ...(p.group ? { group: p.group } : {}) })), ...law.map((text) => ({ text, added: false, law: true })));
  }
  for (const a of additions) {
    const why = bannedReason(`${a.heading}。${a.text}`);
    if (why) problems.push(`入れられない文があります（${a.heading}）: ${why}`);
    promises.push({ text: a.text, added: true });
  }

  // 法律で必ず書くこと（労働基準法 第89条第1号〜第3号）が、そろっているか
  if (kind === 'work-rules' && used.length) {
    const covered = new Set(used.filter((p) => p.doc === 'main').flatMap((p) => p.covers ?? []));
    problems.push(...requiredBy89(answers).filter((k) => !covered.has(k)).map((k) => `法律で必ず書くことがありません（${ARTICLE_89[k].label}。労働基準法 第89条${ARTICLE_89[k].no}）`));
  }

  // 答えに無い額が、条文に入っていないか
  const known = new Set(Object.values(answers).flatMap((a) => Object.values(a.numbers)));
  const main = written.get('main') ?? [];
  if (main.flatMap((m) => m.lines).flatMap(yenIn).some((n) => !known.has(n))) problems.push('答えに無い額が条文に入っています');

  const articles = (list: { heading: string; lines: string[] }[], more: string[]) => {
    const body = list.map((x, i) => `第${i + 1}条（${x.heading}）\n${x.lines.join('\n')}`);
    if (input.decided) body.push(`附則\nこの決まりは、${longDate(input.decided.effectiveFrom)}から使う。`, ...more);
    return body.join('\n\n');
  };
  const about = (doc: CompanyRuleDocKind) => (input.decided ? [`## この文書について\n${footer(kind, kind === 'work-rules' ? used.filter((p) => p.doc === doc) : used, input.decided.on, facts.custom).join('\n')}`] : []);
  const docs: CompanyRuleDoc[] = [{
    kind: 'main', title: titles.main!, body: articles([...main, ...additions.map((a) => ({ heading: a.heading, lines: a.text.split('\n') }))], about('main')),
  }];
  const childcare = written.get('childcare');
  if (childcare) docs.push({ kind: 'childcare', title: titles.childcare!, body: articles(childcare, about('childcare')) });
  for (const doc of ['poster', 'guide', 'leak', 'privacy'] as const) {
    const title = titles[doc];
    const list = written.get(doc);
    if (title && list?.length) {
      docs.push({ kind: doc, title, body: list.map((x) => `${x.heading ? `## ${x.heading}\n` : ''}${x.lines.join('\n')}`).join('\n\n') });
    }
  }
  if (kind === 'work-rules' && needsFiling(facts)) {
    docs.push(opinionDoc(titles.opinion!, input.company), filingDoc(titles.filing!, input.revising ?? false));
  }
  return { docs, promises: inOrder(promises), later, problems: [...new Set(problems)], parts: used.map((p) => ({ id: p.id, version: p.version })) };
}

const GROUPS = ['money', 'leave', 'time', 'leaving', 'discipline'];
/** 約束を、お金・休み・時間・辞めるとき・処分の順に並べる（まとまりの無い決まりは、条の順のまま）。会社が足した文は後ろに置く。 */
function inOrder(promises: (CompanyRulePromise & { group?: string })[]): CompanyRulePromise[] {
  const at = (p: { group?: string }) => (p.group ? GROUPS.indexOf(p.group) : GROUPS.length);
  return promises.map((p, i) => ({ p, i })).sort((x, y) => at(x.p) - at(y.p) || x.i - y.i).map(({ p: { group: _group, ...p } }) => p);
}

/**
 * 文の中の円の額。
 *
 * @remarks 「,」や空白が長く続く文でも時間がかからないように、正規表現で前から探さず、「円」から前へたどる
 */
export function yenIn(text: string): number[] {
  const s = text.normalize('NFKC');
  const out: number[] = [];
  for (let at = s.indexOf('円'); at >= 0; at = s.indexOf('円', at + 1)) {
    let end = at;
    while (end > 0 && /\s/.test(s[end - 1]!)) end--;
    let start = end;
    while (start > 0 && /[\d,]/.test(s[start - 1]!)) start--;
    const digits = s.slice(start, end).replace(/,/g, '');
    if (digits) out.push(Number(digits));
  }
  return out.filter((n) => Number.isFinite(n));
}

/** 決めたことで変わったこと（第63.9節）。決めた直後の画面に 1 行ずつ示す。 */
export function ruleEffects(kind: AnyCompanyRuleKind, opts: { expenses: boolean; hr?: boolean }): string[] {
  const any = '秘書と社内ナレッジ Q&A が、この決まりの条まで示して答えます';
  if (kind === 'expense') return [any, ...(opts.expenses ? ['経費を入れたときに、この決まりと照らし合わせます'] : [])];
  if (kind === 'work-rules') {
    return [any, '「有給休暇は何日ありますか」「辞めるときはいつまでに言えばよいですか」と聞くと、秘書が答えます',
      ...(opts.hr ? ['人事・給与の設定と違うところがあれば、人事・給与の設定の画面に案を出します。入れるかは、そこで選べます'] : [])];
  }
  if (kind === 'approval') return [any, '「これはだれが決めるの？」と聞くと、秘書が決める人を教えます。M2Office の承認の設定は変わりません'];
  if (kind === 'information') return [any, '「この名簿を AI に入れていい？」「パソコンを無くした」と秘書に話すと、この決まりで答えます', '「個人情報の取扱いについて」は、会社のサイトや店に載せてください。M2Office は自動で載せません'];
  if (kind !== 'harassment') return [any];
  return [any, '「お客様に怒鳴られて困っている」と秘書に話すと、相談の窓口と動き方を示します'];
}
