/**
 * @file 施行日を過ぎても M2Office が対応していない制度の変更（仕様書 第59.7.1節、ADR-0209）。使う機能の画面に出す。
 *
 * 出すのは、運営者が開発に回した変更・時期を過ぎた給与の表・予定のままの消費税の税率。決めるのは決まったプログラムで、AI は使わない。
 * 会社の画面（{@link LawGaps}）と運営者の画面が、同じ {@link lawGapOf} で「出るか・出ないか」を決める。
 */

import { LAW_AREA_LABELS, type LawArea, type LawGap, type LawWatchChange, type TaxRateEntry } from '@m2office/shared';
import type { LawBook } from '../hr/law/types.js';
import { changeCode, HANDLED_LAW_CHANGES, type HandledLawChange } from '../law-watch/handled.js';
import { nextDues } from '../law-watch/next-tables.js';
import { lawTableStates } from '../law-watch/tables.js';
import type { Logger } from '../log/logger.js';
import { BUNDLED_LAW_GAPS } from './bundled.js';

/** 開発に回した変更と、それを会社に知らせた文（関数 `m2o_law_gaps` の 1 行）。 */
export interface LawGapRow extends Pick<LawWatchChange, 'kind' | 'stage' | 'title' | 'what' | 'from' | 'to' | 'areas' | 'url' | 'unverified'> {
  dedupeKey: string;
  /** 会社に知らせた文（取り下げたものは入らない）。 */
  told: Pick<LawGap, 'title' | 'what' | 'from' | 'to' | 'areas' | 'url'> | null;
  /** 知らせた文を取り下げたことがあるか。 */
  retracted: boolean;
}

/** データベースの行を読む。 */
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
export const toLawGapRow = (r: any): LawGapRow => ({
  dedupeKey: r.dedupe_key, kind: r.kind, stage: r.stage, title: r.title, what: r.what, from: r.from_on, to: r.to_on, areas: r.areas, url: r.url, unverified: r.unverified, told: r.told ?? null, retracted: r.retracted,
});

const TELL = '会社に知らせる文を作って知らせると、その日付で出ます';

/**
 * 開発に回した変更を、会社の画面に出す形にする。出さないものは、わけを返す。
 *
 * @remarks 日付が来ているかは見ない（{@link lawGapDue}）。知らせた文があれば、運営者が確かめたその文だけを使う
 */
export function lawGapOf(r: LawGapRow): LawGap | { hidden: string } {
  const id = changeCode(r.dedupeKey);
  if (r.dedupeKey.startsWith('table:')) return { hidden: '毎年変わる表は、要る日を過ぎると自動で出ます' };
  const t = r.told;
  if (!t) {
    if (r.kind === 'law') return { hidden: `施行日が法令ごとに分かれるので、このままでは出ません。${TELL}` };
    if (r.stage !== 'promulgated' && r.stage !== 'effective') return { hidden: '公布されたと確かめられていません' };
    if (r.unverified.includes('日付')) return { hidden: `日付を元の文で確かめられていません。${TELL}` };
  }
  const from = t ? t.from : r.from;
  if (!from) return { hidden: `いつからかが分かりません。${TELL}` };
  const areas = (t?.areas.length ? t.areas : r.areas).filter((a): a is LawArea => a in LAW_AREA_LABELS && a !== 'other');
  if (areas.length === 0) return { hidden: `関わる機能が決まっていません。${TELL}` };
  // 確かめていない要約は会社に見せず、公式のページの題名だけにする
  const what = t ? t.what : r.unverified.length > 0 || r.retracted ? '' : r.what;
  return { id, title: t?.title ?? r.title, what, from, to: t ? t.to : r.to, areas, url: t?.url ?? r.url };
}

/** いま出すか（いつからが来ていて、いつまでを過ぎていない）。 */
export const lawGapDue = (g: Pick<LawGap, 'from' | 'to'>, today: string): boolean => g.from <= today && (!g.to || today <= g.to);

const monthText = (d: string) => `${Number(d.slice(0, 4))} 年 ${Number(d.slice(5, 7))} 月`;

/**
 * 時期を過ぎても新しくなっていない表と、予定のままの消費税の税率。見張りが動いていなくても分かる。
 *
 * @remarks 所得税の確定申告の表は出さない（申告の画面が、その年の申告書を作らずに伝えるため）
 */
export function tableGaps(book: LawBook, taxRates: TaxRateEntry[], today: string): LawGap[] {
  const tables = nextDues(book, today).filter((t) => t.dueOn <= today && t.id !== 'income-tax').map((t): LawGap => ({
    id: `table:${t.id}:${t.dueOn}`, title: `${t.label}（${monthText(t.dueOn)}からの版）`, what: '新しい版が、まだ入っていません。', from: t.dueOn, to: null, areas: t.areas, url: t.url,
  }));
  const taxes = lawTableStates(book, taxRates, today).filter((t) => t.state === 'late' && t.id.startsWith('tax:')).map((t): LawGap => ({
    id: t.id, title: t.label, what: '予定の始まりの日を過ぎましたが、まだ確定していないため、前の税率で計算しています。', from: t.from, to: null, areas: ['sales', 'inventory', 'expenses', 'accounting'], url: t.source,
  }));
  return [...tables, ...taxes];
}

/** 動かすのに要るもの。 */
export interface LawGapsDeps {
  /** 開発に回した変更を読む口。 */
  rows: () => Promise<LawGapRow[]>;
  /** 計算に使っている法令の表。 */
  book: LawBook;
  taxRates: () => Promise<TaxRateEntry[]>;
  /** クラウドの形か。クラウドではいまの状態だけを見て、本体に入れた分は使わない（もう直したものを出さないため）。 */
  cloud: boolean;
  logger?: Pick<Logger, 'warn'>;
  /** 本体に入れた分・直し終えた変更（自動テスト）。 */
  bundled?: LawGap[];
  handled?: HandledLawChange[];
  now?: () => Date;
}

/** 読み直すまでの長さ。 */
const TTL_MS = 5 * 60_000;

/** まだ対応していない変更を、いま出すものだけ並べる。 */
export class LawGaps {
  private live: LawGap[] = [];
  private readAt = -Infinity;

  constructor(private readonly deps: LawGapsDeps) {}

  /** @returns 古い順。どの会社にも同じ（会社に関わるかは {@link LawBulletinService.gaps} が選ぶ） */
  async list(): Promise<LawGap[]> {
    const now = this.deps.now?.() ?? new Date();
    if (now.getTime() - this.readAt >= TTL_MS) {
      this.readAt = now.getTime();
      try {
        this.live = (await this.deps.rows()).map(lawGapOf).filter((g): g is LawGap => !('hidden' in g));
      } catch (err) {
        // 前に読めたものを出し続ける（読めないあいだに、対応したように見せないため）
        this.deps.logger?.warn('law-gaps: 対応待ちの制度の変更を読めませんでした', { error: err instanceof Error ? err.message : String(err) });
      }
    }
    const today = new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
    const ids = new Set(this.live.map((g) => g.id));
    const bundled = this.deps.cloud ? [] : (this.deps.bundled ?? BUNDLED_LAW_GAPS).filter((g) => !ids.has(g.id));
    const fixed = new Set((this.deps.handled ?? HANDLED_LAW_CHANGES).map((h) => h.code));
    return [...bundled, ...this.live].filter((g) => !fixed.has(g.id) && lawGapDue(g, today))
      .concat(tableGaps(this.deps.book, await this.deps.taxRates(), today)).sort((a, b) => a.from.localeCompare(b.from));
  }
}
