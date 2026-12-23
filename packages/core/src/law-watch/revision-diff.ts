/**
 * @file 法令の改正の前と後を比べ、変わった条だけを抜き出す（仕様書 第59.12.2節）。AI を使わない決まったプログラム。
 *
 * 本文は e-Gov 法令 API の XML。租税特別措置法は 1 回で 14 MB あるので、木に組み立てず、`indexOf` で前から 1 回なめる
 * （マスター管理のサーバーは小さなメモリで動く。仕様書 第10.9.9節の書き方も守る）。
 */

import type { LawArticleChange } from '@m2office/shared';
import { decodeEntities } from '../competitors/html.js';
import type { LawRevision } from './feeds.js';

/** 1 つの改正で AI に読ませる文字の上限。毎年の税制改正でも収まる大きさ。超えた分は「全部は読めなかった」として人に残す。 */
export const LAW_TRIAGE_CHARS = 600_000;
/** 1 つの改正で比べる版の数の上限（改正は、法令ごと・施行日ごとに版が分かれる）。 */
const REVISIONS_MAX = 60;

/** 変わった条と、その前後の文。 */
export interface ArticleDiff extends LawArticleChange {
  before: string;
  after: string;
}

/** 法令の本文の住所（版の番号で取る）。 */
export const lawTextUrl = (revisionId: string): string => `https://laws.e-gov.go.jp/api/2/law_data/${encodeURIComponent(revisionId)}?response_format=xml`;

/** 開きの札の、属性の値。 */
const attr = (tag: string, name: string): string => {
  const at = tag.indexOf(` ${name}="`);
  if (at < 0) return '';
  const from = at + name.length + 3;
  return tag.slice(from, tag.indexOf('"', from));
};

/** 札を除いた文。空白は詰める。 */
function plain(xml: string): string {
  let out = '';
  let pos = 0;
  while (pos < xml.length) {
    const lt = xml.indexOf('<', pos);
    if (lt < 0) { out += xml.slice(pos); break; }
    out += xml.slice(pos, lt);
    const gt = xml.indexOf('>', lt);
    if (gt < 0) break;
    pos = gt + 1;
  }
  return decodeEntities(out).replace(/\s+/g, ' ').trim();
}

/** 条の番号（`32_2`）を「第32条の2」にする。まとめて削られた条（`5:7`）は「第5条から第7条まで」。 */
export function articleName(num: string): string {
  const one = (n: string) => { const [a, ...rest] = n.split('_'); return `第${a}条${rest.map((x) => `の${x}`).join('')}`; };
  const [a, b] = num.split(':');
  return b ? `${one(a!)}から${one(b)}まで` : one(a!);
}

/**
 * 本文を、条・別表・附則ごとに分ける。
 *
 * @returns 呼び方 → 文。附則は、改正した法律ごとに 1 つ（経過措置はここに書かれる）
 * @throws 法令の本文でないとき（読めなかったことにするため）
 */
export function lawParts(xml: string): Map<string, string> {
  const out = new Map<string, string>();
  const put = (name: string, text: string) => {
    let key = name;
    for (let i = 2; out.has(key); i += 1) key = `${name}（${i}）`;
    if (text) out.set(key, text);
  };
  /** `<Tag …>` から `</Tag>` までを順に取り出す（同じ名前の入れ子は、法令の XML に無い）。 */
  const each = (from: number, to: number, tag: string, fn: (open: string, body: string) => void) => {
    let pos = from;
    for (;;) {
      let at = xml.indexOf(`<${tag}`, pos);
      while (at >= 0 && at < to && !/[\s>]/.test(xml[at + tag.length + 1] ?? '')) at = xml.indexOf(`<${tag}`, at + 1);
      if (at < 0 || at >= to) return;
      const gt = xml.indexOf('>', at);
      const end = xml.indexOf(`</${tag}>`, gt);
      if (gt < 0 || end < 0) return;
      fn(xml.slice(at, gt + 1), xml.slice(gt + 1, end));
      pos = end + tag.length + 3;
    }
  };
  const start = xml.indexOf('<MainProvision');
  const stop = xml.indexOf('</MainProvision>', start);
  if (start < 0 || stop < 0) throw new Error('法令の本文がありません');
  each(start, stop, 'Article', (open, body) => put(articleName(attr(open, 'Num')), plain(body)));
  // 条の無い短い法令
  if (out.size === 0) put('本則', plain(xml.slice(start, stop)));
  each(stop, xml.length, 'SupplProvision', (open, body) => put(attr(open, 'AmendLawNum') ? `附則（${attr(open, 'AmendLawNum')}）` : '附則', plain(body)));
  for (const tag of ['AppdxTable', 'AppdxNote', 'AppdxStyle', 'AppdxFormat', 'Appdx']) {
    each(stop, xml.length, tag, (_open, body) => {
      const t = body.indexOf(`<${tag}Title`);
      const title = t < 0 ? '' : plain(body.slice(body.indexOf('>', t) + 1, body.indexOf(`</${tag}Title>`, t)));
      put(title || '別表・様式', plain(body));
    });
  }
  return out;
}

/** 前と後の本文を比べ、変わった条を後の並び順で返す（削られた条は終わり）。 */
export function diffLaw(law: string, before: Map<string, string>, after: Map<string, string>): ArticleDiff[] {
  const out: ArticleDiff[] = [];
  for (const [article, text] of after) {
    const old = before.get(article);
    if (old === text) continue;
    out.push({ law, article, change: old === undefined ? 'new' : 'changed', before: old ?? '', after: text });
  }
  for (const [article, old] of before) if (!after.has(article)) out.push({ law, article, change: 'deleted', before: old, after: '' });
  return out;
}

/** これより長い条は、文ごとに比べて、変わった文だけを渡す。 */
const LONG_ARTICLE = 1_500;

/** 文ごとに分ける（「。」を残す）。 */
const sentences = (text: string): string[] => text.split(/(?<=。)/).map((x) => x.trim()).filter(Boolean);

/** `from` にだけある文を、前後の並びのまま取り出す。続いていない所には「…」を入れる。 */
function onlyIn(from: string[], other: string[]): string {
  const have = new Map<string, number>();
  for (const x of other) have.set(x, (have.get(x) ?? 0) + 1);
  const out: string[] = [];
  let skipped = false;
  for (const x of from) {
    const n = have.get(x) ?? 0;
    if (n > 0) { have.set(x, n - 1); skipped = true; continue; }
    if (skipped) out.push('…');
    out.push(x);
    skipped = false;
  }
  return out.join('') || '（無し）';
}

/**
 * 変わった条を、AI に渡す文にする。長い条は、変わった文だけを前と後で並べる（変わっていない文を省いたことは書く）。
 */
export function diffText(d: ArticleDiff): string {
  const head = `■ ${d.law} ${d.article}（${d.change === 'new' ? '新しい' : d.change === 'deleted' ? '削られた' : '変わった'}）`;
  if (d.change === 'new') return `${head}\n${d.after}`;
  if (d.change === 'deleted') return `${head}\n${d.before}`;
  if (d.before.length + d.after.length <= LONG_ARTICLE * 2) return `${head}\n前: ${d.before}\n後: ${d.after}`;
  const [a, b] = [sentences(d.before), sentences(d.after)];
  return `${head}（変わった文だけ。…は変わっていない文）\n前: ${onlyIn(a, b)}\n後: ${onlyIn(b, a)}`;
}

/**
 * 1 つの改正で変わった条を、改正の前と後の本文を比べて集める。
 *
 * @param laws 法令の名前と、版の一覧（e-Gov の返す順。新しいものが先）
 * @param amend 改正した法律の番号（`amendId`）
 * @param read 本文を読む（XML）
 * @returns 変わった条と、AI に渡す文。`whole` は、比べるものを終わりまで比べられたか。この改正の版が無ければ `null`
 * @throws 本文を読めないとき
 */
export async function amendmentDiff(laws: { law: string; all: LawRevision[] }[], amend: string, read: (url: string) => Promise<string>): Promise<{ articles: LawArticleChange[]; text: string; whole: boolean } | null> {
  const pairs = laws.flatMap(({ law, all }) => all.flatMap((rev, i) => ((rev.amendId || rev.id) === amend ? [{ law, rev, prev: all[i + 1] ?? null }] : [])));
  if (pairs.length === 0) return null;
  const articles: LawArticleChange[] = [];
  const texts: string[] = [];
  let size = 0;
  let whole = pairs.length <= REVISIONS_MAX;
  for (const p of pairs.slice(0, REVISIONS_MAX)) {
    // 新しくできた法令は、比べる前の版が無い
    if (!p.prev) { whole = false; continue; }
    if (size > LAW_TRIAGE_CHARS) { whole = false; break; }
    const before = lawParts(await read(lawTextUrl(p.prev.id)));
    const diff = diffLaw(p.law, before, lawParts(await read(lawTextUrl(p.rev.id))));
    if (diff.length) texts.push(`【${p.law}・施行日 ${p.rev.enforcedOn ?? '未定'}】`);
    for (const d of diff) {
      const t = diffText(d);
      size += t.length;
      texts.push(t);
      articles.push({ law: d.law, article: d.article, change: d.change });
    }
  }
  return { articles, text: texts.join('\n'), whole };
}
