/**
 * @file 入れたクルーのアイコンを会社で選ぶ処理と、アイコンの無いクルーに AI が選ぶ処理の単体テスト。
 *
 * 会社のアイコンはクルーのファイルの外に持ち、版を上げず、選べない名前は断り、空にすると戻ること。
 * AI が選ぶのはアイコンの無いクルーだけで、選べない名前は捨て、会社のアイコンがあるものには触らないことを確かめる。
 *
 * @see 仕様書 第54.8.3節、Q-497、ADR-0167
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, guessCrewIcon, type InstalledExtension } from '@m2office/shared';
import {
  ExtensionHub, OFFICIAL_AGENTS, consentSnapshot, draftToFiles, loadExtensionFiles, parseIconPicks, type ExtensionDraft, type Repository,
} from '../src/index.js';

import { DRAFT, fakeLlm, registry, setup } from './builder-fixtures.js';

const admin = { userId: 'u-admin', admin: true };
const member = { userId: 'u-sato', admin: false };

/** 機材の貸し出しを管理者が作った状態（アイコンは無い）。 */
async function made() {
  const s = setup();
  const r = await s.builder.build('t1', admin, '機材の貸し出しを管理したい', fakeLlm([JSON.stringify(DRAFT)]));
  assert.ok(r.ok, JSON.stringify(r));
  return { s, id: r.extensionId };
}

test('会社のアイコン: ファイルの外に持ち、版を上げず、空にすると外す', async () => {
  const { s } = await made();
  const before = s.privates[0]!.files;
  const r = await s.builder.setIcon('t1', admin, '機材の貸し出し', 'car');
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.icon, 'car');
  assert.equal(s.installedRecords[0]!.iconName, 'car');
  assert.equal(s.privates[0]!.files, before, 'クルーのファイルには触らない');
  assert.equal(s.installedRecords[0]!.version, '1.0.0', '版を上げない');
  assert.ok(s.audits.includes('extension.icon'));

  const back = await s.builder.setIcon('t1', admin, '機材の貸し出し', '');
  assert.ok(back.ok);
  assert.equal(back.previous, 'car');
  assert.equal(s.installedRecords[0]!.iconName, null);
});

test('会社のアイコン: 管理者だけが変え、選べない名前とわからないクルーは断る', async () => {
  const { s } = await made();
  const notAdmin = await s.builder.setIcon('t1', member, '機材の貸し出し', 'car');
  assert.equal(notAdmin.ok, false);
  const unknown = await s.builder.setIcon('t1', admin, '機材の貸し出し', 'rocket');
  assert.equal(unknown.ok, false);
  assert.ok(!unknown.ok && unknown.choices?.includes('car'), '選べる名前を返す');
  const missing = await s.builder.setIcon('t1', admin, '経費の精算', 'car');
  assert.equal(missing.ok, false);
  assert.equal(s.installedRecords[0]!.iconName, undefined, '断ったときは何も書かない');
});

test('AI が選ぶ: アイコンの無いクルーにだけ付け、選べない名前は捨てる', async () => {
  const { s, id } = await made();
  const llm = fakeLlm([JSON.stringify({ [id]: 'box', 'jp.example.other': 'car' })]);
  assert.equal(await s.builder.pickIcons('t1', llm), 1);
  assert.equal(s.installedRecords[0]!.iconName, 'box');
  assert.ok(s.audits.includes('extension.icon'));

  // 会社のアイコンがあるクルーには触らない（推論も呼ばない）
  const again = fakeLlm([JSON.stringify({ [id]: 'car' })]);
  assert.equal(await s.builder.pickIcons('t1', again), 0);
  assert.equal(again.calls, 0);
  assert.equal(s.installedRecords[0]!.iconName, 'box');
});

test('AI が選ぶ: 一覧に無い名前や読めない答え、推論が使えない会社では、名前と説明から決まりで選ぶ', async () => {
  for (const llm of [fakeLlm([JSON.stringify({ x: 'rocket' })]), fakeLlm(['わかりません']), null]) {
    const { s } = await made();
    assert.equal(await s.builder.pickIcons('t1', llm), 1);
    assert.equal(s.installedRecords[0]!.iconName, 'box', '「機材の貸し出し」は備品の箱');
  }
});

test('決まりで選ぶ: 名前の言葉を重く見て、合うものが無ければ見本のアイコン', () => {
  assert.equal(guessCrewIcon('部品の在庫'), 'inventory');
  assert.equal(guessCrewIcon('法律事務所の案件と期日'), 'scale');
  assert.equal(guessCrewIcon('問い合わせの窓口係', 'メールで届いた問い合わせに答える'), 'mail');
  assert.equal(guessCrewIcon('ふしぎな係'), 'sample');
});

test('AI の答えを読む: JSON の前後の文を許し、文字列でない値は捨てる', () => {
  assert.deepEqual(parseIconPicks('はい。{"a": " box ", "b": 3}'), { a: 'box' });
  assert.deepEqual(parseIconPicks('[1,2]'), {});
  assert.deepEqual(parseIconPicks('{壊れた'), {});
});

test('置き場の組み立て: 会社のアイコンを持ち、一覧に無い名前は使わない', async () => {
  const { pkg } = loadExtensionFiles(draftToFiles(DRAFT as ExtensionDraft, 'skill.equipment-lending', '1.0.0'), registry);
  assert.ok(pkg);
  const rec: InstalledExtension = {
    tenantId: 'a', extensionId: pkg.manifest.id, version: '1.0.0', consentedPermissions: consentSnapshot(pkg),
    installedBy: 'u-admin', installedAt: '2026-12-16T00:00:00Z', enabled: true, iconName: 'car',
  };
  const repo = {
    listInstalledExtensions: async () => [rec], listDisabledConnectorTools: async () => [], getTenantSettings: async () => DEFAULT_TENANT_SETTINGS,
    listPrivateExtensions: async () => [], listConnections: async () => [],
  } as unknown as Repository;
  const hub = new ExtensionHub({ repo, registry, official: OFFICIAL_AGENTS, packages: [pkg] });
  const entry = async () => (await hub.forTenant('a')).entries.find((x) => x.pkg.manifest.id === pkg.manifest.id)!;
  assert.equal((await entry()).companyIcon, 'car');
  assert.equal((await entry()).active, true, 'アイコンを選んでも同意のやり直しは要らない');
  rec.iconName = 'rocket';
  assert.equal((await entry()).companyIcon, undefined);
});
