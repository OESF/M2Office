/**
 * @file 制度の見張りが読むデータの形（仕様書 第59.3節）。e-Gov の法令の版と、省庁の新着（RSS）。
 *
 * 外のサイトの XML を読むので、正規表現で閉じを探さず `indexOf` で前から 1 回なめる（仕様書 第10.9.9節）。
 */

import { createHash } from 'node:crypto';
import { datesIn } from '@m2office/shared';
import { decodeEntities, type PageLine } from '../competitors/html.js';

/** 行の印（文字の指紋）。前に見た行かを比べる。 */
export function lineMark(text: string): string {
  return createHash('sha256').update(text.replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 16);
}

/** 新着（RSS）の 1 件ずつを行にする。日付を頭に付ける。 */
export function feedLines(xml: string): PageLine[] {
  const out: PageLine[] = [];
  const inner = (block: string, tag: string): string => {
    const open = block.indexOf(`<${tag}`);
    if (open < 0) return '';
    const start = block.indexOf('>', open) + 1;
    const end = block.indexOf(`</${tag}`, start);
    if (start <= 0 || end < 0) return '';
    const raw = block.slice(start, end).trim();
    return decodeEntities(raw.startsWith('<![CDATA[') ? raw.slice(9, raw.endsWith(']]>') ? -3 : undefined) : raw).replace(/\s+/g, ' ').trim();
  };
  let pos = 0;
  while (out.length < 500) {
    let at = xml.indexOf('<item', pos);
    // `<items>` は見出しの一覧なので飛ばす
    while (at >= 0 && !/[\s>]/.test(xml[at + 5] ?? '')) at = xml.indexOf('<item', at + 5);
    if (at < 0) break;
    const end = xml.indexOf('</item>', at);
    if (end < 0) break;
    const block = xml.slice(at, end);
    pos = end + 7;
    const title = inner(block, 'title').slice(0, 300);
    if (!title) continue;
    const link = inner(block, 'link');
    const day = inner(block, 'dc:date').slice(0, 10) || rssDay(inner(block, 'pubDate'));
    out.push({ text: `${day ? `${day} ` : ''}${title}`, url: /^https?:\/\//.test(link) ? link : null });
  }
  return out;
}

const rssDay = (s: string) => {
  const t = Date.parse(s);
  return Number.isNaN(t) ? '' : new Date(t + 9 * 3_600_000).toISOString().slice(0, 10);
};

/** 法令の版 1 つ（e-Gov の `law_revisions`）。まだ施行されていない版も載る。 */
export interface LawRevision {
  id: string;
  /** 改正する法律の ID・番号・題名。 */
  amendId: string;
  amendNum: string;
  amendTitle: string;
  promulgatedOn: string | null;
  /** 施行日（予定の日を含む）。 */
  enforcedOn: string | null;
}

/**
 * e-Gov の答えを読む。形が違えば例外（読めなかったことにして、運営者に示すため）。
 */
export function readRevisions(json: string): LawRevision[] {
  const d = JSON.parse(json) as { revisions?: unknown };
  if (!Array.isArray(d.revisions) || d.revisions.length === 0) throw new Error('法令の版がありません');
  const t = (v: unknown) => (typeof v === 'string' ? v : '');
  const day = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(t(v)) ? t(v) : null);
  return (d.revisions as Record<string, unknown>[]).map((r) => ({
    id: t(r['law_revision_id']), amendId: t(r['amendment_law_id']), amendNum: t(r['amendment_law_num']), amendTitle: t(r['amendment_law_title']),
    promulgatedOn: day(r['amendment_promulgate_date']), enforcedOn: day(r['amendment_enforcement_date']) ?? day(r['amendment_scheduled_enforcement_date']),
  })).filter((r) => r.id);
}

/** 行の中の、いちばん新しい発表の日（先の日付は発表の日ではないので除く）。 */
export function publishedDay(text: string, today: string): string | null {
  return datesIn(text).filter((d) => d <= today).sort().at(-1) ?? null;
}
