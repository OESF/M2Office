/**
 * @file 個人事業主の、所得税にかかわる期限の計算（仕様書 第61.12節、ADR-0206）。確定申告・予定納税・青色申告の申請・専従者給与の届出・開業届。
 *
 * 推論に日を決めさせない。副作用を持たない。**ここの一覧は、事業主本人と、本人が許した人にだけ見せる**（予定納税が要ることだけでも、前の年の税額のおよそが分かる）。
 * 消費税と償却資産は `deadlines.ts`（帳簿の期限）。
 */

import { bkMonthEnd, bkShiftMonth, type BkDeadlineSaved } from '@m2office/shared';
import { NO_DEADLINE, deadlineList, sortDeadlines, type DeadlineRow } from './deadlines.js';
import { SOLE_DEADLINES as RULE } from './law/deadlines.js';

const yen = (n: number): string => `${n.toLocaleString('ja-JP')} 円`;

/** 期限を決めるのに要る、事業主の事実。 */
export interface IncomeDeadlineFacts {
  today: string;
  /** 帳簿のある年ごとの、確定申告の期限・振替納税の日（分からなければ空）・「確定申告」で入れた出した日 */
  returns: { year: number; due: string; transferOn: string; filed: string | null; /** 次の年に繰り越す赤字がある（前の年の分だけ、申告の時期に見る） */ loss?: boolean }[];
  /** 前の年の申告納税額（出した日を入れたときに控えた額）。分からなければ `null` */
  priorTax: number | null;
  filing: 'blue' | 'white';
  /** 事業を始めた日 */
  openedOn: string | null;
  /** 家族の従業員の給与。`undeclared` は届け出た額が無いまま払っている、`over` は届け出た額より多く払った月がある */
  family: { undeclared: boolean; over: boolean };
  saved: Map<string, BkDeadlineSaved>;
}

/** `n` か月後の同じ日。無い日なら、月の終わり。 */
export function monthsLater(day: string, n: number): string {
  const month = bkShiftMonth(day.slice(0, 7), n);
  const same = `${month}-${day.slice(8)}`;
  return same <= bkMonthEnd(month) ? same : bkMonthEnd(month);
}

/** 青色申告の申請の期限: その年の 3 月 15 日。1 月 16 日以後の開業なら、開業から 2 か月。 */
export const blueDue = (year: number, openedOn: string | null): string => (openedOn && openedOn.startsWith(`${year}-`) && openedOn >= `${year}-${RULE.newFrom}` ? monthsLater(openedOn, RULE.newMonths) : `${year}-${RULE.noticeOn}`);

/** 事業主の期限の一覧を作る（過ぎて済んでいないものが先頭。ほかは日の順）。 */
export function buildIncomeDeadlines(f: IncomeDeadlineFacts): DeadlineRow[] {
  const { rows, push } = deadlineList(f);
  const now = Number(f.today.slice(0, 4));
  const saved = (key: string) => f.saved.get(key) ?? NO_DEADLINE;

  for (const r of f.returns) push('income-return', `income-return:${r.year}-12`, r.due, `${r.year} 年の分です。納める期限も同じ日です`, {
    owner: true, ...(r.filed ? { state: 'done' as const, on: r.filed, marks: false } : {}),
    ...(r.loss ? { miss: '次の 3 年に繰り越せるはずの赤字が、使えなくなるおそれがあります' } : f.filing === 'blue' ? { miss: '加算税と延滞税がかかり、青色申告特別控除も 10 万円に減ります' } : {}),
    notes: [...(r.loss ? ['赤字を次の年に繰り越すための申告です。納める税金が無くても、期限までに必ず出してください'] : []), ...(r.transferOn ? [`振替納税を頼んでいれば、引き落としは ${Number(r.transferOn.slice(5, 7))} 月 ${Number(r.transferOn.slice(8))} 日です`] : []), '税金が戻る方は、年が明けたら出せます'],
  });

  // ---- 予定納税（今年の分だけ。来年の分は、今年の申告で決まる） ----
  if (f.priorTax !== null && f.priorTax >= RULE.prepayLine) RULE.prepayOn.forEach(([month, day], i) => push('prepay', `prepay:${now}-${month}`, `${now}-${day}`, '前の年の所得税の額から見ると、予定納税が要ります', {
    owner: true, title: `所得税の予定納税（第 ${i + 1} 期）`,
    notes: [`1 回の目安は ${yen(Math.floor(f.priorTax! / 300) * 100)}です。正しい額は、税務署から 6 月に届く通知書にあります`, '今年のもうけが大きく減りそうなら、額を減らす申請ができます。期限は納める日より前なので、早めに税務署に確かめてください', '納めた額は、次の確定申告の「予定納税・住民税・開業」に入れます'],
  }));

  // ---- 開業届 ----
  const opened = f.openedOn && f.openedOn >= RULE.openingFrom ? Number(f.openedOn.slice(0, 4)) : null;
  if (opened) push('opening', `opening:${opened}-12`, `${opened + 1}-${RULE.returnOn}`, `${opened} 年に事業を始めたためです`, { owner: true });

  for (const y of [now, now + 1]) {
    // ---- 青色申告の申請 ----
    const key = `blue:${y}-12`;
    const isNew = !!f.openedOn?.startsWith(`${y}-`);
    if (f.filing === 'white' || isNew || saved(key).status) push('blue', key, blueDue(y, f.openedOn), isNew ? 'この年に始めた事業を青色申告にするには、申請が要ります' : f.filing === 'white' ? `「設定」が白色申告です。出すと、${y} 年の分から青色申告にできます` : '入れた記録があります', {
      owner: true, again: `${y + 1}-${RULE.noticeOn}`, miss: `${y} 年の分は白色申告になり、最高 65 万円の控除も、赤字の繰り越しも使えません`,
      notes: f.filing === 'white' ? ['出した後も、前の年の申告を終えるまで、「設定」は白色申告のままにしてください'] : [],
    });
  }

  // ---- 家族の従業員の給与の届出（いちばん近いものだけ） ----
  if (f.filing === 'blue') {
    const y = f.today <= `${now}-${RULE.noticeOn}` ? now : now + 1;
    if (f.family.undeclared || f.family.over || saved(`family:${y}-12`).status) push('family', `family:${y}-12`, `${y}-${RULE.noticeOn}`, f.family.undeclared ? '家族に給与を払っていますが、届け出た額が「設定」にありません。新しく働き始めた家族の分は、働き始めてから 2 か月以内に出します' : f.family.over ? '届け出た額より多く払った月があります。額を上げるときは、決めたらすぐに変更の届出を出します' : '入れた記録があります', {
      owner: true, again: `${y + 1}-${RULE.noticeOn}`, notes: ['届け出たら、「設定」の家族の従業員に、届け出た額を入れてください'],
    });
  }
  return sortDeadlines(rows);
}
