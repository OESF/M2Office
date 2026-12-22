/**
 * @file 宣言で作る拡張機能の M4（書き出し・ひな形・会社が出す・一般のスキルの当て直し）のテスト。
 *
 * @see 仕様書 第50.19.10節（Q-416〜Q-418）
 */

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  adaptSignals, decodeFiles, leftoverProblems, licenseAllowsAdaptation, loadExtensionFiles, loadTemplates, parseGithubFolderUrl, parseSkill, parseTemplatePick,
  ExtensionHub, readExtensionDir, templateSummaries, templateUpdate, type ExtensionFiles, type ExtensionPackage,
} from '../src/index.js';
import { withTemplateEffect } from '../src/index.js';
import { isCrewIcon } from '@m2office/shared';
import { DRAFT, fakeLlm, registry, setup } from './builder-fixtures.js';

const root = join(import.meta.dirname, '..', '..', '..', 'extensions');
const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array | undefined) => (b ? new TextDecoder().decode(b) : '');
const ADMIN = { userId: 'u-admin', admin: true };
const SATO = { userId: 'u-sato', admin: false };

/** 公式のひな形（リポジトリの extensions/templates/）。 */
function officialTemplates(): ExtensionPackage[] {
  return loadTemplates(root, registry).packages;
}

/** ひな形の版を変えた写し（ひな形の版が上がったときを試す）。 */
function bumped(pkg: ExtensionPackage, version: string): ExtensionPackage {
  return { ...pkg, manifest: { ...pkg.manifest, version } };
}

test('公式のひな形を読み込む（ID は template.{名前}・表か入口を持つ）', () => {
  const { packages, errors } = loadTemplates(root, registry);
  assert.deepEqual(errors, []);
  assert.equal(packages.length, 7);
  for (const p of packages) {
    assert.match(p.manifest.id, /^template\.[a-z0-9-]+$/);
    assert.ok((p.tables?.length ?? 0) > 0 || (p.triggers?.length ?? 0) > 0, p.manifest.id);
  }
  // 問い合わせの窓口係は、社外の人を受けるメールの窓口を持つ（第54.5.3節）
  const clerk = packages.find((p) => p.manifest.id === 'template.inquiry-clerk')!;
  assert.deepEqual(clerk.triggers, [{ key: 'inbox', name: 'お問い合わせの窓口', kind: 'mail', address: 'toiawase', agent: 'template.inquiry-clerk:inquiry-clerk', external: true }]);
  // 訪問先の台帳は場所の項目を持つ（地図に並ぶ。第50.19.9節）
  const visits = packages.find((p) => p.manifest.id === 'template.visit-places')!;
  assert.ok(visits.tables!.some((t) => t.fields.some((f) => f.type === 'location')));
});

test('推論がひな形を選ぶ答えを読み分ける（一覧に無い ID は使わない）', () => {
  assert.deepEqual(parseTemplatePick('{"template":{"id":"template.visitor-log","revise":false,"why":"合う"}}', ['template.visitor-log']), { id: 'template.visitor-log', revise: false, why: '合う' });
  assert.equal(parseTemplatePick('{"template":{"id":"template.nothing","revise":true}}', ['template.visitor-log']), null);
  assert.equal(parseTemplatePick(JSON.stringify(DRAFT), ['template.visitor-log']), null);
});

test('クルーの時間: 作るときに AI が見積もった時間を前書きに書き、写したクルーはひな形の値を借りる（第6.7.12節）', async () => {
  const t = setup([], { templates: officialTemplates() });
  const llm = fakeLlm([JSON.stringify({ ...DRAFT, effect: { work: '台帳を開いて書き、期限を見る', before: 9, after: 1 } })]);
  const r = await t.builder.build('t1', ADMIN, '台帳を作りたい', llm);
  assert.ok(r.ok, JSON.stringify(r));
  const files = new Map(Object.entries(t.privates[0]!.files).map(([k, v]) => [k, Buffer.from(v, 'base64')])) as ExtensionFiles;
  assert.equal((parseSkill(dec(files.get('ROLE.md'))).frontmatter['metadata'] as Record<string, string>)['m2office-effect'], '台帳を開いて書き、期限を見る | 9 | 1');
  const made = loadExtensionFiles(files, registry, {}).pkg!.agents[0]!;
  assert.deepEqual(made.help?.effect, { work: '台帳を開いて書き、期限を見る', before: 9, after: 1 });
  // 自分の値があれば、ひな形の値で上書きしない。無ければ借りる。知らないひな形なら決まっていないまま
  assert.equal(withTemplateEffect(made, 'template.equipment-lending').help?.effect?.before, 9);
  const plain = officialTemplates().find((p) => p.manifest.id === 'template.equipment-lending')!.agents[0]!;
  assert.equal(plain.help?.effect, undefined);
  assert.equal(withTemplateEffect(plain, 'template.equipment-lending').help?.effect?.before, 8);
  assert.equal(withTemplateEffect(plain, 'template.nai').help?.effect, undefined);
});

test('ひな形が合えば、直さずに写す（推論は 1 回。写しの元を書く）', async () => {
  const t = setup([], { templates: officialTemplates() });
  const llm = fakeLlm([JSON.stringify({ template: { id: 'template.equipment-lending', revise: false, why: '機材の貸し出しそのもの' } })]);
  const r = await t.builder.build('t1', ADMIN, '機材の貸し出しを管理したい', llm);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(llm.calls, 1);
  assert.equal(r.extensionId, 'skill.equipment-lending');
  assert.equal(r.template, '機材・備品の貸し出し');
  assert.ok(r.changes.some((c) => c.includes('ひな形の「機材・備品の貸し出し」をもとに')));
  const files = new Map(Object.entries(t.privates[0]!.files).map(([k, v]) => [k, Buffer.from(v, 'base64')])) as ExtensionFiles;
  const meta = parseSkill(dec(files.get('ROLE.md'))).frontmatter['metadata'] as Record<string, string>;
  assert.equal(meta['m2office-copied-from'], 'template.equipment-lending@1.1.0');
  // ひな形のアイコンも写る（第54.8.3節）
  assert.equal(meta['m2office-icon'], 'box');
  assert.equal(meta['m2office-built'], 'true');
  assert.equal(meta['m2office-id'], 'skill.equipment-lending');
  // 決まりと評価のケースも写る
  assert.ok(files.has('rules/due-soon.json'));
  assert.ok(t.installed.includes('skill.equipment-lending@1.0.0'));
  assert.ok(t.audits.includes('extension.build'));
});

test('ひな形を頼みに合わせて直すときは、写しの元を残したまま下書きを作り直す', async () => {
  const t = setup([], { templates: officialTemplates() });
  const revised = { ...DRAFT, name: 'whatever', summary: 'ひな形に返す予定日の知らせを足しました' };
  const llm = fakeLlm([JSON.stringify({ template: { id: 'template.equipment-lending', revise: true, why: '項目を足す' } }), JSON.stringify(revised)]);
  const r = await t.builder.build('t1', SATO, '機材の貸し出しを管理したい。修理に出した日も残したい', llm);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(llm.calls, 2);
  assert.equal(r.extensionId, 'skill.equipment-lending');
  assert.equal(r.scope, 'me');
  const skill = Buffer.from(t.privates[0]!.files['ROLE.md']!, 'base64').toString('utf8');
  assert.match(skill, /m2office-copied-from: "template\.equipment-lending@1\.1\.0"/);
});

test('新しく作ってと言われたら、ひな形を見せない', async () => {
  const t = setup([], { templates: officialTemplates() });
  const llm = fakeLlm([JSON.stringify(DRAFT)]);
  const r = await t.builder.build('t1', ADMIN, '機材の貸し出しを管理したい', llm, { fresh: true });
  assert.ok(r.ok);
  assert.equal(r.template, undefined);
  assert.doesNotMatch(Buffer.from(t.privates[0]!.files['ROLE.md']!, 'base64').toString('utf8'), /m2office-copied-from/);
});

test('管理者は「配布元から追加」でひな形を写して入れる（推論を使わない）。管理者でなければ断る', async () => {
  const t = setup([], { templates: officialTemplates() });
  const denied = await t.builder.copyTemplate('t1', SATO, 'template.visitor-log');
  assert.equal(denied.ok, false);
  const r = await t.builder.copyTemplate('t1', ADMIN, 'template.visitor-log');
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.extensionId, 'skill.visitor-log');
  assert.ok(t.audits.includes('extension.copy_template'));
  // 2 回写すと、名前を分ける
  const again = await t.builder.copyTemplate('t1', ADMIN, 'template.visitor-log');
  assert.ok(again.ok);
  assert.equal(again.extensionId, 'skill.visitor-log-2');
  assert.deepEqual(t.builder.listTemplates().map((x) => x.id).sort(), officialTemplates().map((p) => p.manifest.id).sort());
});

test('ひな形の版が上がると、写しは変えずに新しい版があることだけを出す', async () => {
  const templates = officialTemplates();
  const t = setup([], { templates });
  await t.builder.copyTemplate('t1', ADMIN, 'template.visitor-log');
  let own = await t.builder.listOwn('t1', ADMIN);
  assert.deepEqual(own.find((e) => e.id === 'skill.visitor-log')!.template, { name: '来客と電話の受付簿', version: '1.1.0', latest: null });
  const i = templates.findIndex((p) => p.manifest.id === 'template.visitor-log');
  templates[i] = bumped(templates[i]!, '1.2.0');
  own = await t.builder.listOwn('t1', ADMIN);
  assert.equal(own.find((e) => e.id === 'skill.visitor-log')!.template!.latest, '1.2.0');
  assert.equal(templateUpdate({ id: 'template.visitor-log', version: '1.1.0' }, templates), '1.2.0');
  // 写したものは変わらない
  assert.equal(own.find((e) => e.id === 'skill.visitor-log')!.version, '1.0.0');
});

test('直す頼みのとき、ひな形の新しい版があれば見せて、写しの元の版を上げる', async () => {
  const templates = officialTemplates();
  const t = setup([], { templates });
  await t.builder.copyTemplate('t1', ADMIN, 'template.equipment-lending');
  const i = templates.findIndex((p) => p.manifest.id === 'template.equipment-lending');
  templates[i] = bumped(templates[i]!, '1.2.0');
  const seen: string[] = [];
  const llm = fakeLlm([JSON.stringify({ ...DRAFT, name: 'equipment-lending', summary: '置き場所の選択肢を足しました' })]);
  const orig = llm.complete.bind(llm);
  llm.complete = async (req: { messages: { content: string }[] }) => { seen.push(...req.messages.map((m) => m.content)); return orig(req as never); };
  const r = await t.builder.revise('t1', ADMIN, 'skill.equipment-lending', '置き場所を選べるようにして', llm as never);
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(seen.some((c) => c.includes('新しい版 1.2.0')));
  assert.ok(r.changes.some((c) => c.includes('新しい版 1.2.0 を見ながら')));
  const skill = Buffer.from(t.privates.find((p) => p.extensionId === 'skill.equipment-lending')!.files['ROLE.md']!, 'base64').toString('utf8');
  assert.match(skill, /m2office-copied-from: "template\.equipment-lending@1\.2\.0"/);
  // 推論がアイコンを書かなければ、前の版のアイコンのまま（第54.8.3節）
  assert.match(skill, /m2office-icon: box/);
});

test('書き出せるのは直せる人だけ。書き出したことを監査ログに残す', async () => {
  const t = setup();
  const built = await t.builder.build('t1', SATO, '機材の貸し出しを管理したい', fakeLlm([JSON.stringify(DRAFT)]));
  assert.ok(built.ok);
  const mine = await t.builder.exportFiles('t1', SATO, built.extensionId);
  assert.ok(mine.ok);
  assert.ok(mine.files.has('ROLE.md') && mine.files.has('tables/loans.json'));
  assert.ok(t.audits.includes('extension.export'));
  const other = await t.builder.exportable('t1', { userId: 'u-other', admin: false }, built.extensionId);
  assert.equal(other.ok, false);
  const admin = await t.builder.exportable('t1', ADMIN, built.extensionId);
  assert.ok(admin.ok);
});

test('会社の情報が残っていれば機械でも見つける（*.example のアドレスは一般の例として許す）', () => {
  const info = { names: ['ひかり工房', 'hikari-kobo'], people: [{ name: '佐藤', email: 's@x.example' }] };
  const texts = new Map([
    ['SKILL.md', 'ひかり工房の機材を管理する'],
    ['HELP.md', '問い合わせは info@hikari.test か 03-1234-5678 へ'],
    ['evals/cases.json', '{"request":"田中さんに貸した","note":"user@example.example"}'],
  ]);
  const p = leftoverProblems(texts, info);
  assert.ok(p.some((x) => x.startsWith('SKILL.md') && x.includes('会社の名前')));
  assert.ok(p.some((x) => x.startsWith('HELP.md') && x.includes('メールアドレス')));
  assert.ok(p.some((x) => x.startsWith('HELP.md') && x.includes('電話番号')));
  assert.ok(!p.some((x) => x.startsWith('evals/')));
  // 会社の実際の値は書かない
  assert.ok(!p.some((x) => x.includes('ひかり工房') || x.includes('hikari.test')));
});

test('コミュニティに公開: AI が会社の情報を除いて点検し、管理者が承認したときだけ運営の受け付けに置く', async () => {
  const t = setup();
  const built = await t.builder.build('t1', ADMIN, '機材の貸し出しを管理したい', fakeLlm([JSON.stringify({ ...DRAFT, help: 'ひかり工房の機材の台帳です。' })]));
  assert.ok(built.ok);
  // 管理者でなければ断る
  assert.equal((await t.builder.prepareShare('t1', SATO, built.extensionId, fakeLlm([]))).ok, false);
  // 1 回目の答えに会社の名前が残っていれば、直させる
  const dirty = { ...DRAFT, help: 'ひかり工房の機材の台帳です。', removed: [] };
  const clean = { ...DRAFT, help: '会社の機材の台帳です。', removed: ['会社の名前を「会社」に置き換えた'], changed: ['頼み方の例の人を一般の例に直した'], examples: ['プロジェクターを貸した'] };
  const llm = fakeLlm([JSON.stringify(dirty), JSON.stringify(clean), JSON.stringify({ concerns: ['HELP.md に外の URL があります'] })]);
  const r = await t.builder.prepareShare('t1', ADMIN, built.extensionId, llm);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(llm.calls, 3, '除く推論 2 回と、インジェクションの点検 1 回');
  assert.deepEqual(r.removed, ['会社の名前を「会社」に置き換えた']);
  assert.deepEqual(r.review, ['HELP.md に外の URL があります']);
  assert.equal(t.shares.submitted.length, 0, '承認の前は送らない');
  const draft = await t.builder.shareDraft('t1', ADMIN, r.draftId);
  assert.ok(draft);
  assert.match(draft.skill, /m2office-id: community\.equipment-lending/);
  assert.match(draft.skill, /author: "M2Office の利用者"/);
  assert.doesNotMatch(draft.help, /ひかり工房/);
  assert.equal(draft.ownWork, false);
  // 作った人の名前は承認の画面で入れたものを載せる
  const sent = await t.builder.submitShare('t1', ADMIN, r.draftId, { author: '  機材 <係> ' });
  assert.ok(sent.ok);
  assert.equal(sent.author, '機材 係');
  assert.equal(t.shares.submitted.length, 1);
  assert.equal(t.shares.submitted[0]!.author, '機材 係');
  const sentRole = new TextDecoder().decode(decodeFiles(t.shares.submitted[0]!.files).get('ROLE.md'));
  assert.match(sentRole, /author: "機材 係"/);
  assert.match(sentRole, /^license: Apache-2.0$/m, '承認の画面に出したライセンスで載る');
  assert.deepEqual(t.shares.submitted[0]!.review, ['HELP.md に外の URL があります']);
  assert.equal(t.shares.drafts.length, 0);
  assert.ok(t.audits.includes('extension.share_template'));
});

test('コミュニティに公開: ローカルの形は断り、ファイルから取り込んだものは「自分たちで書いた」と確かめてから出す', async () => {
  const onsite = setup([], { deployment: 'onsite' });
  const built = await onsite.builder.build('t1', ADMIN, '機材の貸し出しを管理したい', fakeLlm([JSON.stringify(DRAFT)]));
  assert.ok(built.ok);
  const r = await onsite.builder.prepareShare('t1', ADMIN, built.extensionId, fakeLlm([]));
  assert.equal(r.ok, false);
  assert.match(r.ok ? '' : r.reason, /GitHub/);

  const t = setup();
  const skill = '---\nname: notes\ndescription: メモを書く\n---\n# メモ\n\nメモを書く。';
  const imported = await t.builder.importPackage('t1', ADMIN, new Map([['SKILL.md', enc(skill)]]), skill.length, { kind: 'file' });
  assert.ok(imported.ok);
  const r2 = await t.builder.prepareShare('t1', ADMIN, imported.extensionId, fakeLlm([]));
  assert.equal(r2.ok, false);
  assert.equal(r2.ok ? false : r2.needsOwnWork, true);
  const own = await t.builder.prepareShare('t1', ADMIN, imported.extensionId, fakeLlm([JSON.stringify({ concerns: [] })]), { ownWork: true });
  assert.ok(own.ok, JSON.stringify(own));
  assert.deepEqual(own.review, []);
  const d = await t.builder.shareDraft('t1', ADMIN, own.draftId);
  assert.equal(d?.ownWork, true);

  // 会社の情報が残っていれば、書き直さずに断る（「編集」で直してもらう）
  const leaky = '---\nname: notes2\ndescription: メモを書く\n---\n# メモ\n\nひかり工房のメモを書く。';
  const imported2 = await t.builder.importPackage('t1', ADMIN, new Map([['SKILL.md', enc(leaky)]]), leaky.length, { kind: 'file' });
  assert.ok(imported2.ok);
  const r3 = await t.builder.prepareShare('t1', ADMIN, imported2.extensionId, fakeLlm([]), { ownWork: true });
  assert.equal(r3.ok, false);
  assert.ok(!r3.ok && r3.problems?.some((x) => x.includes('会社の名前')));
});

test('コミュニティから下げる: 載せたものだけを、理由を添えて運営に頼む', async () => {
  const t = setup();
  const built = await t.builder.build('t1', ADMIN, '機材の貸し出しを管理したい', fakeLlm([JSON.stringify(DRAFT)]));
  assert.ok(built.ok);
  assert.equal((await t.builder.withdrawShare('t1', SATO, '機材の貸し出し', '古くなった')).ok, false, '管理者だけ');
  assert.equal((await t.builder.withdrawShare('t1', ADMIN, '機材の貸し出し', ' ')).ok, false, '理由が要る');
  const no = await t.builder.withdrawShare('t1', ADMIN, '機材の貸し出し', '古くなった');
  assert.ok(!no.ok && no.reason.includes('載っていません'));
  t.shares.published.add(built.extensionId);
  const r = await t.builder.withdrawShare('t1', ADMIN, '機材の貸し出し', '古くなった');
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(t.shares.withdrawals, [{ extensionId: built.extensionId, reason: '古くなった', by: ADMIN.userId }]);
  const again = await t.builder.withdrawShare('t1', ADMIN, '機材の貸し出し', '古くなった');
  assert.ok(!again.ok && again.reason.includes('もう頼んであります'));
});

test('GitHub のフォルダの URL は、公開のリポジトリの tree の形だけを受け付ける', () => {
  assert.deepEqual(parseGithubFolderUrl('https://github.com/acme/skills/tree/main/skills/csv-log'), { owner: 'acme', repo: 'skills', ref: 'main', path: 'skills/csv-log' });
  assert.equal(parseGithubFolderUrl('http://github.com/acme/skills/tree/main/x'), null);
  assert.equal(parseGithubFolderUrl('https://gitlab.example/acme/skills/tree/main/x'), null);
  assert.equal(parseGithubFolderUrl('https://github.com/acme/skills/blob/main/SKILL.md'), null);
  // `..` は URL の段階で解かれ、リポジトリの外には出ない
  assert.deepEqual(parseGithubFolderUrl('https://github.com/acme/skills/tree/main/../x'), { owner: 'acme', repo: 'skills', ref: 'x', path: '' });
});

test('当て直すのは改変を認めるライセンスか、書いていないものだけ', () => {
  assert.ok(licenseAllowsAdaptation(''));
  assert.ok(licenseAllowsAdaptation('MIT'));
  assert.ok(licenseAllowsAdaptation('Apache-2.0'));
  assert.ok(licenseAllowsAdaptation('MIT OR Apache-2.0'));
  assert.equal(licenseAllowsAdaptation('Proprietary. LICENSE.txt has complete terms'), false);
  assert.equal(licenseAllowsAdaptation('All rights reserved'), false);
});

/** GitHub の API と生の中身を返す偽の fetch。 */
function fakeGithub(files: Record<string, string>): typeof fetch & { urls: string[] } {
  const urls: string[] = [];
  const f = (async (input: string | URL) => {
    const url = String(input);
    urls.push(url);
    const api = /^https:\/\/api\.github\.com\/repos\/acme\/skills\/contents\/(.*)\?ref=main$/.exec(url);
    if (api) {
      const dir = decodeURIComponent(api[1]!);
      const names = Object.keys(files).filter((p) => p.startsWith(`${dir}/`));
      const children = new Map<string, { type: string; size: number }>();
      for (const p of names) {
        const rest = p.slice(dir.length + 1);
        const [head, ...tail] = rest.split('/');
        children.set(head!, tail.length > 0 ? { type: 'dir', size: 0 } : { type: 'file', size: files[p]!.length });
      }
      if (children.size === 0) return new Response('{}', { status: 404 });
      return Response.json([...children].map(([name, c]) => ({
        type: c.type, name, path: `${dir}/${name}`, size: c.size,
        download_url: c.type === 'file' ? `https://raw.githubusercontent.com/acme/skills/main/${dir}/${name}` : null,
      })));
    }
    const raw = /^https:\/\/raw\.githubusercontent\.com\/acme\/skills\/main\/(.*)$/.exec(url);
    if (raw && files[raw[1]!] !== undefined) return new Response(files[raw[1]!]);
    return new Response('not found', { status: 404 });
  }) as typeof fetch & { urls: string[] };
  f.urls = urls;
  return f;
}

const CSV_SKILL = [
  '---', 'name: csv-log', 'description: 打ち合わせの記録を CSV に書き足す', 'license: MIT', 'allowed-tools: Bash, Read, Write', '---',
  '# 打ち合わせの記録', '', '打ち合わせが終わったら `scripts/append.py` を Bash で動かし、meetings.csv に日付・相手・内容を書き足す。',
].join('\n');

test('GitHub から取り込み、手元の道具とプログラムを M2Office の表と道具に当て直す（プログラムは動かさない）', async () => {
  const gh = fakeGithub({ 'skills/csv-log/SKILL.md': CSV_SKILL, 'skills/csv-log/scripts/append.py': 'import csv\n# 書き足す' });
  const t = setup([], { fetch: gh });
  const adapted = {
    instructions: '# 打ち合わせの記録\n\n打ち合わせが終わったら、打ち合わせの表に日付・相手・内容を足す。',
    tools: ['docs.create_draft', 'shell.run'],
    tables: [{ key: 'meetings', name: '打ち合わせ', scope: 'shared', fields: [{ key: 'day', name: '日付', type: 'date' }, { key: 'who', name: '相手', type: 'text' }, { key: 'body', name: '内容', type: 'longtext' }] }],
    cannot: ['CSV のファイルへの書き足し（表に記録します）'],
    summary: 'CSV への書き足しを表にしました',
  };
  const llm = fakeLlm([JSON.stringify(adapted)]);
  const r = await t.builder.importGithub('t1', ADMIN, 'https://github.com/acme/skills/tree/main/skills/csv-log', llm);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.extensionId, 'skill.csv-log');
  assert.ok(r.adapted?.ok, JSON.stringify(r.adapted));
  // 読みに行ったのは GitHub の決まった宛先だけ
  assert.ok(gh.urls.every((u) => u.startsWith('https://api.github.com/') || u.startsWith('https://raw.githubusercontent.com/')));
  // 当て直した版は次の版。元の名前と版（指紋）・ライセンスを残す
  const rec = t.privates.find((p) => p.extensionId === 'skill.csv-log')!;
  assert.equal(rec.version, '1.1.0');
  const skill = Buffer.from(rec.files['ROLE.md']!, 'base64').toString('utf8');
  const { frontmatter: fm, body } = parseSkill(skill);
  const meta = fm['metadata'] as Record<string, string>;
  assert.match(meta['m2office-adapted-from']!, /^csv-log@[0-9a-f]{8}$/);
  assert.equal(fm['license'], 'MIT');
  assert.match(body, /## M2Office ではできないこと/);
  // 一覧に無い道具（shell.run）は使わない。表の道具は足す
  const tools = fm['allowed-tools'] as string[];
  assert.ok(!tools.includes('shell.run') && !tools.includes('Bash'));
  assert.ok(tools.includes('x.skill.csv-log.meetings.create'));
  // プログラムは保存しない
  assert.ok(!('scripts/append.py' in rec.files));
  assert.ok(t.audits.includes('extension.import') && t.audits.includes('extension.adapt'));
  // 当て直した版も検証を通る
  const pkg = loadExtensionFiles(new Map(Object.entries(rec.files).map(([k, v]) => [k, new Uint8Array(Buffer.from(v, 'base64'))])), registry, {}).pkg;
  assert.ok(pkg?.tables?.some((x) => x.key === 'meetings'));
});

test('改変を認めないライセンスのスキルは、そのまま取り込み当て直さない', async () => {
  const skill = CSV_SKILL.replace('license: MIT', 'license: Proprietary');
  const gh = fakeGithub({ 'skills/csv-log/SKILL.md': skill, 'skills/csv-log/scripts/append.py': 'print(1)' });
  const t = setup([], { fetch: gh });
  const llm = fakeLlm([]);
  const r = await t.builder.importGithub('t1', ADMIN, 'https://github.com/acme/skills/tree/main/skills/csv-log', llm);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(llm.calls, 0);
  assert.equal(r.adapted?.ok, false);
  assert.equal(t.privates.find((p) => p.extensionId === 'skill.csv-log')!.version, '1.0.0');
});

test('印の付いたもの（AI が作った・当て直した）は当て直しの相手にしない', () => {
  const built = new Map([['SKILL.md', enc('---\nname: x\ndescription: d\nallowed-tools: Bash\nmetadata:\n  m2office-built: "true"\n---\n# x')]]);
  assert.equal(adaptSignals(built, new Map()), null);
  const plain = new Map([['SKILL.md', enc('---\nname: x\ndescription: d\n---\n# x\n\n手順を書く。')]]);
  assert.equal(adaptSignals(plain, plain), null);
});

test('GitHub から取り込むのは管理者だけ', async () => {
  const t = setup([], { fetch: fakeGithub({}) });
  const r = await t.builder.importGithub('t1', SATO, 'https://github.com/acme/skills/tree/main/skills/csv-log');
  assert.equal(r.ok, false);
});

test('ひな形のファイルは作る係が作る形と同じ（読み直すと同じ表になる）', () => {
  for (const p of officialTemplates()) {
    const files = readExtensionDir(p.dir!);
    const again = loadExtensionFiles(files, registry, {});
    assert.deepEqual(again.problems, [], p.manifest.id);
    assert.deepEqual((again.pkg!.tables ?? []).map((x) => x.key), (p.tables ?? []).map((x) => x.key));
    assert.deepEqual(again.pkg!.triggers ?? [], p.triggers ?? [], '入口も読み直して同じ');
    assert.match(dec(files.get('ROLE.md')), /author: "M2Office のひな形"/);
  }
});

test('公式とひな形はアイコンの名前を持ち、アイコンの無い写しは元のひな形のものを借りる（第54.8.3節）', () => {
  const templates = officialTemplates();
  assert.ok(templates.length > 0 && templates.every((p) => isCrewIcon(p.manifest.icon_name)), templates.map((p) => `${p.manifest.id}:${p.manifest.icon_name}`).join(' '));
  assert.deepEqual(templateSummaries(templates).find((x) => x.id === 'template.visitor-log')?.iconName, 'phone');
  const hub = { templatePackages: () => templates, officialPackages: () => [] as ExtensionPackage[] };
  const iconOf = (m: Partial<ExtensionPackage['manifest']>) =>
    ExtensionHub.prototype.iconNameOf.call(hub as never, { ...templates[0]!, manifest: { ...templates[0]!.manifest, icon_name: undefined, copied_from: undefined, ...m } });
  // 前の版から写したもの（アイコンを持たない）は、元のひな形のアイコンを出す
  assert.equal(iconOf({ copied_from: { id: 'template.visitor-log', version: '1.0.1' } }), 'phone');
  // 自分のアイコンがあればそちら
  assert.equal(iconOf({ icon_name: 'car', copied_from: { id: 'template.visitor-log', version: '1.0.1' } }), 'car');
  // 写しでなく、アイコンも無ければ頭の 1 文字（null）
  assert.equal(iconOf({}), null);
});
