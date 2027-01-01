/**
 * @file 「法人にしたら」の図の目盛りと、初めに見せる文のテスト。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BkCompanyView } from '@m2office/shared';
import { companyLead, companyScale } from '../src/company-figures.js';

test('縦の目盛りは、0 円と両方の線をすべて入れる', () => {
  for (const rows of [[[-190_000, null], [8_000_000, 8_870_000]], [[1, 2], [3, 4]], [[500_000, null], [900_000, null]]] as [number, number | null][][]) {
    const s = companyScale(rows.map(([sole, company], n) => ({ profit: (n + 1) * 500_000, sole, company })));
    const all = rows.flat().filter((n): n is number => n !== null);
    assert.ok(s.min <= Math.min(0, ...all) && s.max >= Math.max(...all), JSON.stringify(s));
    assert.ok(s.ticks.includes(0) && s.ticks.length >= 3 && s.ticks.length <= 7, JSON.stringify(s));
  }
});

test('初めの 1 文は、数字と分かれ目だけを言い、勧めない', () => {
  const view = (three: number, crossing: number | null) => ({ scenes: [0, 1, 2].map(() => ({ profit: 5_400_000, three })), crossing, line: [{ profit: 12_000_000 }] }) as unknown as BkCompanyView;
  assert.equal(companyLead(view(-655_283, 6_700_000)), '1 年の利益が 540 万円なら、3 年の手元のお金は、個人のままのほうが 66 万円ほど多くなります。分かれ目は、1 年の利益 670 万円ほどです。');
  assert.match(companyLead(view(20_000, null)), /ほとんど変わりません。利益が 1,200 万円までの範囲では/);
  for (const t of [companyLead(view(900_000, 1_000_000)), companyLead(view(-900_000, null))]) assert.doesNotMatch(t, /べき|おすすめ|得/);
});
