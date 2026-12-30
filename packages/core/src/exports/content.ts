/**
 * @file 書き出す報告の中身を組み立てる（仕様書 第52.9節・第52.10節）。報告の種類ごとに 1 つずつ、Markdown の文書か表にする。
 *
 * 中身は M2Office が持つ報告そのものから作る。推論に書き直させない（不変則 I-6。第52.2節）。
 * 画面の「不明」「取得できませんでした」・出典・推計の断りは、そのまま入れる。地図（Places API）から得た評価・口コミ・
 * 名前・住所は書き出さず、place ID による地図のリンクに替える（Q-429）。
 */

import {
  type CrmReview, ESTAT_CREDIT, ESTAT_SOURCE_NOTE,
  CONTRACT_KIND_LABELS, CONTRACT_STATUS_LABELS, CONTRACT_UNKNOWN_LABELS, decisionSpeaker, INQUIRY_CHANNEL_LABELS, INQUIRY_STATUS_LABELS,
  INQUIRY_TEMPERATURE_LABELS, REPORT_MAP_SOURCE_LINE, SUBSIDY_FIT_LABELS, SUBSIDY_KIND_LABELS, SUBSIDY_STATUS_LABELS, decisionDateText, decisionNumberText, decisionOutcomeLine, decisionPeriodText, decisionReviewLine,
  decisionReviewPoints, decisionStopText,
  type Artifact, type Brief, type Competitor, type CompetitorReport, type Contract, type DecisionCheck, type DecisionDetail, type Inquiry, type Reservation,
  type Subsidy, type WebReviewNumber, type WebReviewReport,
} from '@m2office/shared';
import { reviewMarkdown, reviewTitle } from '../crm/forecast.js';
import { inOneLine, rowText } from '../decisions/lookback.js';
import { INCIDENT_IMPACT_LABEL, serviceIncidentsOf, type ServiceReport } from '../ops/incidents.js';

/** 文書として書き出す中身（本文は Markdown）。 */
export interface ExportDocContent {
  kind: 'doc';
  /** 題名（ファイルの名前にもする）。 */
  title: string;
  body: string;
  /** AI が書いた文を含むか（頭書きに断りを入れる。第52.10節）。 */
  ai: boolean;
  /** 作った M2Office の機能の名前（頭書きに入れる）。 */
  feature: string;
  /** もとの報告を開く M2Office の道（`/competitors` など）。 */
  path: string | null;
}

/** 表として書き出す中身。 */
export interface ExportTableContent {
  kind: 'table';
  title: string;
  columns: string[];
  rows: string[][];
  /** 表の下に添える注（出典・取れなかったもの・推計の断りなど）。 */
  notes: string[];
  ai: boolean;
  feature: string;
  path: string | null;
}

export type ExportContent = ExportDocContent | ExportTableContent;

/** 値が無いときに入れる言葉（空欄にしない。第52.10節）。 */
export const UNKNOWN = '不明';

const orUnknown = (v: string | null | undefined) => (v && v.trim() ? v.trim() : UNKNOWN);

/** 日本時間の日付（YYYY 年 M 月 D 日）。 */
export function jpDate(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const d = new Date(t + 9 * 3_600_000);
  return `${d.getUTCFullYear()} 年 ${d.getUTCMonth() + 1} 月 ${d.getUTCDate()} 日`;
}

/** 年月（`2026-11`）を「2026 年 11 月」に。 */
const monthLabel = (m: string) => (/^\d{4}-\d{2}$/.test(m) ? `${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月` : m);

/** place ID から地図を開く URL（Google の決まりで残してよいのは place ID だけ。Q-429）。 */
export function mapLink(placeId: string): string {
  return `https://www.google.com/maps/place/?q=place_id:${encodeURIComponent(placeId)}`;
}

// ── 段 1 ──────────────────────────────────────────────

/**
 * 業務の結果の成果物（第52.9節 段 1）。
 *
 * @param agentName 業務の名前（頭書きに入れる）
 */
export function artifactContent(a: Pick<Artifact, 'title' | 'body' | 'runId'>, agentName: string): ExportDocContent {
  return { kind: 'doc', title: a.title.trim() || agentName, body: a.body, ai: true, feature: agentName || '業務', path: `/runs/${encodeURIComponent(a.runId)}` };
}

/** 秘書の答え（第52.9節 段 1）。題名は依頼の言葉の頭。 */
export function answerContent(c: { message: string; reply: string; createdAt: string }): ExportDocContent {
  const head = c.message.replace(/\s+/g, ' ').trim().slice(0, 40);
  return { kind: 'doc', title: head ? `秘書の答え「${head}」` : `秘書の答え（${jpDate(c.createdAt)}）`, body: c.reply, ai: true, feature: '秘書', path: null };
}

/** 効果のレポート（第6.7.13節）。本文は画面とコピーと同じ Markdown。 */
export function effectContent(label: string, markdown: string): ExportDocContent {
  return { kind: 'doc', title: `M2Office の効果のレポート（${label}）`, body: markdown, ai: true, feature: '効果のレポート', path: '/admin' };
}

// ── 段 2 ──────────────────────────────────────────────

/** 地図から得た情報の列（評価・口コミ・件数）か。 */
const MAP_COLUMN = /評価|口コミ|クチコミ|件数|Google/;

/**
 * 競合の分析のレポートから、地図（Places API）から得た評価・口コミ・件数を外す（Q-429）。
 *
 * 表は、見出しが評価・口コミ・件数・Google の列を落とす。表の外の文は、評価の数字（「★4.2」「評価 4.2（120 件）」）を含む行と、
 * 地図の出典の行を落とす。表の中のリンクは外す（画面と同じ。第36.11節）。
 */
export function stripMapInfo(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let drop: Set<number> | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trimStart().startsWith('|')) {
      const cells = splitRow(line);
      if (!drop) {
        // 表の見出しの行
        drop = new Set(cells.map((c, k) => (MAP_COLUMN.test(c) ? k : -1)).filter((k) => k >= 0));
      }
      const kept = cells.filter((_, k) => !drop!.has(k))
        // 長い入力で時間を食わないよう、頭に空白の繰り返しを置かず（消した後で前後の空白を切る）、
        // リンクの文字と URL には区切りの括弧を含めない（同じ所から何度も読み直さないように）
        .map((c) => c.replace(/[（(]?\[(出典|🔗)\]\([^()\s]+\)[）)]?/g, '').replace(/\[([^[\]]+)\]\(([^()\s]+)\)/g, '$1')
          .replace(/[（(]\s*出典\s*[:：]\s*Google\s*Maps\s*[）)]/g, '').trim());
      out.push(`| ${kept.join(' | ')} |`);
      continue;
    }
    drop = null;
    if (line.includes(REPORT_MAP_SOURCE_LINE) || /Google\s*Maps/.test(line)) continue;
    if (/★\s*\d(\.\d)?|評価[\s:：]*\d\.\d|\d\.\d\s*[（(]\s*\d[\d,]*\s*件/.test(line)) continue;
    out.push(line);
  }
  return out.join('\n');
}

/** 表の 1 行をセルに分ける（`\|` は区切りにしない）。 */
function splitRow(line: string): string[] {
  const t = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return t.split(/(?<!\\)\|/).map((c) => c.trim());
}

/** 地図の情報を書き出していないことの断り。 */
export const MAP_NOTE = 'Google マップの評価と口コミは、Google の決まりにより書き出していません。地図で見つけた会社は、地図へのリンクを付けています。';

/** 競合の分析のレポート（第52.9節 段 2。Q-429）。 */
export function competitorReportContent(r: Pick<CompetitorReport, 'period' | 'text'>): ExportDocContent {
  return {
    kind: 'doc', title: `競合の分析（${monthLabel(r.period)}）`,
    body: `${stripMapInfo(r.text).trim()}\n\n${MAP_NOTE}`, ai: true, feature: '競合の分析', path: '/competitors',
  };
}

/** 競合の一覧（第52.9節 段 2）。地図で見つけた会社は名前と URL を書き出さず、地図へのリンクにする（Q-429）。 */
export function competitorListContent(list: Competitor[], now: string): ExportTableContent {
  const rows = list.filter((c) => c.status === 'watching').map((c) => {
    const fromMap = c.origin === 'map';
    return [
      fromMap ? '地図で見つけた会社' : orUnknown(c.name),
      fromMap ? (c.placeId ? mapLink(c.placeId) : UNKNOWN) : orUnknown(c.url),
      c.distanceM === null ? UNKNOWN : `${Math.round(c.distanceM)} m`,
      orUnknown(c.reason),
      c.lastReadAt ? jpDate(c.lastReadAt) : 'まだ読んでいません',
      String(c.factCount),
    ];
  });
  return {
    kind: 'table', title: `競合の一覧（${jpDate(now)}）`, columns: ['会社', 'Web サイト・地図', '距離', '候補にした理由', '最後に読んだ日', '事実の数'],
    rows, notes: [MAP_NOTE, '候補にした理由は AI がまとめたものです。'], ai: true, feature: '競合の分析', path: '/competitors',
  };
}

/** 補助金・助成金の候補の一覧（第52.9節 段 2）。金額と日付は出典どおりで、無ければ「不明」。 */
export function subsidyListContent(list: Subsidy[], now: string): ExportTableContent {
  const rows = list.filter((s) => s.status !== 'skipped').map((s) => [
    s.name, orUnknown(s.provider), SUBSIDY_KIND_LABELS[s.kind], SUBSIDY_FIT_LABELS[s.fit], orUnknown(s.amount), orUnknown(s.rate),
    s.startOn ?? UNKNOWN, s.deadline ?? UNKNOWN, orUnknown(s.reason), orUnknown(s.conditions), SUBSIDY_STATUS_LABELS[s.status],
    s.sourceUrl ? `${s.sourceTitle || '出典'} ${s.sourceUrl}` : UNKNOWN,
  ]);
  return {
    kind: 'table', title: `補助金・助成金の候補（${jpDate(now)}）`,
    columns: ['制度', '実施する所', '種類', '見立て', '上限額', '補助率', '受付の始め', '締め切り', '合う理由', '確かめたい条件', '状態', '出典'],
    rows,
    notes: ['見立て・合う理由・確かめたい条件は AI がまとめたものです。申請の前に、出典と実施する所の案内を必ず確かめてください。', '金額と日付は出典の文のままで、書かれていないものは「不明」です。'],
    ai: true, feature: '補助金・助成金の案内', path: '/subsidies',
  };
}

/** 補助金・助成金の 1 件の説明（第52.9節 段 2）。 */
export function subsidyContent(s: Subsidy): ExportDocContent {
  const body = [
    `## ${s.name}`, '',
    `| 項目 | 内容 |`, `|---|---|`,
    `| 実施する所 | ${orUnknown(s.provider)} |`, `| 種類 | ${SUBSIDY_KIND_LABELS[s.kind]} |`, `| 見立て | ${SUBSIDY_FIT_LABELS[s.fit]} |`,
    `| 上限額 | ${orUnknown(s.amount)} |`, `| 補助率 | ${orUnknown(s.rate)} |`, `| 受付の始め | ${s.startOn ?? UNKNOWN} |`, `| 締め切り | ${s.deadline ?? UNKNOWN} |`,
    '', '## 合う理由', '', orUnknown(s.reason), '', '## 確かめたい条件', '', orUnknown(s.conditions), '',
    '## 出典', '', s.sourceUrl ? `[${s.sourceTitle || s.sourceUrl}](${s.sourceUrl})` : UNKNOWN, '',
    '申請の前に、出典と実施する所の案内を必ず確かめてください。',
  ].join('\n');
  return { kind: 'doc', title: `補助金・助成金「${s.name}」`, body, ai: true, feature: '補助金・助成金の案内', path: '/subsidies' };
}

/** 決めたこと・確かめること・振り返り（第43.20節）。まだ決めていなければ、何も出さない。 */
function followLines(d: DecisionDetail): string[] {
  const f = d.follow;
  if (!f.outcomes.length) return [];
  const value = (v: { value: number | null; period: string; missing: string }, unit: DecisionCheck['unit']): string => (v.value === null ? v.missing || '取得できなかった' : `${decisionNumberText(v.value, unit)}（${decisionPeriodText(v.period)}）`);
  const cell = (t: string): string => inOneLine(t.replace(/\|/g, '｜'));
  return [
    '## 決めたこと', '', ...f.outcomes.map((o) => `- ${decisionOutcomeLine(o)}${o.note ? `: ${inOneLine(o.note)}` : ''}`), '',
    ...(f.checks.length ? [
      '## 確かめること', '', '| 見るもの | 決めたとき | やめる目安 | いま |', '|---|---|---|---|',
      ...f.checks.map((c) => `| ${cell(c.paramName ? `${c.what}（${c.paramName}）` : c.what)} | ${c.source === 'ask' ? '' : value(c.baseline, c.unit)} | ${cell(decisionStopText(c))} | ${cell(c.source === 'ask' ? c.answer ?? 'まだ答えがありません' : c.values[0] ? value(c.values[0], c.unit) : '')} |`), '',
    ] : []),
    ...f.lookbacks.flatMap((l) => [
      `## ${l.kind === 'premise' ? '見送った理由の見直し' : '振り返り'}（${decisionDateText(l.on)}）`, '', ...(l.gist ? [l.gist, ''] : []), ...(l.table.length ? [...l.table.map(rowText), ''] : []),
      ...l.sections.flatMap((x) => [`### ${x.heading}`, '', x.body, '', ...(x.unverified?.length ? [`数字を確かめられません: ${x.unverified.join(' ／ ')}`, ''] : [])]),
    ]),
  ];
}

/**
 * 意思決定支援の報告（第52.9節 段 2）。
 *
 * @param withDebate 討論の全文を入れるか
 * @returns 報告がまだ無ければ `null`
 */
export function decisionReportContent(d: DecisionDetail, withDebate: boolean): ExportDocContent | null {
  const s = d.session;
  if (!s.report) return null;
  const lines = [
    `## 判断の問い`, '', s.question || s.topic, '',
    `## 見立て`, '', s.report.verdict || UNKNOWN, '',
    ...(s.review ? [decisionReviewLine(s.review), ''] : []),
    ...s.report.sections.flatMap((x) => [`## ${x.heading}`, '', x.body, '', ...(x.unverified?.length ? [`数字を確かめられません: ${x.unverified.join(' ／ ')}`, ''] : [])]),
  ];
  const disputed = s.review ? decisionReviewPoints(s.review, 'disputed') : [];
  if (disputed.length) lines.push('## 点検で意見が分かれた点', '', ...disputed.flatMap((p) => [`- 点検の役: ${p.reason}`, ...(p.reportQuote ? [`  - 報告: 「${p.reportQuote}」`] : []), ...(p.sourceQuote ? [`  - 材料・主張: 「${p.sourceQuote}」`] : []), `  - 判定の役: ${p.judge}`]), '');
  const unfixed = s.review ? decisionReviewPoints(s.review, 'unfixed') : [];
  if (unfixed.length) lines.push('## 点検で見つかり、直せなかった点', '', ...unfixed.map((p) => `- ${p.reason}`), '');
  lines.push(...followLines(d));
  if (s.missing.length) lines.push('## 材料に無かったもの', '', ...s.missing.map((m) => `- ${m}`), '');
  if (d.materials.length) lines.push('## 材料', '', ...d.materials.map((m) => `- 材料 ${m.no}: ${m.title}（${m.source}）`), '', ...(d.materials.some((m) => m.kind === 'statistics') ? [ESTAT_SOURCE_NOTE, '', ESTAT_CREDIT, ''] : []));
  if (withDebate) {
    lines.push('## 討論の全文', '');
    for (const t of [...d.turns].sort((a, b) => a.seq - b.seq)) {
      lines.push(t.role === 'lens' ? `### ${decisionSpeaker(t)}` : `### ${decisionSpeaker(t)}（${t.turn} ターン目${t.issue ? `・${t.issue}` : ''}）`, '', t.text, '');
    }
  }
  return { kind: 'doc', title: `意思決定支援「${(s.question || s.topic).slice(0, 40)}」`, body: lines.join('\n'), ai: true, feature: '意思決定支援', path: `/decisions/${encodeURIComponent(s.id)}` };
}

const num = (v: number | null, digits = 0) => (v === null ? '取得できませんでした' : v.toLocaleString('ja-JP', { maximumFractionDigits: digits }));
const pct = (v: number | null) => (v === null ? '取得できませんでした' : `${Math.round(v * 1000) / 10}%`);
const change = (n: WebReviewNumber, few: boolean) => {
  if (few || n.value === null || n.previous === null || n.previous === 0) return '';
  const r = Math.round(((n.value - n.previous) / n.previous) * 1000) / 10;
  return `${r > 0 ? '+' : ''}${r}%`;
};

/** Web の分析の月の便り（第52.9節 段 2）。数字はプログラムが計算したもの、文は AI が書いたもの。 */
export function webReviewContent(r: WebReviewReport): ExportDocContent {
  const a = r.figures.analytics;
  const s = r.figures.search;
  const few = r.figures.few;
  const rows: string[] = [];
  if (a) {
    rows.push(`| サイトに来た人 | ${num(a.users.value)} 人 | ${change(a.users, few)} |`);
    rows.push(`| 新しく来た人 | ${num(a.newUsers.value)} 人 | ${change(a.newUsers, few)} |`);
    rows.push(`| サイトに来た回数 | ${num(a.sessions.value)} 回 | ${change(a.sessions, few)} |`);
    rows.push(`| じっくり読まれた割合 | ${pct(a.engagementRate.value)} |  |`);
    rows.push(`| ${a.inquiries.basis === 'keyEvents' ? '問い合わせ（キーイベント）' : '問い合わせのページを見た回数'} | ${num(a.inquiries.value)} 回 | ${change(a.inquiries, few)} |`);
    if (a.mobileShare !== null) rows.push(`| スマホの割合 | ${pct(a.mobileShare)} |  |`);
  }
  if (s) {
    rows.push(`| 検索で表示された回数 | ${num(s.impressions.value)} 回 | ${change(s.impressions, few)} |`);
    rows.push(`| 検索で押された回数 | ${num(s.clicks.value)} 回 | ${change(s.clicks, few)} |`);
    rows.push(`| 検索の平均の順位 | ${num(s.position.value, 1)} 位 |  |`);
  }
  const lines = [
    '## 要約', '', r.summary || UNKNOWN, '',
    '## よかったこと', '', r.good || UNKNOWN, '',
    '## 気になること', '', r.concern || UNKNOWN, '',
    '## 次にやること', '', ...(r.next.length ? r.next.map((x) => `- ${x}`) : [UNKNOWN]), '',
    '## 数字', '',
  ];
  if (rows.length) lines.push(`| ${monthLabel(r.month)} | 数 | 前の月と比べて |`, '|---|---|---|', ...rows, '');
  else lines.push('数字を取得できませんでした。', '');
  if (a?.sources.length) lines.push('### どこから来たか', '', ...a.sources.slice(0, 5).map((x) => `- ${x.label}: ${num(x.sessions)} 回`), '');
  if (a?.topPages.length) lines.push('### よく見られたページ', '', ...a.topPages.map((p) => `- ${p.title || p.path}: ${num(p.views)} 回`), '');
  if (s?.topQueries.length) lines.push('### 押された検索の言葉', '', ...s.topQueries.map((q) => `- ${q.query}: ${num(q.clicks)} 回`), '');
  if (r.figures.noRecord) lines.push(...Object.values(r.figures.noRecord), '');
  if (r.figures.missing.length) lines.push(`取得できなかったもの: ${r.figures.missing.join('／')}`, '');
  lines.push('数字は Google アナリティクスと Search Console の値から M2Office が計算したものです。文は AI が書いたものです。');
  return { kind: 'doc', title: `Web の月の便り（${monthLabel(r.month)}）`, body: lines.join('\n'), ai: true, feature: 'Webの分析', path: '/web-review' };
}

/** 月に 1 度の営業の振り返り（第60.18.4節）。画面と同じ本文を使う。 */
export function crmReviewContent(r: CrmReview): ExportDocContent {
  return { kind: 'doc', title: reviewTitle(r.month), body: reviewMarkdown(r), ai: !!r.text, feature: '顧客管理', path: `/crm/review/${r.month}` };
}

/** 朝・週のブリーフ（第52.9節 段 2）。 */
export function briefContent(b: Brief): ExportDocContent {
  // 画面の中の場所（`/inventory/…`）は、書き出したファイルからは開けないので、文字だけを残す
  const body = (b.body ?? '').replace(/\[([^[\]\n]{1,300})\]\(\/[^()\s]{0,300}\)/g, '$1');
  return { kind: 'doc', title: b.title, body, ai: true, feature: b.agentId === 'weekly-brief' ? '週次ブリーフ' : '朝のブリーフ', path: '/briefs' };
}

/** 分を「◯ 時間 ◯ 分」にする。 */
const serviceDuration = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} 時間 ${m % 60} 分` : `${m} 分`);

/** 障害と計画停止の経過の見出しと文。無ければ、無かったと書く。 */
function serviceIncidentLines(incidents: ServiceReport['incidents']): string[] {
  const when = (iso: string) => {
    const d = new Date(Date.parse(iso) + 9 * 3_600_000);
    return `${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
  };
  return ['## 障害と計画停止', '', ...(incidents.length
    ? incidents.flatMap((i) => [`### ${INCIDENT_IMPACT_LABEL[i.impact]}: ${i.title}`, '', `${when(i.startedAt)}〜${i.endedAt ? when(i.endedAt) : '続いています'}`, '', i.body, ''])
    : ['ありませんでした。', ''])];
}

/** 稼働の報告 1 か月分（管理者。第52.9節 段 2）。中身は運営の知らせから計算したもので、AI は書いていない。 */
export function serviceReportContent(r: ServiceReport): ExportDocContent {
  const lines = [
    '| 項目 | 値 |', '|---|---|',
    `| 稼働率 | ${r.uptime === null ? '数えられる時間がありません' : `${r.uptime}%`} |`,
    `| 止まった時間 | ${serviceDuration(r.downMinutes)} |`, `| 計画停止 | ${serviceDuration(r.maintenanceMinutes)} |`, '',
    ...serviceIncidentLines(r.incidents),
    '稼働率は計画停止を除いて数えています。',
  ];
  return { kind: 'doc', title: `稼働の報告（${monthLabel(r.month)}）`, body: lines.join('\n'), ai: false, feature: '稼働の報告', path: '/admin/service-report' };
}

/** 稼働の報告を月ごとに並べたもの（画面と同じ並び。新しい月から）。 */
export function serviceReportsContent(reports: ServiceReport[]): ExportDocContent {
  const span = reports.length > 1 ? `${monthLabel(reports.at(-1)!.month)}〜${monthLabel(reports[0]!.month)}` : monthLabel(reports[0]?.month ?? '');
  const lines = [
    '| 月 | 稼働率 | 止まった時間 | 計画停止 |', '|---|---|---|---|',
    ...reports.map((r) => `| ${monthLabel(r.month)} | ${r.uptime === null ? '—' : `${r.uptime}%`} | ${serviceDuration(r.downMinutes)} | ${serviceDuration(r.maintenanceMinutes)} |`), '',
    ...serviceIncidentLines(serviceIncidentsOf(reports)),
    '稼働率は計画停止を除いて数えています。',
  ];
  return { kind: 'doc', title: `稼働の報告（${span}）`, body: lines.join('\n'), ai: false, feature: '稼働の報告', path: '/admin/service-report' };
}

// ── 段 3 ──────────────────────────────────────────────

/** 契約の台帳（第52.9節 段 3）。金額は扱わない。読めなかった項目には印を付ける。 */
export function contractsContent(list: Contract[], now: string): ExportTableContent {
  const rows = list.map((c) => [
    c.title || UNKNOWN, c.party || UNKNOWN, CONTRACT_KIND_LABELS[c.kind], c.signedOn ?? UNKNOWN, c.startOn ?? UNKNOWN, c.endOn ?? UNKNOWN,
    c.autoRenew ? `する${c.renewMonths ? `（${c.renewMonths} か月）` : ''}` : 'しない', c.noticeDeadline ?? UNKNOWN, CONTRACT_STATUS_LABELS[c.status],
    c.ownerName || UNKNOWN, c.unknown.length ? `確かめてください: ${c.unknown.map((u) => CONTRACT_UNKNOWN_LABELS[u]).join('・')}` : '',
  ]);
  return {
    kind: 'table', title: `契約の台帳（${jpDate(now)}）`,
    columns: ['契約', '相手', '種類', '結んだ日', '始まり', '終わり', '自動の更新', '解約の申し出の期限', '状態', '担当', '確かめること'],
    rows, notes: ['契約書から読み取った値を含みます。「確かめてください」の項目は、契約書で確かめてください。'], ai: true, feature: '契約の管理', path: '/contracts',
  };
}

/** 問い合わせの一覧（第52.9節 段 3）。 */
export function inquiriesContent(list: Inquiry[], now: string): ExportTableContent {
  const rows = list.map((q) => [
    jpDate(q.firstAt), jpDate(q.lastAt), q.from.name || UNKNOWN, INQUIRY_CHANNEL_LABELS[q.channel], q.category || UNKNOWN, q.summary || UNKNOWN,
    q.source || UNKNOWN, INQUIRY_TEMPERATURE_LABELS[q.temperature], INQUIRY_STATUS_LABELS[q.status], q.receivedByName || UNKNOWN,
    q.nextTask ? `${q.nextTask.what}${q.nextTask.due ? `（${q.nextTask.due}）` : ''}` : '',
  ]);
  return {
    kind: 'table', title: `問い合わせの一覧（${jpDate(now)}）`,
    columns: ['最初', '最後', '誰から', '経路', '分類', '用件', 'どこで知ったか', '見込み', '状態', '受けた人', '次にやること'],
    rows, notes: ['用件と分類は AI がまとめたものです。お客様の個人の情報を含みます。社外に出さないでください。'], ai: true, feature: '問い合わせの記録', path: '/inquiries',
  };
}

/** 予約の一覧（第52.9節 段 3）。`items` は予約できるものの名前。 */
export function reservationsContent(list: Reservation[], items: Map<string, string>, range: { from: string; to: string }): ExportTableContent {
  const t = (iso: string) => {
    const d = new Date(Date.parse(iso) + 9 * 3_600_000);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
  };
  const rows = list.filter((r) => r.status === 'booked').sort((a, b) => a.startAt.localeCompare(b.startAt))
    .map((r) => [items.get(r.itemId) ?? UNKNOWN, t(r.startAt), t(r.endAt), r.userName || UNKNOWN, r.purpose]);
  return {
    kind: 'table', title: `予約（${jpDate(range.from)}〜${jpDate(range.to)}）`, columns: ['予約できるもの', '始まり', '終わり', '予約した人', '用途'],
    rows, notes: [], ai: false, feature: '予約', path: '/reservations',
  };
}

/** 表（拡張機能のアプリの表・名刺）をそのまま書き出す中身（第52.9節 段 3）。 */
export function plainTableContent(
  title: string, feature: string, path: string | null, columns: string[], rows: (string | number | boolean | null)[][],
): ExportTableContent {
  return {
    kind: 'table', title, columns, rows: rows.map((r) => r.map((v) => (v === null ? '' : typeof v === 'boolean' ? (v ? 'はい' : 'いいえ') : String(v)))),
    notes: [], ai: false, feature, path,
  };
}
