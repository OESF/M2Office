/**
 * @file スマホで続けて読んだロットの数え方（仕様書 第29.25.2節）のテスト。ロットごとに数えること、合計の打ち直し、記録する順を確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addRead, recordOrder, setTotal, totalOf, type ReadLot } from '../src/inventory-lots.js';

const A = { lot: 'A', expiresOn: '2099-06-30' };
const B = { lot: 'B', expiresOn: '2099-01-31' };
const text = (lots: ReadLot[]) => lots.map((l) => `${l.lot ?? '-'}:${l.qty}`).join(',');

test('同じロットは足し、違うロットは分けて数える', () => {
  const lots = [A, A, B, A].reduce<ReadLot[]>((l, r) => addRead(l, r), []);
  assert.equal(text(lots), 'A:3,B:1');
  assert.equal(totalOf(lots), 4);
  assert.equal(text(addRead(addRead([], {}), {})), '-:2', 'ロットの無いバーコード');
});

test('合計を打ち直すと、最後に読んだロットから増減する', () => {
  const lots: ReadLot[] = [{ ...A, qty: 3 }, { ...B, qty: 2 }];
  assert.equal(text(setTotal(lots, 7)), 'A:3,B:4');
  assert.equal(text(setTotal(lots, 4)), 'A:3,B:1');
  assert.equal(text(setTotal(lots, 2)), 'A:2', '足りない分は前のロットから引き、0 になった行は消す');
  assert.equal(text(setTotal([{ qty: 1 }], 2.5)), '-:2.5');
  assert.equal(text(setTotal([{ qty: 1 }], 0)), '-:0');
});

test('使用期限の近いロットから記録する', () => {
  assert.equal(text(recordOrder([{ ...A, qty: 1 }, { qty: 1 }, { ...B, qty: 1 }, { lot: 'C', qty: 0 }])), 'B:1,A:1,-:1');
});
