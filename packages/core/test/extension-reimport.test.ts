/**
 * @file クルーの取り込み直しの単体テスト。
 *
 * 会社で直した内容や値のある項目が消えるときだけ止めて示し、選べば置き換え、前の版は番号が同じでも残し、
 * 記録の値は種類や鍵を変えても引き継ぐことを確かめる。
 *
 * @see 仕様書 第12.10.2.1節・第50.9節、ADR-0228
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeFiles, editSkillFrontmatter, loadExtensionFiles, type ExtensionFiles } from '../src/index.js';
import { DRAFT, fakeLlm, registry, setup } from './builder-fixtures.js';

const admin = { userId: 'u-admin', admin: true };
const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array | undefined) => new TextDecoder().decode(b);
const FILE = { kind: 'file' } as const;

type Table = { fields: Record<string, unknown>[] };

/** 版の番号と、表・ファイルを変えた形。 */
function variant(files: ExtensionFiles, version: string, edit: { loans?: (t: Table) => void; set?: Record<string, string> } = {}): ExtensionFiles {
  const out = new Map(files);
  out.set('ROLE.md', enc(editSkillFrontmatter(dec(out.get('ROLE.md')), { version })));
  if (edit.loans) {
    const t = JSON.parse(dec(out.get('tables/loans.json'))) as Table;
    edit.loans(t);
    out.set('tables/loans.json', enc(JSON.stringify(t, null, 2)));
  }
  for (const [k, v] of Object.entries(edit.set ?? {})) out.set(k, enc(v));
  return out;
}

/** 作った人の側のファイル（1.0.0）と、それを取り込んだ会社。 */
async function imported() {
  const maker = setup();
  const r = await maker.builder.build('t1', admin, '機材の貸し出しを管理したい', fakeLlm([JSON.stringify(DRAFT)]));
  assert.ok(r.ok, JSON.stringify(r));
  const v1 = decodeFiles(maker.privates[0]!.files);
  const s = setup();
  const first = await s.builder.importPackage('t1', admin, v1, 100, FILE);
  assert.ok(first.ok, JSON.stringify(first));
  const tables = loadExtensionFiles(v1, registry, {}).pkg!.tables!;
  const ref = (key: string) => ({ extensionId: r.extensionId, extensionName: '機材の貸し出し', table: tables.find((t) => t.key === key)!, tables });
  await s.tables.create('t1', admin, ref('equipment'), { 機材の名前: 'プロジェクター' });
  await s.tables.create('t1', admin, ref('loans'), { 機材: 'プロジェクター', 借りた人: '田中', 返す予定日: '2026-12-20' });
  const loan = async () => (await s.records.search('t1', r.extensionId, 'loans', { visibility: { kind: 'all' }, limit: 10 })).records[0]!.data;
  const keyOf = (name: string) => tables.find((t) => t.key === 'loans')!.fields.find((f) => f.name === name)!.key;
  return { s, id: r.extensionId, v1, loan, keyOf };
}

test('会社で直していなければ、確かめずに新しい版を入れる。AI の当て直しは直しに数えない', async () => {
  const { s, id, v1 } = await imported();
  const r = await s.builder.importPackage('t1', admin, variant(v1, '1.1.0', { set: { 'references/note.md': '# 覚え書き' } }), 100, FILE);
  assert.ok(r.ok, JSON.stringify(r));
  await s.versions.save({ ...(await s.versions.get('t1', id, '1.1.0'))!, version: '1.2.0', files: { ...s.privates[0]!.files, 'references/x.md': 'eA==' }, note: '当て直した: x', savedAt: new Date(Date.now() + 1000).toISOString() });
  const again = await s.builder.importPackage('t1', admin, variant(v1, '1.3.0'), 100, FILE);
  assert.ok(again.ok, JSON.stringify(again));
});

test('会社で直した内容が消えるときは止めて示し、置き換えを選べば入れる。前の版は同じ番号でも残る', async () => {
  const { s, id, v1 } = await imported();
  const help = 'references/our-rule.md';
  const e = await s.builder.edit('t1', admin, id, '1.0.0', { [help]: '# 会社の決まり' });
  assert.ok(e.ok, JSON.stringify(e));
  assert.equal(s.privates[0]!.version, '1.1.0');
  const next = variant(v1, '1.1.0', { set: { 'references/note.md': '# 作った人の直し' } });

  const stopped = await s.builder.importPackage('t1', admin, next, 100, FILE);
  assert.ok(!stopped.ok && stopped.loss, JSON.stringify(stopped));
  assert.deepEqual(stopped.loss.files, [help], '会社で直した所だけを示す（作った人の側だけが変えた所は出さない）');
  assert.match(stopped.loss.edits[0]!.note, /画面で直した/);
  assert.equal(stopped.loss.edits.length, 1);
  assert.ok(decodeFiles(s.privates[0]!.files).has(help), '止めたときは何も変えない');

  // 作った人が会社の直しを足していれば、消えるものは無い
  const merged = variant(v1, '1.1.0', { set: { [help]: '# 会社の決まり', 'references/note.md': '# 作った人の直し' } });
  const other = await imported();
  await other.s.builder.edit('t1', admin, id, '1.0.0', { [help]: '# 会社の決まり' });
  assert.ok((await other.s.builder.importPackage('t1', admin, merged, 100, FILE)).ok);

  const done = await s.builder.importPackage('t1', admin, next, 100, FILE, { replace: true });
  assert.ok(done.ok, JSON.stringify(done));
  assert.ok(!decodeFiles(s.privates[0]!.files).has(help));
  const kept = await s.versions.get('t1', id, '1.1.0-old.1');
  assert.ok(kept && decodeFiles(kept.files).has(help), '会社で直した版が残る');
  const back = await s.builder.rollback('t1', admin, id, '1.1.0-old.1');
  assert.ok(back.ok, JSON.stringify(back));
  assert.ok(decodeFiles(s.privates[0]!.files).has(help));
});

test('値のある項目が消えるときは、会社で直していなくても示す', async () => {
  const { s, v1 } = await imported();
  const next = variant(v1, '1.1.0', { loans: (t) => { t.fields = t.fields.filter((f) => f['name'] !== '返す予定日'); }, set: { 'rules/due-soon.json': '' } });
  next.delete('rules/due-soon.json');
  for (const k of [...next.keys()]) if (/^(rules|screens)\//.test(k)) next.delete(k);
  const r = await s.builder.importPackage('t1', admin, next, 100, FILE);
  assert.ok(!r.ok && r.loss, JSON.stringify(r));
  assert.deepEqual(r.loss.files, []);
  assert.ok(r.loss.removed.some((x) => x.includes('返す予定日') && x.includes('1 件')), JSON.stringify(r.loss));
});

test('鍵を変えた項目は、前の名前か前の鍵で当てて値を写す。前の版に戻すと、直した値ごと前の鍵に戻る', async () => {
  const { s, id, v1, loan, keyOf } = await imported();
  const old = keyOf('借りた人');
  const next = variant(v1, '1.1.0', { loans: (t) => { const f = t.fields.find((x) => x['key'] === old)!; f['key'] = 'borrower_name'; f['name'] = '使う人'; f['renamed_from'] = '借りた人'; } });
  for (const k of [...next.keys()]) if (/^(rules|screens)\//.test(k)) next.delete(k);
  const r = await s.builder.importPackage('t1', admin, next, 100, FILE);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal((await loan())['borrower_name'], '田中');
  assert.ok(r.notices.some((n) => n.includes('「借りた人」を「使う人」に改めました')), JSON.stringify(r.notices));

  const rec = (await s.records.search('t1', id, 'loans', { visibility: { kind: 'all' }, limit: 1 })).records[0]!;
  await s.records.update('t1', id, 'loans', rec.id, { data: { ...rec.data, borrower_name: '佐藤' }, people: rec.people, searchText: rec.searchText }, 'u-admin', new Date().toISOString());
  const back = await s.builder.rollback('t1', admin, id, '1.0.0');
  assert.ok(back.ok, JSON.stringify(back));
  assert.equal((await loan())[old], '佐藤');
});

test('変えられない種類の変更に値があれば、置き換えを選んでも取り込まない', async () => {
  const { s, v1, keyOf } = await imported();
  const next = variant(v1, '1.1.0', { loans: (t) => { const f = t.fields.find((x) => x['key'] === keyOf('借りた人'))!; f['type'] = 'date'; } });
  for (const k of [...next.keys()]) if (/^(rules|screens)\//.test(k)) next.delete(k);
  const r = await s.builder.importPackage('t1', admin, next, 100, FILE, { replace: true });
  assert.ok(!r.ok && !r.loss, JSON.stringify(r));
  assert.match(r.reason, /変えられません（値の入った記録が 1 件/);
  assert.equal(s.privates[0]!.version, '1.0.0');
});
