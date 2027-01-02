/**
 * @file Google Workspace だけでできる基本の業務の単体テスト（仕様書 第9.5.5.2節、ADR-0035）。
 *
 * どれも公式に入り、定義の検証を通り、送らない・共有しない（危険度は read か draft、承認は無い）ことを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RISK_ORDER } from '@m2office/shared';
import { BUILTIN_TOOLS, OFFICIAL_AGENTS, ToolRegistry, validateDefinition } from '../src/index.js';

const registry = new ToolRegistry();
for (const t of BUILTIN_TOOLS) registry.register(t);

const IDS = ['meeting-prep', 'reply-followup', 'document-draft', 'sheet-builder', 'slides'];

test('基本の業務は公式に入り、定義の検証を通る', () => {
  for (const id of IDS) {
    const def = OFFICIAL_AGENTS.find((a) => a.id === id);
    assert.ok(def, `${id} が公式にある`);
    assert.doesNotThrow(() => validateDefinition(def, registry), id);
    assert.ok(def.help?.summary, `${id} にヘルプがある`);
  }
});

test('公式の業務は、すべて定義の検証を通る（通らない業務は、頼まれるたびに始められずに止まる）', () => {
  const broken = OFFICIAL_AGENTS.flatMap((def) => {
    try { validateDefinition(def, registry); return []; } catch (err) { return [`${def.id}: ${(err as Error).message}`]; }
  });
  assert.deepEqual(broken, []);
});

test('基本の業務は送らない・社外に共有しない（ツールは read か draft、承認は無い。スライドの会社の中の共有だけは write-internal）', () => {
  for (const id of IDS) {
    const def = OFFICIAL_AGENTS.find((a) => a.id === id)!;
    for (const name of def.tools) {
      const risk = registry.get(name)!.risk;
      // スライドの作成は、頼まれれば会社の中（Workspace のドメイン）で閲覧の共有をする（第9.4.2節「作ったスライドの扱い」）
      if ((id === 'slides' && name === 'slides.share') || (id === 'document-draft' && name === 'docs.share') || (id === 'sheet-builder' && name === 'sheets.share')) { assert.equal(risk, 'write-internal'); continue; }
      assert.ok(RISK_ORDER[risk] <= RISK_ORDER.draft, `${id} の ${name}（${risk}）は下書きまで`);
    }
    assert.ok(!def.steps.some((s) => s.type === 'approval'), `${id} に承認は無い`);
  }
});

test('公式の業務の絵は重ならない', () => {
  const faces = OFFICIAL_AGENTS.map((a) => a.face);
  assert.equal(new Set(faces).size, faces.length);
});

test('会議の準備: ほかの参加者とのやり取りだけでメールを探し、関係の無いお知らせを並べず、見出しは番号を付けない（第9.5.5.2節。第 0.555.1 版）', () => {
  const def = OFFICIAL_AGENTS.find((a) => a.id === 'meeting-prep')!;
  const gather = def.steps.find((s) => s.id === 'gather')!.instruction!;
  const write = def.steps.find((s) => s.id === 'write')!.instruction!;
  // 本人のアドレスを除くのと、検索の式を組み立てるのは、道具の側（google-tools.test.ts で確かめる）
  assert.match(gather, /gmail\.with_people に参加者のアドレス/);
  assert.ok(!/from:|to:|newer_than:/.test(gather), '検索の式は推論に書かせない');
  assert.match(gather, /人の名前だけの題名では探さない/);
  assert.match(write, /関係するメールは見つかりませんでした/);
  assert.match(write, /銀行・カード・買い物・SNS/);
  assert.ok(!/^\d\. /m.test(write), '見出しを番号の並びにしない');
  assert.match(write, /^- 会議: /m);
  assert.match(write, /^- 関係するメールの要点: .*\[件名\]\(url\)/m, '元のメールを開けるリンクを付ける（第 0.821.0 版）');
});

test('表の作成: メールは本文まで読み、添付にしか無い値は推測せずに書き残す（第9.5.5.2節。第 0.822.0 版）', () => {
  const def = OFFICIAL_AGENTS.find((a) => a.id === 'sheet-builder')!;
  const collect = def.steps.find((s) => s.id === 'collect')!;
  assert.ok(collect.tools!.includes('gmail.search') && collect.tools!.includes('gmail.get'), '探す道具だけでは、本文の初めの数行しか読めない');
  assert.ok(!def.steps.find((s) => s.id === 'build')!.tools!.includes('gmail.get'));
  assert.match(collect.instruction!, /gmail\.get で 1 通ずつ読む/);
  assert.match(collect.instruction!, /添付ファイルにある/);
  assert.match(collect.instruction!, /省かずに書き出す/, '長い結果が削られても、値が次の段に残るように');
});

test('公式の業務は、版を 1 のままにする（更新の前からの承認待ち・定時の実行・版を省いた呼び出しが、業務を見つけられなくなるため）', () => {
  assert.deepEqual(OFFICIAL_AGENTS.filter((a) => a.version !== 1).map((a) => `${a.id}: ${a.version}`), []);
});
