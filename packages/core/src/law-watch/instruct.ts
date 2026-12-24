/**
 * @file 開発に回すときの指示文（仕様書 第59.12.3節）。見つけたときの記録と、機能と場所の対応表から、決まったプログラムが作る。
 *
 * 入れるのは公開された制度のことだけで、会社の名前・数・運営の設定は入れない。GitHub に出すのは、運営者が GitHub の画面で押したとき。
 */

import { LAW_AREA_LABELS, LAW_KIND_LABELS, LAW_STAGE_LABELS, type LawArea, type LawWatchChange } from '@m2office/shared';

/** 機能ごとの、直す所（仕様書の章とコードの場所）。場所があることは自動テストで見る。 */
export const LAW_AREA_PLACES: Record<LawArea, { spec: string; code: string[] }> = {
  sales: { spec: '第15.1.1節・第42章', code: ['packages/shared/src/types/tax.ts', 'packages/core/src/sales-docs'] },
  inventory: { spec: '第29章', code: ['packages/core/src/inventory', 'packages/shared/src/types/tax.ts'] },
  expenses: { spec: '第57章', code: ['packages/core/src/expenses'] },
  accounting: { spec: '第58章・第61章', code: ['packages/core/src/accounting', 'packages/core/src/accounting/law'] },
  payroll: { spec: '第30章（第30.10.2節・第30.18節）', code: ['packages/core/src/hr/law', 'packages/core/src/hr'] },
  social: { spec: '第30章（第30.10.2節・第30.12節）', code: ['packages/core/src/hr/law', 'packages/core/src/hr'] },
  yearend: { spec: '第30章（年末調整）', code: ['packages/core/src/hr/law', 'packages/core/src/hr'] },
  labor: { spec: '第30章（勤怠・労務カレンダー）・第63章', code: ['packages/core/src/hr', 'packages/core/src/company-rules'] },
  other: { spec: '第59章', code: ['packages/core/src/law-watch'] },
};

/** 指示文に使う変更。 */
type Input = Pick<LawWatchChange, 'code' | 'kind' | 'title' | 'what' | 'quote' | 'url' | 'publishedOn' | 'stage' | 'from' | 'to' | 'boundary' | 'audience' | 'areas' | 'unverified' | 'also' | 'triage'>;

const ARTICLES_SHOWN = 60;

/**
 * 指示文を作る。
 *
 * @param o.table 毎年変わる表の、次の版の変更か（番号を書かなくても、表が入れば「対応した」になる）
 * @param o.failed 画面から表を入れられなかったわけ（第59.12.5節）
 * @param o.parts この法令の条を挙げている、会社の決まりの部品
 */
export function lawInstruction(c: Input, o: { table: boolean; failed?: string; parts: { id: string; label: string }[] }): string {
  const areas = c.areas.length ? c.areas : c.triage?.areas.length ? c.triage.areas : (['other'] as LawArea[]);
  const articles = c.triage?.articles ?? [];
  const lines = [
    '制度の変更に合わせて、M2Office を直してください。', '',
    '## 変わること',
    `- 題名: ${c.title}`,
    ...(c.what && c.what !== c.title ? [`- 中身: ${c.what}`] : []),
    ...(c.triage?.why ? [`- AI の見立て（公式の文で確かめること）: ${c.triage.why}`] : []),
    `- 種類: ${LAW_KIND_LABELS[c.kind]}${c.stage ? `・段階: ${LAW_STAGE_LABELS[c.stage]}` : ''}`,
    `- いつから: ${c.from ?? '分からない（公式の文で確かめる）'}${c.to ? `（${c.to} まで）` : ''}`,
    ...(c.boundary ? [`- 境の扱い: ${c.boundary}`] : []),
    ...(c.audience ? [`- 関わる人: ${c.audience}`] : []),
    ...(c.unverified.length ? [`- 元の文で確かめられなかったところ: ${c.unverified.join('・')}`] : []),
    ...(articles.length ? [`- 変わった条: ${articles.slice(0, ARTICLES_SHOWN).map((a) => `${a.law} ${a.article}`).join('、')}${articles.length > ARTICLES_SHOWN ? ` ほか ${articles.length - ARTICLES_SHOWN} か所` : ''}`] : []),
    ...(o.failed ? [`- 画面から表を入れられなかったわけ: ${o.failed}`] : []),
    '', '## 元の文',
    ...(c.quote || c.triage?.quote ? [`> ${c.quote || c.triage!.quote}`, ''] : []),
    `- ${c.url}`, ...c.also.slice(0, 10).map((a) => `- ${a.url}（${a.title}）`),
    '', '## 直す所',
    ...areas.map((a) => `- ${LAW_AREA_LABELS[a]}: 仕様書 ${LAW_AREA_PLACES[a].spec}、${LAW_AREA_PLACES[a].code.map((p) => `\`${p}\``).join('・')}`),
    ...(o.parts.length ? [`- 会社の決まりの部品: ${o.parts.slice(0, 30).map((p) => `${p.label}（${p.id}）`).join('、')}`] : []),
    '', '## 守ること',
    '- 公式のページを開いて読み直し、この指示文の数と日付をそのまま信じない。仕様書を先に直す',
    '- 公式の計算例か、公式の表の値を、自動テストに足す。一致しなければ入れない',
    '- 施行の前の日までの計算と、もう確定したものが変わらないことを、自動テストで確かめる',
    ...(c.stage === 'plan' || c.stage === 'passed' ? ['- まだ公布されていない。決まったこととして計算に入れない'] : []),
    '', '## 直したら',
    ...(o.table ? ['- 本体の表に次の版を足す。その版が動き始めると、マスター管理画面で「対応した」になる']
      : [`- \`packages/core/src/law-watch/handled.ts\` に番号 \`${c.code}\` と、入る版を 1 行足す。その版が動き始めると、マスター管理画面で「対応した」になる`]),
    `- 変更の番号: ${c.code}`,
  ];
  return lines.join('\n');
}

/** GitHub の画面の住所の長さの上限（これより長いと断られる）。 */
const URL_MAX = 7_000;

/**
 * GitHub の Issue を書く画面を、下書きの入った状態で開く住所。
 *
 * @param repository `package.json` の `repository`（`github:持ち主/名前`）。無ければ作らない
 */
export function lawIssueUrl(repository: string, c: Input): string | null {
  const m = /^(?:github:|https:\/\/github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?$/.exec(repository);
  if (!m) return null;
  const head = (c.kind === 'law' || c.kind === 'unread' ? c.title : c.what || c.title).slice(0, 80);
  const make = (body: string) => `https://github.com/${m[1]}/${m[2]}/issues/new?title=${encodeURIComponent(`制度の変更: ${head}`)}&body=${encodeURIComponent(body)}`;
  const line = [`変更の番号: ${c.code}`, `いつから: ${c.from ?? '分からない'}`, `公式のページ: ${c.url}`, '', (c.triage?.why || c.what).slice(0, 300)].join('\n');
  // 日本語は住所の中で 9 倍の長さになる。入り切らなければ、説明を省く
  return [line, line.split('\n').slice(0, 3).join('\n')].map(make).find((u) => u.length <= URL_MAX) ?? null;
}
