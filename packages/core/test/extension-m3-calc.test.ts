/**
 * @file 宣言で作る拡張機能の M3-2（閉じた箱の計算）の単体テスト。
 *
 * 計算の宣言の読み込みと確かめ、中身の指紋、囲いの文書（外と通信できない見出し・計算の閉じ込め）、
 * 見本を通した結果の置き場、AI が作る計算の見本の出どころ、見本が合わないときの自動の直しと知らせを確かめる。
 * 囲いの中の計算は、Node の vm で Worker の代わりに動かして、最初の見本（色の計算）の答えを公の値と照らす。
 *
 * @see 仕様書 第50.19.8節
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {
  autoRevisionsSincePass, CALC_FRAME_CSP, calcExampleProblems, calcFrameHtml, calcHash, loadExtensionFiles, MemoryExtCalcCheckStore, normalizeCalcInput,
  readCalcs, readDeclarations, readExtensionDir, type CalcDeclaration, type ReferenceData,
} from '../src/index.js';
import { DRAFT, fakeLlm, registry, setup } from './builder-fixtures.js';

const COLOR = new URL('../../../examples/extensions/color-lab', import.meta.url).pathname;

/** 計算のファイルの集まり（文字）。 */
const files = (entries: Record<string, unknown>) => new Map(Object.entries(entries).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
const SIMPLE = {
  name: '2 倍', inputs: [{ key: 'x', name: 'x', type: 'number', required: true }], outputs: [{ key: 'y', name: 'y', type: 'number' }],
  examples: [{ input: { x: 2 }, expect: { y: 4 }, source: '頼んだ人の値' }],
};

/**
 * 囲いの文書から Worker の中身を取り出し、vm で動かす（Worker の代わり）。
 *
 * @returns 入れる値 → 答え（または止まった理由）
 */
function workerOf(html: string): (input: unknown) => { ok: boolean; output?: Record<string, unknown>; error?: string } {
  const m = /var SRC = (".*?");\n/s.exec(html);
  assert.ok(m, '囲いの文書に Worker の中身がある');
  const src = JSON.parse(m[1]!) as string;
  return (input) => {
    let reply: { ok: boolean; output?: Record<string, unknown>; error?: string } | undefined;
    const self: { onmessage?: (e: { data: unknown }) => void } = {};
    vm.runInNewContext(src, { self, postMessage: (r: typeof reply) => { reply = r; } }, { timeout: 2000 });
    self.onmessage!({ data: input });
    assert.ok(reply, '答えが返る');
    // vm の中のオブジェクトは別の世界のものなので、写して比べる
    return JSON.parse(JSON.stringify(reply)) as typeof reply & object;
  };
}

test('見本の色の計算: SKILL.md の拡張機能から組み立てても計算が残り、表の無い拡張機能として計算だけを持つ', () => {
  const { pkg, problems } = loadExtensionFiles(readExtensionDir(COLOR), registry);
  assert.deepEqual(problems, []);
  assert.ok(pkg);
  assert.equal(pkg.tables, undefined, '表は無い');
  assert.deepEqual(pkg.calcs?.map((c) => c.key), ['de2000', 'lab']);
  for (const c of pkg.calcs!) assert.match(c.hash, /^[0-9a-f]{64}$/);
  assert.match(pkg.calcs!.find((c) => c.key === 'lab')!.note ?? '', /D65/);
});

test('見本の色の計算: 囲いの中の計算が、どの見本にも合う（公の値と照らす）', () => {
  const { pkg } = loadExtensionFiles(readExtensionDir(COLOR), registry);
  for (const calc of pkg!.calcs!) {
    const run = workerOf(calcFrameHtml(calc, []));
    assert.ok((calc.examples?.length ?? 0) >= 3, `${calc.key} に見本がある`);
    for (const ex of calc.examples!) {
      assert.ok(ex.source, '見本に出どころがある');
      const input = normalizeCalcInput(calc, ex.input);
      assert.ok(input.ok);
      const r = run(input.values);
      assert.ok(r.ok, r.error);
      for (const [k, want] of Object.entries(ex.expect)) {
        const tol = ex.tolerance?.[k] ?? 0;
        assert.ok(Math.abs((r.output![k] as number) - (want as number)) <= tol + 1e-9, `${calc.key} ${JSON.stringify(ex.input)} ${k}: ${r.output![k]} と ${want}`);
      }
    }
  }
});

test('囲いの文書: 外と通信できない見出し・< を逃がす・計算を関数に閉じ込める・止まった理由を返す', () => {
  assert.match(CALC_FRAME_CSP, /connect-src 'none'/);
  assert.match(CALC_FRAME_CSP, /^sandbox allow-scripts;/);
  assert.doesNotMatch(CALC_FRAME_CSP, /allow-same-origin/);
  const { calcs } = readCalcs(files({
    'calc/twice.json': SIMPLE,
    'calc/twice.js': 'var note = "</script><script>alert(1)</script>"; function calculate(input) { if (input.x < 0) throw new Error("負の数"); return { y: input.x * 2 }; }',
  }), []);
  assert.equal(calcs.length, 1);
  const html = calcFrameHtml(calcs[0]!, []);
  assert.equal(html.match(/<\/script>/g)?.length, 1, '計算の中の </script> は文書を閉じない');
  const run = workerOf(html);
  assert.deepEqual(run({ x: 3 }), { ok: true, output: { y: 6 } });
  assert.deepEqual(run({ x: -1 }), { ok: false, error: '負の数' });
  assert.deepEqual(workerOf(calcFrameHtml({ ...SIMPLE, key: 'n', code: 'var calculate = 1;', hash: '' } as never, []))({ x: 1 }), { ok: false, error: 'calculate が書かれていません' });
});

test('囲いの文書: 渡す基準のデータは宣言したものだけ', () => {
  const data: ReferenceData[] = [
    { key: 'chips', name: '色票', source: '社内', license: '社内', columns: ['name', 'v'], rows: [['a', 1]] } as never,
    { key: 'secret', name: '別の表', source: '社内', license: '社内', columns: ['k'], rows: [['x']] } as never,
  ];
  const { calcs, problems } = readCalcs(files({
    'calc/pick.json': { ...SIMPLE, data: ['chips'], examples: [{ input: { x: 1 }, expect: { y: 1 }, source: 'chips の行 a' }] },
    'calc/pick.js': 'function calculate(input, data) { return { y: Object.keys(data).length === 1 ? data.chips.rows[0][1] * input.x : -1 }; }',
  }), data);
  assert.deepEqual(problems, []);
  assert.deepEqual(workerOf(calcFrameHtml(calcs[0]!, data))({ x: 1 }), { ok: true, output: { y: 1 } });
  assert.doesNotMatch(calcFrameHtml(calcs[0]!, data), /secret/);
});

test('計算の宣言の確かめ: 対になるファイル・鍵・大きさ・入れる値と出す値・見本・データ', () => {
  const problems = (entries: Record<string, unknown>, data: ReferenceData[] = []) => readCalcs(files(entries), data).problems.join('\n');
  assert.match(problems({ 'calc/a.js': 'function calculate(){}' }), /宣言（calc\/a.json）がありません/);
  assert.match(problems({ 'calc/a.json': SIMPLE }), /計算（calc\/a.js）がありません/);
  assert.match(problems({ 'calc/A-b.json': SIMPLE, 'calc/A-b.js': 'function calculate(){}' }), /英小文字/);
  assert.match(problems({ 'calc/a.json': SIMPLE, 'calc/a.js': `function calculate(){}//${'x'.repeat(200 * 1024)}` }), /200 KB まで/);
  assert.match(problems({ 'calc/a.json': { ...SIMPLE, inputs: [] }, 'calc/a.js': 'function calculate(){}' }), /inputs（入れる値）を 1〜20 個/);
  assert.match(problems({ 'calc/a.json': { ...SIMPLE, inputs: [{ key: 'c', name: 'c', type: 'choice' }] }, 'calc/a.js': 'function calculate(){}' }), /choices（選択肢）/);
  assert.match(problems({ 'calc/a.json': { ...SIMPLE, outputs: [{ key: 'y', name: 'y', type: 'date' }] }, 'calc/a.js': 'function calculate(){}' }), /type は number・text/);
  assert.match(problems({ 'calc/a.json': { ...SIMPLE, examples: [{ input: { x: 1 }, expect: { z: 1 } }] }, 'calc/a.js': 'function calculate(){}' }), /答え「z」は出す値にありません/);
  assert.match(problems({ 'calc/a.json': { ...SIMPLE, examples: [{ input: { x: 'abc' }, expect: { y: 1 } }] }, 'calc/a.js': 'function calculate(){}' }), /「x」は数で入れてください/);
  assert.match(problems({ 'calc/a.json': { ...SIMPLE, examples: [{ input: { x: 1 }, expect: { y: 1 }, tolerance: { y: -1 } }] }, 'calc/a.js': 'function calculate(){}' }), /0 以上の数/);
  assert.match(problems({ 'calc/a.json': { ...SIMPLE, data: ['munsell'] }, 'calc/a.js': 'function calculate(){}' }), /基準のデータ「munsell」がありません/);
  assert.match(problems({ 'calc/a.json': SIMPLE, 'calc/a.js': 'var x = 1;' }), /calculate\(input, data\) を書いてください/);
  assert.equal(problems({ 'calc/a.json': SIMPLE, 'calc/a.js': 'function calculate(i){ return { y: i.x * 2 }; }' }), '');
});

test('指紋: 計算・宣言・使う基準のデータのどれかが変われば変わる', () => {
  const d1 = [{ key: 'k', columns: ['a'], rows: [['1']] }] as never as ReferenceData[];
  const d2 = [{ key: 'k', columns: ['a'], rows: [['2']] }] as never as ReferenceData[];
  const base = calcHash('{}', 'function calculate(){}', d1);
  assert.notEqual(base, calcHash('{ }', 'function calculate(){}', d1));
  assert.notEqual(base, calcHash('{}', 'function calculate(){ }', d1));
  assert.notEqual(base, calcHash('{}', 'function calculate(){}', d2));
  assert.equal(base, calcHash('{}', 'function calculate(){}', d1));
});

test('入れる値を整える: 必須・数・範囲・選択肢・宣言に無い値', () => {
  const calc = { inputs: [
    { key: 'n', name: '数', type: 'number', required: true, min: 0, max: 10 },
    { key: 'c', name: '色', type: 'choice', choices: ['赤', '青'] },
  ] } as Pick<CalcDeclaration, 'inputs'>;
  assert.deepEqual(normalizeCalcInput(calc, { n: '3', c: '赤' }), { ok: true, values: { n: 3, c: '赤' } });
  assert.deepEqual(normalizeCalcInput(calc, { n: 5 }), { ok: true, values: { n: 5, c: null } });
  const bad = normalizeCalcInput(calc, { n: 11, c: '緑', z: 1 });
  assert.equal(bad.ok, false);
  assert.match((bad as { problems: string[] }).problems.join('\n'), /宣言にありません[\s\S]*10 以下[\s\S]*選択肢から/);
  assert.match((normalizeCalcInput(calc, {}) as { problems: string[] }).problems[0]!, /「数」を入れてください/);
});

test('表の項目の結び付け（calc）: 計算・出す値・入れる値の項目・種類を確かめる。表の鍵に calc は使えない', () => {
  const table = (fields: unknown[]) => ({ name: '色', scope: 'shared', fields });
  const read = (fields: unknown[]) => readDeclarations(new Map([
    ['tables/colors.json', JSON.stringify(table(fields))],
    ['calc/lab.json', JSON.stringify({ ...SIMPLE, inputs: [{ key: 'r', name: 'R', type: 'number', required: true }], outputs: [{ key: 'l', name: 'L', type: 'number' }, { key: 'memo', name: 'メモ', type: 'text' }], examples: [] })],
    ['calc/lab.js', 'function calculate(i){ return { l: i.r }; }'],
  ]), 'x.colors').problems.join('\n');
  const r = { key: 'r', name: 'R', type: 'number' };
  assert.equal(read([r, { key: 'l', name: 'L', type: 'number', calc: { name: 'lab', inputs: { r: 'r' }, output: 'l' } }]), '');
  assert.match(read([r, { key: 'l', name: 'L', type: 'number', calc: { name: 'nope', inputs: { r: 'r' }, output: 'l' } }]), /計算「nope」がこの拡張機能にありません/);
  assert.match(read([r, { key: 'l', name: 'L', type: 'text', calc: { name: 'lab', inputs: { r: 'r' }, output: 'l' } }]), /この項目の種類に入れられません/);
  assert.match(read([r, { key: 'l', name: 'L', type: 'number', calc: { name: 'lab', inputs: {}, output: 'l' } }]), /必須の入れる値「R」/);
  assert.match(read([r, { key: 'l', name: 'L', type: 'number', calc: { name: 'lab', inputs: { r: 'zz' }, output: 'l' } }]), /元の項目「zz」がありません/);
  assert.match(read([r, { key: 'm', name: 'メモ', type: 'longtext', calc: { name: 'lab', inputs: { r: 'r' }, output: 'x' } }]), /出す値「x」がありません/);
  const reserved = readDeclarations(new Map([['tables/calc.json', JSON.stringify(table([r]))]]), 'x.c').problems.join('\n');
  assert.match(reserved, /calc は計算の画面の道に使う/);
});

test('AI が作る計算の見本: 出どころが要り、データを使う計算にはデータの行の見本が要る。前の版と同じものは見ない', () => {
  const mk = (over: Partial<CalcDeclaration>) => ({ key: 'c', name: 'c', inputs: [], outputs: [], code: 'x', hash: 'h', ...over }) as CalcDeclaration;
  assert.match(calcExampleProblems([mk({})]).join(), /見本（examples）を 1 つ以上/);
  assert.match(calcExampleProblems([mk({ examples: [{ input: {}, expect: {} }] })]).join(), /出どころ（source/);
  assert.match(calcExampleProblems([mk({ data: ['chips'], examples: [{ input: {}, expect: {}, source: '公の資料' }] })]).join(), /データの行から取った見本/);
  assert.deepEqual(calcExampleProblems([mk({ data: ['chips'], examples: [{ input: {}, expect: {}, source: 'chips の 3 行目' }] })]), []);
  assert.deepEqual(calcExampleProblems([mk({})], [{ key: 'c', code: 'x' }]), [], '人が書いた見本の無い計算は、変えていなければ見ない');
});

test('見本の結果の置き場: 同じ中身は最初の 1 回だけ・会社で分ける・自動の直しの回数を数える', async () => {
  const s = new MemoryExtCalcCheckStore();
  const base = { extensionId: 'e', version: '1.0.0', calcKey: 'c', checkedBy: 'u' };
  assert.equal(await s.record('t1', { ...base, hash: 'h1', passed: false, failures: [{ example: 1, expect: { y: 1 }, got: { y: 2 } }], checkedAt: '2026-12-11T00:00:00Z' }), true);
  assert.equal(await s.record('t1', { ...base, hash: 'h1', passed: true, failures: [] }), false, '同じ中身は書き直さない');
  assert.equal((await s.list('t2', 'e')).length, 0, 'ほかの会社には見えない');
  await s.markAutoRevised('t1', 'e', 'c', 'h1');
  await s.record('t1', { ...base, version: '1.1.0', hash: 'h2', passed: false, failures: [{ example: 1, expect: {}, error: '止まった' }], checkedAt: '2026-12-11T00:01:00Z' });
  await s.markAutoRevised('t1', 'e', 'c', 'h2');
  const list = await s.list('t1', 'e');
  assert.deepEqual(list.map((x) => x.hash), ['h2', 'h1'], '新しい順');
  assert.equal(autoRevisionsSincePass(list), 2);
  await s.record('t1', { ...base, version: '1.2.0', hash: 'h3', passed: true, failures: [], checkedAt: '2026-12-11T00:02:00Z' });
  assert.equal(autoRevisionsSincePass(await s.list('t1', 'e')), 0, '通れば数え直す');
});

/** AI が作る計算だけの下書き。 */
const CALC_DRAFT = (source?: string) => ({
  ...DRAFT, name: 'twice', title: '2 倍の計算', tables: [],
  calcs: [{ key: 'twice', ...SIMPLE, examples: [{ input: { x: 2 }, expect: { y: 4 }, ...(source ? { source } : {}) }], code: 'function calculate(i) { return { y: i.x * 2 }; }' }],
  summary: '2 倍にする計算を作りました',
});

test('AI が作る: 計算だけの拡張機能を作れる。見本の出どころが無ければ直させる', async () => {
  const s = setup();
  const llm = fakeLlm([JSON.stringify(CALC_DRAFT()), JSON.stringify(CALC_DRAFT('頼んだ人が示した値'))]);
  const made = await s.builder.build('t1', { userId: 'u-sato', admin: false }, '数を 2 倍にする計算', llm);
  assert.ok(made.ok, JSON.stringify(made));
  assert.equal(llm.calls, 2, '出どころの無い 1 回目は直させる');
  assert.deepEqual(made.calcs, ['2 倍']);
  const saved = s.privates[0]!;
  const keys = Object.keys(saved.files);
  assert.ok(keys.includes('calc/twice.js') && keys.includes('calc/twice.json'), keys.join(','));
  const none = setup();
  const empty = await none.builder.build('t1', { userId: 'u-sato', admin: false }, '何か', fakeLlm(Array(4).fill(JSON.stringify({ ...DRAFT, tables: [] }))));
  assert.equal(empty.ok, false, '表も計算も無ければ入れない');
});

test('AI が直す: 計算を書かなければ前の版の計算を残す。見本が合わなければ合わなかった値を渡して直し、使えなければ作った人に知らせる', async () => {
  const s = setup();
  const made = await s.builder.build('t1', { userId: 'u-sato', admin: false }, '2 倍の計算', fakeLlm([JSON.stringify(CALC_DRAFT('頼んだ人の値'))]));
  assert.ok(made.ok);
  const id = made.extensionId;
  // 計算を書かずに直す（説明だけを変える）
  const { calcs: _drop, ...noCalcs } = CALC_DRAFT('頼んだ人の値');
  const revised = await s.builder.revise('t1', { userId: 'u-sato', admin: false }, id, '説明を短く', fakeLlm([JSON.stringify({ ...noCalcs, description: '2 倍' })]));
  assert.ok(revised.ok, JSON.stringify(revised));
  assert.deepEqual(revised.calcs, ['2 倍'], '前の版の計算が残る');
  // 見本が合わなかった値を渡して直す
  const seen: string[] = [];
  const llm = fakeLlm([JSON.stringify(CALC_DRAFT('頼んだ人の値'))]);
  const orig = llm.complete.bind(llm);
  llm.complete = (async (req: { messages: { content: string }[] }) => { seen.push(req.messages.map((m) => m.content).join('\n')); return orig(req as never); }) as never;
  const fixed = await s.builder.reviseCalc('t1', id, 'twice', [{ example: 1, expect: { y: 4 }, got: { y: 5 } }], llm);
  assert.ok(fixed.ok, JSON.stringify(fixed));
  assert.match(seen[0]!, /見本 1: 期待 \{"y":4\}、受け取った答え \{"y":5\}/);
  await s.builder.notifyCalcUnusable('t1', id, '2 倍', ['見本 1: 期待 4、計算の答え 5']);
  const n = s.notifications.at(-1)!;
  assert.equal(n.userId, 'u-sato', '作った人に知らせる');
  assert.match(n.title, /計算「2 倍」は使えません/);
  assert.match(n.body, /表はそのまま使えます/);
});
