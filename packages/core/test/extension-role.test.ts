/**
 * @file クルーのロール（ROLE.md）の読み込みと書き出しの単体テスト（仕様書 第12.1.2節、ADR-0161）。
 *
 * - ROLE.md のものはそのまま読む。一般のスキル（SKILL.md）も受け付け、中では ROLE.md として持つ
 * - 両方あるものは「どちらか 1 つ」と断る
 * - ZIP・1 つのファイル・保存の形（前に SKILL.md で取り込んだもの）のどれからでも ROLE.md になる
 * - 取り込んで保存するものは ROLE.md
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { BUILTIN_TOOLS, ToolRegistry, decodeFiles, encodeFiles, loadExtensionFiles, toRoleFiles, unpackExtension } from '../src/index.js';
import { setup } from './builder-fixtures.js';

const enc = (s: string) => new TextEncoder().encode(s);
const registry = new ToolRegistry();
for (const t of BUILTIN_TOOLS) registry.register(t);
const TEXT = ['---', 'name: visitor-desk', 'description: 来客を記録する', 'metadata:', '  m2office-id: skill.visitor-desk', '---', '# 来客の受付', '', '来客を記録する。', ''].join('\n');

test('ROLE.md はそのまま読み、SKILL.md もロールとして読む。両方あれば断る', () => {
  const role = loadExtensionFiles(new Map([['ROLE.md', enc(TEXT)]]), registry);
  assert.deepEqual(role.problems, []);
  assert.equal(role.pkg!.manifest.name, '来客の受付');
  assert.ok(role.keep!.has('ROLE.md'));

  const skill = loadExtensionFiles(new Map([['SKILL.md', enc(TEXT)]]), registry);
  assert.deepEqual(skill.problems, []);
  assert.ok(skill.keep!.has('ROLE.md') && !skill.keep!.has('SKILL.md'), '中では ROLE.md として持つ');

  const both = loadExtensionFiles(new Map([['ROLE.md', enc(TEXT)], ['SKILL.md', enc(TEXT)]]), registry);
  assert.equal(both.pkg, null);
  assert.match(both.problems[0]!, /ROLE\.md と SKILL\.md の両方があります/);
  assert.match(loadExtensionFiles(new Map([['HELP.md', enc('# x')]]), registry).problems[0]!, /ROLE\.md（または SKILL\.md）がありません/);

  const given = new Map([['SKILL.md', enc(TEXT)], ['HELP.md', enc('# x')]]);
  const moved = toRoleFiles(given);
  assert.deepEqual([...moved.keys()], ['ROLE.md', 'HELP.md']);
  assert.ok(given.has('SKILL.md'), 'もとの集まりは変えない');
});

test('ZIP・1 つのファイル・前の保存の形のどれからでも ROLE.md になる', async () => {
  const zip = new JSZip();
  zip.file('visitor-desk/SKILL.md', TEXT);
  zip.file('visitor-desk/HELP.md', '# 来客');
  const fromZip = await unpackExtension(new Uint8Array(await zip.generateAsync({ type: 'uint8array' })));
  assert.deepEqual(fromZip.problems, []);
  assert.ok(fromZip.files.has('ROLE.md') && !fromZip.files.has('SKILL.md'));

  const roleZip = new JSZip();
  roleZip.file('visitor-desk/ROLE.md', TEXT);
  const fromRoleZip = await unpackExtension(new Uint8Array(await roleZip.generateAsync({ type: 'uint8array' })));
  assert.ok(fromRoleZip.files.has('ROLE.md'), 'ROLE.md のフォルダの ZIP もフォルダを外して読む');

  const single = await unpackExtension(enc(TEXT));
  assert.deepEqual([...single.files.keys()], ['ROLE.md']);

  const stored = decodeFiles(encodeFiles(new Map([['SKILL.md', enc(TEXT)]])));
  assert.deepEqual([...stored.keys()], ['ROLE.md'], '前に SKILL.md で取り込んだものも ROLE.md として読む');
});

test('取り込んで保存するものは ROLE.md', async () => {
  const t = setup();
  const r = await t.builder.importPackage('t1', { userId: 'u-admin', admin: true }, new Map([['SKILL.md', enc(TEXT)]]), 100, { kind: 'file' });
  assert.ok(r.ok);
  assert.deepEqual(Object.keys(t.privates[0]!.files).filter((k) => k.endsWith('.md')), ['ROLE.md']);
});
