/**
 * @file まだ対応していない制度の変更を、使う機能の画面の上に 1 行で出す（仕様書 第59.7.1節、ADR-0209）。
 *
 * 無ければ何も出さない。押すと、何が・いつから変わったかと、公式のページへのリンクが開く。
 */

import { useEffect, useState } from 'react';
import type { LawArea, LawGap } from '@m2office/shared';
import { api } from './api.js';
import { openHelp } from './help.js';

/** 画面ごとの、関わるところ。 */
const AREAS: Record<string, LawArea[]> = {
  sales: ['sales'], inventory: ['inventory'], expenses: ['expenses'], accounting: ['accounting'], soleAccounting: ['accounting'], hr: ['payroll', 'social', 'yearend', 'labor'],
};
/** 読み直すまでの長さ（サーバーも 5 分ごとに読み直す）。 */
const TTL_MS = 5 * 60_000;
let kept: { at: number; rows: LawGap[] } = { at: 0, rows: [] };

const day = (d: string) => `${Number(d.slice(0, 4))} 年 ${Number(d.slice(5, 7))} 月 ${Number(d.slice(8, 10))} 日`;

/**
 * 開いている画面に関わる、まだ対応していない変更。
 *
 * @param screen 開いている画面の種類（`View` の `kind`）
 */
export function LawGapNote({ screen }: { screen: string }) {
  const areas = AREAS[screen];
  const [rows, setRows] = useState(kept.rows);
  useEffect(() => {
    if (!areas || Date.now() - kept.at < TTL_MS) return;
    // 読めなくても、画面の仕事は止めない（次に開いたときにもう一度読む）
    api.lawGaps().then((r) => { kept = { at: Date.now(), rows: r.rows }; setRows(r.rows); }).catch(() => undefined);
  }, [areas]);
  const mine = areas ? rows.filter((g) => g.areas.some((a) => areas.includes(a))) : [];
  if (mine.length === 0) return null;
  return (
    <details className="suspended-banner law-gap" key={screen}>
      <summary><strong>この変更に、まだ対応していません: {mine[0]!.title}{mine.length > 1 && ` ほか ${mine.length - 1} 件`}</strong></summary>
      <ul>{mine.map((g) => (
        <li key={g.id}>
          <strong>{g.title}</strong>（{day(g.from)}から{g.to && `${day(g.to)}まで`}）
          {g.what && <div>{g.what}</div>}
          {g.url && <a href={g.url} target="_blank" rel="noreferrer">公式のページを開く</a>}
        </li>
      ))}</ul>
      <button className="link-btn" onClick={() => openHelp('faq-law-gap')}>どうすればよいか</button>
    </details>
  );
}
