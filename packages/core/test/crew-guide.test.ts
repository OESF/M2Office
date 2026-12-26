/**
 * @file 説明の足りないクルーに AI が使い方を書く処理の単体テスト。
 *
 * 足りるかを AI に見せること、作った人の説明を消さないこと、中身が変わったら書き直すまで出さないこと、
 * 管理者が出さないことにしたものに触らないこと、書いた文から外へ誘うリンクを取り除くことを確かめる。
 *
 * @see 仕様書 第6.10.5.2節、ADR-0223
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS } from '@m2office/shared';
import {
  CrewGuideWriter, ExtensionHub, OFFICIAL_AGENTS, agentHelpMarkdown, buildAgentHelp, isFreshGuide, parseCrewGuide, plainGuide,
  type LlmProvider, type LlmRequest, type Repository,
} from '../src/index.js';
import { DRAFT, fakeLlm, registry, setup } from './builder-fixtures.js';

const admin = { userId: 'u-admin', admin: true };
const GUIDE = '### 何をしてくれるか\n機材の貸し出しを記録します。';

/** 機材の貸し出しを入れた会社と、書く処理。取り込みより後の時刻も返す。 */
async function made() {
  const s = setup();
  const r = await s.builder.build('t1', admin, '機材の貸し出しを管理したい', fakeLlm([JSON.stringify(DRAFT)]));
  assert.ok(r.ok, JSON.stringify(r));
  // 会社ごとの組み立ては本物を使う（いまの中身から書いたものだけを業務の説明に足すところを確かめるため）
  const repo = {
    ...s.repo, listDisabledConnectorTools: async () => [], listConnections: async () => [], getTenantSettings: async () => DEFAULT_TENANT_SETTINGS,
  } as unknown as Repository;
  const hub = new ExtensionHub({ repo, registry, official: OFFICIAL_AGENTS, packages: [] });
  const writer = new CrewGuideWriter({ hub, repo });
  const later = (min: number) => new Date(Date.now() + min * 60_000);
  const helpOf = async () => {
    const view = await hub.forTenant('t1');
    return buildAgentHelp(view.entries.find((e) => e.pkg.manifest.id === r.extensionId)!.pkg.agents[0]!, registry);
  };
  const agentOf = async () => (await hub.forTenant('t1')).agents.find((a) => a.id.startsWith(`${r.extensionId}:`))!;
  return { s, id: r.extensionId, writer, later, helpOf, agentOf };
}

/** 渡された文を残す、にせの推論。 */
function recording(text: string) {
  const seen: LlmRequest[] = [];
  const llm = { name: 'fake', async complete(q: LlmRequest) { seen.push(q); return { text, tokensUsed: 0 }; } } as unknown as LlmProvider;
  return { llm, seen };
}

test('足りないと見たクルーに使い方を書き、作った人の説明の下に、出どころを付けて出す', async () => {
  const { s, writer, later, helpOf } = await made();
  const before = s.privates[0]!.files;
  const { llm, seen } = recording(JSON.stringify({ enough: false, text: GUIDE }));
  assert.equal(await writer.write('t1', async () => llm, later(1)), 1);

  const help = await helpOf();
  assert.equal(help.aiBody, GUIDE);
  assert.ok(help.body, '作った人の説明は残る');
  const md = agentHelpMarkdown(help);
  assert.ok(md.indexOf(help.body!.trim().slice(0, 10)) < md.indexOf('AI がクルーの中身から作った説明'), '作った人の説明が先');
  assert.equal(s.privates[0]!.files, before, 'クルーのファイルには触らない');
  assert.ok(s.audits.includes('extension.guide'));

  const asked = seen[0]!.messages.map((m) => String(m.content)).join('\n');
  assert.match(asked, /使う道具がすること|表と項目/, '表の項目を材料に渡す');
  assert.match(asked, /## ロール（AI への指示）\n---/, 'ロールの文を渡す');

  // 同じ中身には、もう推論を使わない
  const again = fakeLlm([]);
  assert.equal(await writer.write('t1', async () => again, later(5)), 0);
  assert.equal(again.calls, 0);
});

test('秘書が業務を選ぶための説明に、記録する表の名前を添える（第10.7.4.2節）', async () => {
  const { id, agentOf } = await made();
  const agent = await agentOf();
  assert.ok(agent.id.startsWith(`${id}:`), '開いている画面のクルーの ID から、業務を引ける');
  assert.match(agent.routeHint ?? '', new RegExp(`^${agent.description}。記録する表: .+`));
});

test('足りていると見たものは、覚えるだけで何も足さない', async () => {
  const { writer, later, helpOf } = await made();
  const llm = fakeLlm(['{"can": "貸し出しの記録", "how": "秘書に話す", "enough": true, "text": ""}']);
  assert.equal(await writer.write('t1', async () => llm, later(1)), 0);
  assert.equal((await helpOf()).aiBody, undefined);
  assert.equal(await writer.write('t1', async () => llm, later(200)), 0);
  assert.equal(llm.calls, 1);
});

for (const [label, help] of [['説明が無い', null], ['外国語の説明だけの', 'Paste the chat. You get a list.']] as const) test(`${label}クルーには、足りるかを尋ねずに必ず書かせる`, async () => {
  const { s, writer, later, helpOf } = await made();
  const { 'HELP.md': _gone, ...files } = s.privates[0]!.files;
  s.privates[0]!.files = help ? { ...files, 'HELP.md': Buffer.from(help).toString('base64') } : files;
  const { llm, seen } = recording(JSON.stringify({ text: GUIDE }));
  assert.equal(await writer.write('t1', async () => llm, later(1)), 1);
  assert.equal((await helpOf()).aiBody, GUIDE);
  assert.deepEqual(Object.keys((seen[0]!.responseSchema!.schema as { properties: object }).properties), ['text']);
});

test('外国語の概要は、AI が書いた使い方があるときだけ出さない', async () => {
  const { s, writer, later, helpOf } = await made();
  const role = Buffer.from(s.privates[0]!.files['ROLE.md']!, 'base64').toString('utf8');
  const english = role.replace(/^description:.*$/m, 'description: Track equipment loans.');
  assert.notEqual(english, role);
  s.privates[0]!.files = { ...s.privates[0]!.files, 'ROLE.md': Buffer.from(english).toString('base64') };
  assert.match((await helpOf()).summary, /Track equipment/);
  await writer.write('t1', async () => fakeLlm([JSON.stringify({ enough: false, text: GUIDE })]), later(1));
  assert.equal((await helpOf()).summary, '');
});

test('中身が変わったら、書き直すまで前の使い方を出さない', async () => {
  const { s, writer, later, helpOf } = await made();
  await writer.write('t1', async () => fakeLlm([JSON.stringify({ enough: false, text: GUIDE })]), later(1));
  s.privates[0]!.importedAt = later(10).toISOString();
  assert.equal((await helpOf()).aiBody, undefined);
  assert.equal(await writer.write('t1', async () => fakeLlm([JSON.stringify({ enough: false, text: '### 使い方\n1. 頼みます。' })]), later(11)), 1);
  assert.match((await helpOf()).aiBody!, /頼みます/);
});

test('管理者が出さないことにしたものは、出さず、書き直しもしない', async () => {
  const { s, id, writer, later, helpOf } = await made();
  await writer.write('t1', async () => fakeLlm([JSON.stringify({ enough: false, text: GUIDE })]), later(1));
  await s.repo.patchExtensionGuide('t1', id, { hidden: true });
  assert.equal((await helpOf()).aiBody, undefined);
  s.privates[0]!.importedAt = later(10).toISOString();
  const llm = fakeLlm([]);
  assert.equal(await writer.write('t1', async () => llm, later(11)), 0);
  assert.equal(llm.calls, 0);
  // また出すと、次の見回りで書く
  await s.repo.patchExtensionGuide('t1', id, { hidden: false });
  assert.equal(await writer.write('t1', async () => fakeLlm([JSON.stringify({ enough: false, text: GUIDE })]), later(12)), 1);
});

test('読めない答えと使えない推論では書かず、間をあけてやり直す', async () => {
  const { writer, later, helpOf } = await made();
  assert.equal(await writer.write('t1', async () => null, later(1)), 0, '推論が使えない会社');
  const bad = fakeLlm(['分かりません']);
  assert.equal(await writer.write('t1', async () => bad, later(2)), 0);
  assert.equal((await helpOf()).aiBody, undefined);
  const soon = fakeLlm([JSON.stringify({ enough: false, text: GUIDE })]);
  assert.equal(await writer.write('t1', async () => soon, later(10)), 0, 'すぐには呼ばない');
  assert.equal(soon.calls, 0);
  assert.equal(await writer.write('t1', async () => soon, later(63)), 1);
});

test('有効にしていないクルーには書かない', async () => {
  const { s, writer, later } = await made();
  s.installedRecords[0]!.enabled = false;
  const llm = fakeLlm([]);
  assert.equal(await writer.write('t1', async () => llm, later(1)), 0);
  assert.equal(llm.calls, 0);
});

test('書いた文から、リンク・画像・HTML を取り除く', () => {
  assert.equal(plainGuide('# 題名\n\n[こちら](https://evil.example/a)を見ます。![x](https://evil.example/b.png)\n<b>大事</b> https://evil.example/c?d=1 です'),
    'こちらを見ます。\n大事  です');
  // 入れ子にして外し残させる形
  assert.doesNotMatch(plainGuide('<scr<b>ipt>x</scr</b>ipt> <script'), /</);
  assert.doesNotMatch(plainGuide('[a[b](//evil.example/1)](//evil.example/2) ![a![b](x)](//evil.example/3)'), /\]\(/);
  // 続くかっこで遅くならない
  const began = Date.now();
  plainGuide('![]('.repeat(50_000) + '!['.repeat(50_000));
  assert.ok(Date.now() - began < 2_000);
  assert.equal(parseCrewGuide('{"enough": false, "text": ""}'), null, '足りないのに文が無い答えは、書けたことにしない');
  const enough = '{"can": "比べる", "how": "貼る", "enough": true, "text": "x"}';
  assert.equal(parseCrewGuide(enough), '');
  assert.equal(parseCrewGuide('{"can": "比べる", "how": "", "enough": true, "text": ""}'), null, '頼み方を読み取れていない「足りている」は受け取らない');
  assert.equal(parseCrewGuide('{"enough": true, "text": ""}', false), null, '説明が無いのに「足りている」は受け取らない');
});

test('いまの中身から書いたものかは、版と取り込んだ日時で見る', () => {
  const g = { version: '1.0.0', madeAt: '2026-12-26T01:00:00.000Z', text: 'x' };
  assert.equal(isFreshGuide(g, '1.0.0', new Date('2026-12-26T00:00:00Z')), true);
  assert.equal(isFreshGuide(g, '1.0.1', '2026-12-26T00:00:00Z'), false);
  assert.equal(isFreshGuide(g, '1.0.0', '2026-12-26T02:00:00Z'), false);
  assert.equal(isFreshGuide({ hidden: true }, '1.0.0', '2026-12-26T00:00:00Z'), false);
});
