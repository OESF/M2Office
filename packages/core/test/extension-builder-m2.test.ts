/**
 * @file 宣言で作る拡張機能の M2（使い捨てと定着）の単体テスト。
 *
 * 人が使った日を残すこと、その場限りで使っていない AI が作ったものを片付けて使えば戻すこと、
 * 作る前に似たものを探して使う・直すこと、繰り返しに気づいて先回りで用意することを確かめる。
 *
 * @see 仕様書 第50.19.6節、Q-407・Q-408
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extensionUseDay, mondayOf, parsePreparation, parseReuse, summarizeUse, type LlmProvider } from '../src/index.js';
import { DRAFT, fakeLlm, setup } from './builder-fixtures.js';

const admin = { userId: 'u-admin', admin: true };
const member = { userId: 'u-sato', admin: false };
const DAY = 86_400_000;

/** 推論に渡された言葉を覚える、決まった答えを返す推論。 */
function capturingLlm(answers: string[]): LlmProvider & { seen: string[] } {
  const llm = {
    name: 'fake',
    seen: [] as string[],
    async complete(req: { messages: { content: string }[] }) {
      llm.seen.push(req.messages.map((m) => m.content).join('\n'));
      return { text: answers.shift() ?? '{}', tokensUsed: 0 };
    },
  };
  return llm as unknown as LlmProvider & { seen: string[] };
}

/** 作った拡張機能の表の参照（表の処理に渡す）。 */
async function refOf(s: ReturnType<typeof setup>, extensionId: string, table: string) {
  const own = await s.builder.listOwn('t1', admin);
  assert.ok(own.some((e) => e.id === extensionId));
  const { loadExtensionFiles, decodeFiles } = await import('../src/index.js');
  const { registry } = await import('./builder-fixtures.js');
  const pkg = loadExtensionFiles(decodeFiles(s.privates.find((p) => p.extensionId === extensionId)!.files), registry, {}).pkg!;
  const tables = pkg.tables!;
  return { extensionId, extensionName: pkg.manifest.name, table: tables.find((t) => t.key === table)!, tables };
}

test('使った日のまとめ: 週の数・直近 30 日の日数・最後の日', () => {
  assert.equal(mondayOf('2026-12-10'), '2026-12-07');
  assert.equal(mondayOf('2026-12-07'), '2026-12-07');
  assert.equal(mondayOf('2026-12-13'), '2026-12-07');
  const u = summarizeUse('x', ['2026-10-01', '2026-11-20', '2026-12-08', '2026-12-10', '2026-12-10'], '2026-12-10');
  assert.deepEqual(u, { extensionId: 'x', lastDay: '2026-12-10', weeks: 3, days30: 3 });
  assert.equal(extensionUseDay(new Date('2026-12-09T15:30:00Z')), '2026-12-10', '日本時間の日付');
});

test('使った日: 人が表を読み書きした日だけを残し、決まりの読み書きは数えない', async () => {
  const s = setup();
  const made = await s.builder.build('t1', admin, '機材', fakeLlm([JSON.stringify(DRAFT)]));
  assert.ok(made.ok);
  const ref = await refOf(s, made.extensionId, 'equipment');
  await s.tables.search('t1', { userId: 'rule:x', admin: false, system: true }, ref);
  assert.equal(s.usage.days.length, 0, '決まりは数えない');
  await s.tables.create('t1', member, ref, { 機材の名前: 'プロジェクター' });
  await s.tables.search('t1', member, ref);
  assert.deepEqual(s.usage.days.map((d) => d.extensionId), [made.extensionId], '同じ日は 1 行');
});

test('片付ける: その場限りで 30 日使っていない AI が作ったものだけをメニューから外し、使えば戻る', async () => {
  const s = setup();
  const lend = await s.builder.build('t1', member, '機材', fakeLlm([JSON.stringify(DRAFT)]));
  const visit = await s.builder.build('t1', admin, '来客', fakeLlm([JSON.stringify({ ...DRAFT, name: 'visitors', title: '来客の受付' })]));
  const repair = await s.builder.build('t1', admin, '修理', fakeLlm([JSON.stringify({ ...DRAFT, name: 'repairs', title: '修理の受付' })]));
  assert.ok(lend.ok && visit.ok && repair.ok);
  // 人が書いたスキル（片付けない）
  const skill = '---\nname: memo\ndescription: メモ\nmetadata:\n  version: 1.0.0\n---\n本文';
  s.privates.push({ tenantId: 't1', extensionId: 'skill.memo', version: '1.0.0', files: { 'SKILL.md': Buffer.from(skill).toString('base64') }, sizeBytes: 1, importedBy: 'u-admin', importedAt: '' });
  s.installedRecords.push({ tenantId: 't1', extensionId: 'skill.memo', version: '1.0.0', consentedPermissions: {}, installedBy: 'u-admin', installedAt: new Date().toISOString(), enabled: true });
  const later = new Date(Date.now() + 31 * DAY);
  // 来客は 3 つの週に使った（定着）。修理は 10 日前に決まりが動いた
  for (const w of [3, 2, 1]) s.usage.days.push({ tenantId: 't1', extensionId: visit.extensionId, day: extensionUseDay(new Date(Date.now() - w * 7 * DAY)) });
  await s.firings.claim('t1', repair.extensionId, 'soon', 'r-1', 'x', new Date(later.getTime() - 10 * DAY).toISOString());

  const tidied = await s.lifecycle(fakeLlm([])).tidy('t1', later);
  assert.deepEqual(tidied, [lend.extensionId]);
  assert.ok(s.audits.includes('extension.tidy'));
  const note = s.notifications.filter((n) => n.title.includes('メニューから外しました'));
  assert.deepEqual(note.map((n) => n.userId), ['u-sato'], '作った人に知らせる');
  assert.match(note[0]!.body, new RegExp(`\\(/x/${lend.extensionId.replace('.', '\\.')}\\)`));
  assert.deepEqual(await s.lifecycle(fakeLlm([])).tidy('t1', later), [], '2 度目は何もしない');
  assert.equal((await s.builder.listOwn('t1', member)).find((e) => e.id === lend.extensionId)?.tidied, true);

  // 使えば戻る
  await s.tables.search('t1', member, await refOf(s, lend.extensionId, 'loans'));
  assert.equal((await s.usage.tidied('t1')).size, 0);
});

test('戻す: 秘書に名前で頼めば戻る。使えないものは戻せない', async () => {
  const s = setup();
  const made = await s.builder.build('t1', member, '機材', fakeLlm([JSON.stringify(DRAFT)]));
  assert.ok(made.ok);
  await s.usage.tidy('t1', made.extensionId, new Date().toISOString());
  const other = await s.builder.restore('t1', { userId: 'u-admin2', admin: false }, '機材の貸し出し');
  assert.equal(other.ok, false, '本人だけが使えるものは、ほかの人には見つからない');
  const back = await s.builder.restore('t1', member, '貸し出し');
  assert.ok(back.ok);
  assert.equal(back.restored, true);
  assert.equal(back.path, `/x/${made.extensionId}`);
  assert.ok(s.audits.includes('extension.restore'));
});

test('似たものを探す: 使えるものがあれば新しく作らず使い、片付けていれば戻す。新しく作ってと言えば探さない', async () => {
  const s = setup();
  const made = await s.builder.build('t1', admin, '機材', fakeLlm([JSON.stringify(DRAFT)]));
  assert.ok(made.ok);
  await s.usage.tidy('t1', made.extensionId, new Date().toISOString());
  const llm = capturingLlm([JSON.stringify({ reuse: { id: made.extensionId, revise: false, why: '同じ貸し出しの記録' } })]);
  const again = await s.builder.build('t1', admin, 'プロジェクターの貸し出しを記録したい', llm);
  assert.ok(again.ok, JSON.stringify(again));
  assert.equal(again.reused, 'use');
  assert.equal(again.extensionId, made.extensionId);
  assert.ok(again.changes.some((c) => c.includes('戻しました')));
  assert.equal(s.privates.length, 1, '新しく作らない');
  assert.equal((await s.usage.tidied('t1')).size, 0);
  assert.match(llm.seen[0]!, new RegExp(`頼んだ人が使えるクルー（データ）:\\n- ${made.extensionId.replace('.', '\\.')}: 機材の貸し出し`));

  const fresh = capturingLlm([JSON.stringify({ ...DRAFT, name: 'equipment-lending' })]);
  const second = await s.builder.build('t1', admin, '別に作って', fresh, { fresh: true });
  assert.ok(second.ok);
  assert.equal(second.reused, undefined);
  assert.equal(second.extensionId, 'skill.equipment-lending-2');
  assert.doesNotMatch(fresh.seen[0]!, /頼んだ人が使えるクルー/);
});

test('似たものを直す: 前の表・項目・名前が失われる直しになったら、前のものには触らず、新しく作る', async () => {
  const s = setup();
  const made = await s.builder.build('t1', admin, '機材', fakeLlm([JSON.stringify(DRAFT)]));
  assert.ok(made.ok);
  const before = JSON.stringify([...s.privates]);
  const keys = { ...DRAFT, name: 'warehouse-keys', title: '鍵の貸し出し' };
  // 似たものを作り替えようとする → 前のものは変えない → ひな形だけを見て、新しく作る
  const llm = capturingLlm([JSON.stringify({ reuse: { id: made.extensionId, revise: true } }), JSON.stringify(keys), JSON.stringify(keys)]);
  const built = await s.builder.build('t1', admin, '倉庫の鍵の貸し出しを管理する台帳を作って', llm);
  assert.ok(built.ok, JSON.stringify(built));
  assert.equal(built.reused, undefined);
  assert.equal(built.extensionId, 'skill.warehouse-keys');
  assert.equal(s.privates.length, 2);
  assert.equal(JSON.stringify([s.privates.find((p) => p.extensionId === made.extensionId)]), before, '前のものは 1 文字も変わらない');
  assert.doesNotMatch(llm.seen[2]!, /頼んだ人が使えるクルー（データ）/);

  const fewer = { ...DRAFT, tables: DRAFT.tables.map((t) => ({ ...t, fields: t.fields.filter((f) => f.key !== 'due') })) };
  const kept = await s.builder.build('t1', admin, '貸し出しを簡単にしたい', fakeLlm([
    JSON.stringify({ reuse: { id: made.extensionId, revise: true } }), JSON.stringify(fewer), JSON.stringify({ ...DRAFT, name: 'simple-lending' }),
  ]));
  assert.ok(kept.ok && kept.extensionId === 'skill.simple-lending', '項目が 1 つでも消えるなら、直さない');
  // 直す頼み（extensions.revise）では、これまでどおり外せる
  const cut = await s.builder.revise('t1', admin, made.extensionId, '返す予定日を外して', fakeLlm([JSON.stringify(fewer)]));
  assert.ok(cut.ok, JSON.stringify(cut));
});

test('似たものを直す: 直せる人なら直し、直せない人なら直さずに使って管理者だと伝える。一覧に無い ID は使わない', async () => {
  const s = setup();
  const made = await s.builder.build('t1', admin, '機材', fakeLlm([JSON.stringify(DRAFT)]));
  assert.ok(made.ok);
  const revised = await s.builder.build('t1', admin, '機材の貸し出しで返した日も残したい', fakeLlm([
    JSON.stringify({ reuse: { id: made.extensionId, revise: true } }), JSON.stringify(DRAFT),
  ]));
  assert.ok(revised.ok, JSON.stringify(revised));
  assert.equal(revised.reused, 'revise');
  assert.equal(revised.version, '1.1.0');

  const byMember = await s.builder.build('t1', member, '貸し出しに写真を足したい', fakeLlm([JSON.stringify({ reuse: { id: made.extensionId, revise: true } })]));
  assert.ok(byMember.ok);
  assert.equal(byMember.reused, 'use');
  assert.ok(byMember.changes.some((c) => c.includes('管理者')));
  assert.equal(byMember.version, '1.1.0', '直さない');

  assert.equal(parseReuse(JSON.stringify({ reuse: { id: 'skill.evil' } }), [made.extensionId]), null);
  const notListed = await s.builder.build('t1', admin, '修理', fakeLlm([JSON.stringify({ reuse: { id: 'skill.evil' } }), JSON.stringify({ ...DRAFT, name: 'repairs' })]));
  assert.ok(notListed.ok);
  assert.equal(notListed.extensionId, 'skill.repairs', '一覧に無い ID は使わず、作り直させる');
});

/** 月曜の 8 時（日本時間）。 */
const MONDAY = new Date('2026-12-07T08:00:00+09:00');

test('先回り: 繰り返しに気づいたら聞かずに本人だけの形で作り、社外へ送る道具は使わずに知らせる。週 1 回だけ', async () => {
  const s = setup();
  for (const d of ['2026-12-01', '2026-12-03', '2026-12-04']) {
    s.digests.push({ tenantId: 't1', userId: 'u-admin', day: d, summary: `来客の山田様を記録してと頼まれた（${d}）`, compartment: null, createdAt: '' });
  }
  const lc = s.lifecycle(capturingLlm([]));
  assert.equal(await lc.prepareDue('t1', new Date('2026-12-07T06:00:00+09:00')), false, '月曜の 7 時より前は見ない');
  assert.equal(await lc.prepareDue('t1', MONDAY), true);

  const llm = capturingLlm([
    JSON.stringify({ request: '来客を記録する受付簿を作って。来た日時と相手と用件を残したい', why: '最近、来客の記録をよく頼まれています' }),
    JSON.stringify({ ...DRAFT, name: 'visitors', title: '来客の受付', tools: ['gmail.send', 'tasks.create'] }),
  ]);
  const made = await s.lifecycle(llm).prepare('t1', MONDAY);
  assert.equal(made.length, 1);
  assert.equal(made[0]!.userId, 'u-admin');
  assert.match(llm.seen[0]!, /会話の要約（データ。古い順）:\n2026-12-01: 来客の山田様/);
  // 本人だけ（管理者でも）・社外へ送る道具は使わない・入れる
  assert.deepEqual(s.settings().access.scopes['skill.visitors'], { groups: [], users: ['u-admin'] });
  const skill = new TextDecoder().decode(Buffer.from(s.privates.find((p) => p.extensionId === 'skill.visitors')!.files['ROLE.md']!, 'base64'));
  assert.match(skill, /tasks\.create/);
  assert.doesNotMatch(skill, /gmail\.send/);
  assert.doesNotMatch(llm.seen[1]!, /gmail\.send/, '社外へ送る道具は見せない');
  assert.ok(s.installed.some((i) => i.startsWith('skill.visitors@')));
  const note = s.notifications.find((n) => n.title.includes('用意しました'));
  assert.equal(note?.userId, 'u-admin');
  assert.match(note!.body, /\(\/x\/skill\.visitors\)/);
  assert.ok(s.audits.includes('extension.prepare') && s.audits.includes('extension.prepare-check'));
  assert.equal(await lc.prepareDue('t1', new Date(MONDAY.getTime() + 3_600_000)), false, '同じ週は 2 度見ない');
  assert.equal((await s.versions.recentNotes('t1', '用意した: ', 5))[0]?.note.startsWith('用意した: 来客を記録する'), true);

  // 翌週: 前に用意した頼みを見せる
  const next = capturingLlm([JSON.stringify({ request: null })]);
  assert.equal(await lc.prepareDue('t1', new Date(MONDAY.getTime() + 7 * DAY)), true);
  assert.deepEqual(await s.lifecycle(next).prepare('t1', new Date(MONDAY.getTime() + 7 * DAY + 3_600_000)), []);
  assert.match(next.seen[0]!, /前に先回りで用意した頼み（データ。同じものは作らない）:\n- 来客を記録する受付簿/);
  assert.match(next.seen[0]!, /- 来客の受付（表: 機材・貸し出し）/, 'いま使えるものとして見せる');
});

test('先回り: 学ぶことを止めた人・要約が少ない人・推論が使えない会社では見ない', async () => {
  const s = setup();
  for (const d of ['2026-12-01', '2026-12-03', '2026-12-04']) s.digests.push({ tenantId: 't1', userId: 'u-sato', day: d, summary: '点検を記録した', compartment: null, createdAt: '' });
  s.digests.push({ tenantId: 't1', userId: 'u-admin2', day: '2026-12-04', summary: '点検を記録した', compartment: null, createdAt: '' });
  s.learningOff.add('u-sato');
  const llm = capturingLlm([JSON.stringify({ request: '点検の記録を作って' })]);
  assert.deepEqual(await s.lifecycle(llm).prepare('t1', MONDAY), []);
  assert.equal(llm.seen.length, 0);
  const stub = { name: 'stub', complete: async () => ({ text: '', tokensUsed: 0 }) } as unknown as LlmProvider;
  s.learningOff.clear();
  assert.deepEqual(await s.lifecycle(stub).prepare('t1', MONDAY), []);
  assert.ok(s.audits.includes('extension.prepare-check'), '見たことの印は残す');
  assert.deepEqual(parsePreparation('{"request": null}'), null);
  assert.deepEqual(parsePreparation('{"request": " 点検の記録 ", "why": "よく頼まれる"}'), { request: '点検の記録', why: 'よく頼まれる' });
});
