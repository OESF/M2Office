/**
 * @file 承認の画面の言葉の単体テスト（仕様書 第6.2.4.1節・第6.2.5節）。
 *
 * 却下の理由がだれに伝わるか・書くと続くかの言い分けと、だれがいつ判断したかの 1 行を確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decisionText, rejectReasonField } from '../src/approval-text.js';

test('却下の理由の欄は、だれに伝わるかと、書くと続くかを示す', () => {
  assert.match(rejectReasonField({ requestedBy: '高橋 健' }).placeholder, /^高橋 健さんに伝わります/);
  assert.match(rejectReasonField({ requestedBy: '' }).placeholder, /^頼んだ人に伝わります/, '名前が見つからないときは、推測しない');
  assert.doesNotMatch(rejectReasonField({ requestedBy: null }).placeholder, /伝わります/, '自分の依頼では、伝える相手がいない');
  const resumable = rejectReasonField({ requestedBy: null, resumable: true });
  assert.equal(resumable.label, '直してほしいこと');
  assert.match(resumable.placeholder, /もう一度承認を待ちます。空なら、ここで終わります/);
});

test('実行の詳細に、だれがいつ判断したかと却下の理由を出す', () => {
  const when = () => '12/26 10:00';
  const d = (over: object) => ({ runStepId: 's', decision: 'rejected', decidedBy: '鈴木 美咲', decidedAt: 'x', comment: null, ...over });
  assert.equal(decisionText(d({ comment: '共有先が違います' }), {}, when), '鈴木 美咲さんが 12/26 10:00 に却下（共有先が違います）');
  assert.equal(decisionText(d({}), {}, when), '鈴木 美咲さんが 12/26 10:00 に却下');
  assert.equal(decisionText(d({ decision: 'approved' }), {}, when), '鈴木 美咲さんが 12/26 10:00 に承認');
  assert.match(decisionText(d({ decidedBy: null, comment: '長いわけ' }), { expired: true }, when), /^期限切れ/);
  assert.match(decisionText(undefined, { automatic: true }, when), /^自動で通過/);
  assert.equal(decisionText(undefined, null, when), '判断の記録がありません');
});
