/**
 * @file ローカルの形での制度の見回り（仕様書 第59.13節、ADR-0210）。会社が「サーバー」の画面で入れたときだけ、ワーカーが会社の AI で見回る。
 *
 * 運営者がいないので、日付と数を元の文で確かめられた知らせだけ中身を届け、確かめられなければ公式のページの題名とリンクだけにする。
 * 届けなかったものは「サーバー」の画面に並べる。計算に使う表は変えない。
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bulletinUnverified, LAW_BULLETIN_MAX, type LawBulletin, type LawBulletinPost, type LawBulletinText, type LawWatchChange, type OnsiteLawWatchView, type TaxRateEntry } from '@m2office/shared';
import { BUNDLED_LAW_BULLETINS } from '../law-bulletins/bundled.js';
import type { LlmProvider } from '../llm/provider.js';
import { bulletinOurs, wantsBulletin } from './bulletin.js';
import type { LawBulletinStore } from './bulletin-store.js';
import type { LawWatch } from './service.js';
import { LAW_DROPPED_BY, lawSourceStates } from './service.js';
import type { LawWatchStore } from './store.js';

const FILE = 'law-watch.json';
const BY = 'M2Office';
/** 届けなかったものを画面に並べる日数。 */
const LEFT_DAYS = 92;

/** 入り切りの印。 */
export interface OnsiteLawSwitch {
  on: boolean;
  by: string;
  at: string;
  /** 公式のサイトを 1 つも読めないことを、もう知らせたか。 */
  unreachable?: boolean;
}

/** 入り切りを読む。まだ替えていなければ「切」。 */
export async function readOnsiteLawSwitch(dir: string): Promise<OnsiteLawSwitch> {
  try {
    const v = JSON.parse(await readFile(join(dir, FILE), 'utf8')) as Partial<OnsiteLawSwitch>;
    return { on: v.on === true, by: String(v.by ?? ''), at: String(v.at ?? ''), unreachable: v.unreachable === true };
  } catch { return { on: false, by: '', at: '' }; }
}

/** 入り切りを書く。 */
export async function writeOnsiteLawSwitch(dir: string, s: OnsiteLawSwitch): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, FILE), JSON.stringify(s));
}

/** 更新で届く知らせと同じものか（公式のページの住所と、いつから）。 */
export const sameBulletin = (a: Pick<LawBulletinPost, 'from' | 'source'>, b: Pick<LawBulletinPost, 'from' | 'source'>): boolean => a.source.url === b.source.url && a.from === b.from;

/**
 * 案を、人が確かめなくても届けてよい文にする。
 *
 * @param material 突き合わせに使った、元の文
 * @returns 確かめられていればそのまま。確かめられなければ、公式のページの題名だけの文
 */
export function onsiteText(c: Pick<LawWatchChange, 'unverified'>, b: LawBulletin, material: string): LawBulletinText {
  const { title, what, todo, from, to, boundaryOn, areas, facts } = b;
  if (b.unverified.length === 0 && c.unverified.length === 0) return { title, what, todo, from, to, boundaryOn, areas, facts };
  const plain: LawBulletinText = {
    title: b.source.title.slice(0, LAW_BULLETIN_MAX.title), what: '公式のページが出ています。日付や数を確かめられなかったので、中身は書いていません。', todo: '', from, to, boundaryOn: null, areas, facts: [],
  };
  // いつからか・いつまでかも、元の文で確かめられなければ付けない（題名は公式のものなので、突き合わせから外す）
  const sure = !c.unverified.includes('日付') && bulletinUnverified(material, { ...plain, title: '' }).length === 0;
  return sure ? plain : { ...plain, from: null, to: null };
}

/**
 * 見回りで作った案を、会社に届く形にする。
 *
 * @param bundled 更新で届いた知らせ（同じものは、そちらを使う）
 * @returns 届く形にした数
 * @remarks 危険度: 社内のお知らせになるだけで、外へは送らない
 */
export async function sendOnsiteBulletins(store: Pick<LawWatchStore, 'change'>, bulletins: LawBulletinStore, taxTable: TaxRateEntry[], today: string, bundled: LawBulletinPost[] = BUNDLED_LAW_BULLETINS): Promise<number> {
  let n = 0;
  for (const b of (await bulletins.list()).filter((x) => x.state === 'draft')) {
    const c = await store.change(b.changeId);
    // 関わると言い切れないものは、案のまま残して画面に並べる
    if (!c || unsure(c)) continue;
    if (bundled.some((p) => sameBulletin(p, b))) { await bulletins.dismiss(b.id, BY); continue; }
    const text = onsiteText(c, b, await bulletins.material(b.id));
    if (!(await bulletins.edit(b.id, b.updatedAt, text, []))) continue;
    const now = await bulletins.get(b.id);
    if (now && (await bulletins.send(b.id, now.updatedAt, BY, bulletinOurs(c, taxTable, today, false)))) n += 1;
  }
  return n;
}

/** 関わると言い切れていないか。給与の表は、表が使われ始めたことで決まるので見ない。 */
const unsure = (c: LawWatchChange) => !c.sourceId.startsWith('next:') && c.triage?.verdict !== 'relevant';

/** 届けなかったわけ。届けるもの・関わらないとしたものなら空。 */
function leftWhy(c: LawWatchChange, sent: ReadonlySet<string>, today: string): string {
  if (sent.has(c.id) || c.status !== 'open' || c.triage?.verdict === 'unrelated') return '';
  if (c.sourceId.startsWith('next:')) return '新しい表が公開されました。計算には、M2Office の更新で入ります';
  if (c.stage === 'plan' || c.stage === 'passed') return 'まだ決まっていません';
  if (c.kind === 'unread') return '中を読めませんでした';
  if (c.kind === 'law') return c.triage ? `法令の改正です。${c.triage.why}` : '法令の改正です';
  if (c.tellNote) return '変わる中身を、公式のページから読み取れませんでした';
  if (unsure(c)) return c.triage ? '関わるかを、AI が言い切れませんでした' : 'AI がまだ読み分けていません';
  if (!c.stage) return '決まったことかが、分かりませんでした';
  // 決まっているのに届いていないもの。黙って抜けないように、必ずわけを出す
  return wantsBulletin(c, today) ? '知らせの文を、まだ作れていません。次の見回りで作ります' : '施行から日がたっています';
}

/** 「サーバー」の画面に出す、見回りの様子。 */
export async function onsiteLawView(dir: string, store: LawWatchStore, bulletins: LawBulletinStore, now = new Date()): Promise<OnsiteLawWatchView> {
  const s = await readOnsiteLawSwitch(dir);
  const [run, records, changes, list] = await Promise.all([store.lastRun(), store.sources(), store.changes(500), bulletins.list()]);
  const today = new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
  const since = now.getTime() - LEFT_DAYS * 86_400_000;
  const done = new Set(list.filter((b) => b.state !== 'draft' && b.closedBy !== LAW_DROPPED_BY).map((b) => b.changeId));
  return {
    on: s.on,
    lastRun: run ? { startedAt: run.startedAt, finishedAt: run.finishedAt, read: run.read, failed: run.failed } : null,
    trouble: s.on ? lawSourceStates(records).filter((x) => x.fails > 0 || x.pending.length > 0).slice(0, 80).map((x) => ({ label: x.label, url: x.url, why: x.error || x.note })) : [],
    left: changes.filter((c) => Date.parse(c.createdAt) >= since).map((c) => ({ title: c.title, url: c.url, from: c.unverified.includes('日付') ? null : c.from, why: leftWhy(c, done, today) })).filter((x) => x.why).slice(0, 100),
  };
}

/** ワーカーが動かすのに要るもの。 */
export interface OnsiteLawRunDeps {
  dir: string;
  watch: Pick<LawWatch, 'runIfDue'>;
  store: LawWatchStore;
  bulletins: LawBulletinStore;
  taxRates: () => Promise<TaxRateEntry[]>;
  /** 会社の管理者に知らせる。 */
  notify: (title: string, body: string) => Promise<void>;
  bundled?: LawBulletinPost[];
  now?: () => Date;
}

/**
 * 入っていて時刻が来ていれば見回り、届けられる案を届く形にする（ワーカーが 15 分ごとに呼ぶ）。
 *
 * @returns 見回ったか
 */
export async function runOnsiteLawWatch(d: OnsiteLawRunDeps): Promise<boolean> {
  if (!(await readOnsiteLawSwitch(d.dir)).on) return false;
  const ran = await d.watch.runIfDue();
  const today = new Date((d.now?.() ?? new Date()).getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
  // 前の回の途中で止まっていた分も届ける
  await sendOnsiteBulletins(d.store, d.bulletins, await d.taxRates(), today, d.bundled);
  if (!ran) return false;
  const run = await d.store.lastRun();
  // 見回りは長いので、その間に切られていることがある。印は読み直してから書く
  const s = await readOnsiteLawSwitch(d.dir);
  const lost = !!run && run.read === 0 && run.failed > 0;
  if (s.on && lost && !s.unreachable) await d.notify('制度の見回りで、公式のサイトを読めませんでした', '国などのサイトを 1 つも読めませんでした。サーバーからインターネットに出られるかを、導入した技術者に確かめてください。次の見回りで、もう一度読みます。');
  if (s.on && lost !== !!s.unreachable) await writeOnsiteLawSwitch(d.dir, { ...s, unreachable: lost });
  return true;
}

/** 会社の AI を、見回りに使える形にする。使えなければ、わけを返す。 */
export async function onsiteLawAi(llmFor: () => Promise<LlmProvider>): Promise<{ llm: LlmProvider } | { reason: string }> {
  try {
    const llm = await llmFor();
    return llm.name === 'unconfigured' ? { reason: 'AI が設定されていないので、読み分けられません' } : { llm };
  } catch (err) {
    return { reason: `AI を使えないので、読み分けられません（${(err instanceof Error ? err.message : String(err)).slice(0, 120)}）` };
  }
}
