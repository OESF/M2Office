/**
 * @file 所得税の確定申告のデータ（`.xtx`）の単体テスト（仕様書 第61.11節・第61.16節、ADR-0203）。様式の番号と版・欄の値・行が足りないときの続きのページ・
 * マイナンバーを書く場所と、画面での書き込み（ADR-0204）・法人番号を書かないこと・文字の置き換えと、個人の消費税の申告書。
 *
 * 国税庁のスキーマに合うことは、同じ見本（`income-xtx-fixture.ts`）でリポジトリの外で確かめる（スキーマは再配布しない）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MY_NUMBER_SLOT, fillMyNumbers, isMyNumber, myNumberDigits, myNumberPeople } from '@m2office/shared';
import { ZERO, consumptionReturn } from '../src/accounting/returns/consumption.js';
import { buildIncomeXtx } from '../src/accounting/returns/income-xtx.js';
import { buildXtx } from '../src/accounting/returns/xtx.js';
import { FILER, caseOf } from './income-xtx-fixture.js';

/** 様式の番号の並び。 */
const forms = (xml: string) => [...xml.matchAll(/<(KO[AEB]\d{3}|SH[AB]\d{3}) VR="([\d.]+)"/g)].map((m) => `${m[1]} ${m[2]}`);
/** 欄の値（出てきた順）。 */
const all = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => m[1]!.replace(/<[^>]*>/g, ' ').trim());
const one = (xml: string, tag: string) => { const l = all(xml, tag); assert.equal(l.length, 1, `${tag} は 1 つ`); return l[0]; };
/** タグの開きと閉じが、入れ子どおりか。 */
function balanced(xml: string): void {
  const open: string[] = [];
  for (const m of xml.matchAll(/<(\/?)([A-Za-z][\w:-]*)[^>]*?(\/?)>/g)) { if (m[3]) continue; if (!m[1]) open.push(m[2]!); else assert.equal(open.pop(), m[2]); }
  assert.deepEqual(open, []);
}

test('青色の小さな例: 第一表の額・屋号・生年月日を書き、要らない様式は入れない', () => {
  const i = caseOf('blue', false);
  const x = buildIncomeXtx(i);
  balanced(x);
  assert.deepEqual(forms(x), ['KOA020 24.0', 'KOA210 12.0', 'KOE040 3.0']);
  const b = i.result.boxes;
  assert.deepEqual(['ABB00030', 'ABB00300', 'ABB00410', 'ABB00450', 'ABB00560', 'ABB00580', 'ABB00590', 'ABB01030', 'ABB00750'].map((t) => one(x, t)), ['ア', '1', '12', '13', '30', '31', '32', '46', '52'].map((n) => String(b[n])));
  assert.match(x, /<RKO0010 VR="26\.0\.0" id="RKO0010">/);
  assert.match(x, /<BIRTHDAY ID="BIRTHDAY"><gen:era>3<\/gen:era><gen:yy>55<\/gen:yy>/, '昭和 55 年');
  assert.ok(x.includes('架空商店 &amp; 仲間') && x.includes('架空の店を &lt;移転&gt; した'));
  assert.ok(!/kojinbango>\d|Signature/i.test(x) && !x.includes(FILER.corporateNumber) && !x.includes(FILER.representative), '番号・法人番号・代表者は書かない。署名もしない');
  assert.equal(all(x, 'ABB00440').length, 0, '0 円の控除は空ける');
  assert.equal(all(x, 'KANPU_KINYUKIKAN').length, 0);
});

test('納める額が 0 円なら、納める欄に 0 を書く。戻るなら還付の欄と口座を書く', () => {
  const slip = { kind: 'salary' as const, payer: '架空商会', address: '1234567890123', pay: 3_000_000, tax: 5_000_000, social: 0, life: 40_000, earthquake: 10_000 };
  const back = buildIncomeXtx(caseOf('white', false, { slips: [slip] }));
  assert.equal(all(back, 'ABB00750').length, 0);
  assert.ok(Number(one(back, 'ABB00760')) > 0);
  assert.match(back, /<KANPU_KINYUKIKAN ID=/);
  // 源泉徴収票の控除だけを使うとき
  assert.deepEqual([one(back, 'ABH00215'), one(back, 'ABH00250')], ['源泉徴収分のみ', '源泉徴収分のみ']);
  const zero = caseOf('blue', false);
  zero.result.boxes['52'] = 0;
  assert.equal(one(buildIncomeXtx(zero), 'ABB00750'), '0');
  delete zero.result.boxes['52'];
  zero.result.boxes['53'] = 0;
  const x = buildIncomeXtx(zero);
  assert.deepEqual([one(x, 'ABB00750'), all(x, 'ABB00760').length], ['0', 0]);
});

test('青色の大きな例: 様式の行を超えた分は次のページに続け、次葉合計と合計が、答えと決算書の額に合う', () => {
  const i = caseOf('blue', true);
  const { answers: a, result: r } = i;
  const x = buildIncomeXtx(i);
  balanced(x);
  assert.deepEqual(forms(x), ['KOA020 24.0', 'KOA210 12.0', 'KOB560 18.0', 'KOB565 18.0', 'KOB565 18.0', 'KOE040 3.0', 'KOE040 3.0', 'KOE070 5.0', 'KOE070 5.0']);
  const yen = (l: readonly { amount: number | null }[]) => l.reduce((n, y) => n + (y.amount ?? 0), 0);
  const nums = (tag: string) => all(x, tag).map(Number);
  const plus = (l: number[]) => l.reduce((n, y) => n + y, 0);
  // 第二表: 源泉徴収税額は 6 件。1 ページ目に入らない 2 件を「次葉合計」に書く
  assert.deepEqual([nums('ABD00060').length, one(x, 'ABD00064'), nums('ABD00066')], [6, '次葉合計', nums('ABD00060').slice(4).length ? [plus(nums('ABD00060').slice(4))] : []]);
  assert.equal(plus(nums('ABD00060')), Number(one(x, 'ABD00070')));
  assert.equal(one(x, 'ABD00070'), String(r.boxes['49']));
  assert.equal(plus(nums('ABH00140')), r.boxes['13']! + r.boxes['14']!);
  assert.deepEqual([all(x, 'ABY00160').length, all(x, 'ABY00253'), all(x, 'ABY00270').length, all(x, 'ABI00030').length], [5, ['6'], 1, 2], '控除の対象でない人は書かない');
  assert.equal(all(x, 'ABB00520').length, 0);
  assert.equal(one(x, 'ABY00120'), '1', '所得が 1,000 万円を超える人の、同一生計配偶者');
  // 保険料と寄附金の明細
  assert.deepEqual([nums('IDE00000'), nums('IDF00040'), nums('IDG00210'), nums('IDH00070')], [[yen(a.social)], [yen(a.small)], [210_000], [25_000]]);
  assert.deepEqual([nums('IDD00020'), nums('IDG00200'), nums('IGE00010'), nums('IGD00020')], [[150_000], [60_000], [yen(a.gifts)], [20_000]]);
  assert.equal(all(x, 'IGC00010')[0]!.replace(/\s+/g, ' '), '5 8 1 15');
  // 医療費: 1 枚目 16 行 + 25 行 + 4 行
  assert.deepEqual([all(x, 'DHC00050').length, all(x, 'KLC00030').length, nums('DHC00180'), nums('KLC00120'), nums('DHC00280')], [16, 29, [290_000], [250_000, 40_000], [530_000]]);
  assert.equal(one(x, 'DHD00070'), String(r.boxes['28']));
  // 決算書: 専従者・減価償却・貸借対照表
  assert.deepEqual([all(x, 'AMF01340').length, one(x, 'AMF01427'), one(x, 'AMF01480')], [5, '240000', '1200000']);
  assert.equal(plus(nums('AMF01770')), Number(one(x, 'AMF01840')));
  assert.equal(plus(nums('AMF01770').slice(7)), Number(one(x, 'AMF01796')));
  assert.equal(plus([...nums('AMF02290'), ...nums('AMF02300')]), Number(one(x, 'AMF02310')));
  assert.equal(one(x, 'AMF02310'), one(x, 'AMF00100'), '売上の明細の計は、1 ページ目の売上と同じ（雑収入を含む）');
  assert.equal(one(x, 'AMF02270'), '9999999999999', '登録番号は T を除いた 13 桁');
  assert.equal(one(x, 'AMG00440'), one(x, 'AMG00760'), '資産の部と負債・資本の部の合計が合う');
  assert.deepEqual([all(x, 'AMG00030').at(-1), nums('AMG00420').at(-1)], ['その他', 30_000], '空いた 5 行に入らない科目をまとめる');
  assert.equal(plus([...['AMG00260', 'AMG00330', 'AMG00340', 'AMG00430'].flatMap(nums), ...nums('AMG00420')]), Number(one(x, 'AMG00440')));
  assert.deepEqual([one(x, 'AMF00030'), one(x, 'AMF00040')].map((s) => s.replace(/\s+/g, ' ')), ['2 1', '11 30'], '始めた日とやめた日');
  assert.ok(!x.includes('undefined') && !x.includes('NaN') && !x.includes('null'));
});

test('白色の大きな例: 収支内訳書の欄に書き、専従者控除は家族ごとの額を書かない', () => {
  const x = buildIncomeXtx(caseOf('white', true));
  balanced(x);
  assert.deepEqual(forms(x).slice(0, 2), ['KOA020 24.0', 'KOA110 13.0']);
  assert.deepEqual([[...x.matchAll(/<KOA110-1[ >]/g)].length, one(x, 'AIG00060'), one(x, 'AIG00050')], [2, '26965000', '10000']);
  assert.equal(one(x, 'AIG00380'), '2860000');
  assert.deepEqual([all(x, 'AIJ00020').length, one(x, 'AIJ00056'), one(x, 'AIJ00060')], [5, '24', '60']);
  assert.equal(all(x, 'ABA00240').length, 0, '青色の区分を書かない');
  assert.equal(one(x, 'AIR00000'), '1');
});

test('セルフメディケーション税制・寡婦・勤労学生', () => {
  const bills = Array.from({ length: 20 }, (_, n) => ({ person: '', payee: '架空薬局', kind: 'drug' as const, item: `架空の薬 ${n}`, paid: 3_000, covered: 0 }));
  const x = buildIncomeXtx(caseOf('blue', false, { medical: { kind: 'self', notice: { listed: 0, paid: 0, covered: 0 }, bills, effort: 'cancer', effortBy: '架空市' }, widow: 'widow', widowBy: 'divorce' }));
  balanced(x);
  assert.deepEqual(forms(x).slice(2, 4), ['KOB570 6.0', 'KOB575 6.0']);
  assert.deepEqual([one(x, 'ABB00435'), one(x, 'ABB00440'), one(x, 'KME00040'), one(x, 'KMC00060'), one(x, 'KMC00100'), all(x, 'KMC00020').length], ['1', '48000', '48000', '1', '架空市', 0]);
  assert.deepEqual([one(x, 'ABB00500'), one(x, 'ABH00360')], ['270000', '2']);
});

test('個人の消費税: 個人用の手続と様式で、屋号と本人の名前を書き、法人番号と代表者を書かない', () => {
  const p = (a: number, b: number) => ({ a, b });
  const base = { sales: p(20_000_000, 3_000_000), returns: ZERO, badDebts: ZERO, exportSales: 0, exemptSales: 0, purchases: p(9_000_000, 1_000_000), purchaseReturns: ZERO, transitional: [], kinds: [], interim: { national: 0, local: 0 }, baseSales: 12_000_000 };
  const make = (rule: 'general' | 'simple', shop?: string) => buildXtx({
    rule, filer: FILER, officeName: '麹町', from: '2026-01-01', to: '2026-12-31', today: '2027-02-20', refund: false, ...(shop === undefined ? {} : { shop }),
    boxes: consumptionReturn({ ...base, rule, kinds: rule === 'simple' ? [{ kind: 5, sales: base.sales, returns: ZERO }] : [] } as Parameters<typeof consumptionReturn>[0]).boxes,
  });
  const general = make('general', '架空商店');
  balanced(general);
  assert.match(general, /<RSH0010 VR="26\.1\.0"/);
  assert.equal(forms(general)[0], 'SHA010 10.0');
  assert.ok(general.includes('架空商店') && general.includes('架空 太一') && !general.includes(FILER.corporateNumber) && !general.includes(FILER.representative));
  assert.deepEqual(myNumberPeople(general), [{ name: '架空 太一', owner: true }]);
  assert.match(fillMyNumbers(general, ['123456789018']), /<AAI00080 IDREF="NOZEISHA_BANGO"\/>/);
  const simple = make('simple', '');
  assert.match(simple, /<RSH0030 VR="26\.1\.0"/);
  assert.equal(forms(simple)[0], 'SHA020 9.0');
  // 会社の申告は変わらない
  const corp = make('general');
  assert.match(corp, /<RSH0020 VR="26\.0\.0"/);
  assert.ok(corp.includes(FILER.representative) && corp.includes(`<gen:hojinbango>${FILER.corporateNumber}<`));
  assert.deepEqual(myNumberPeople(corp), [], '会社の申告では、番号を聞かない');
});

test('マイナンバー: 本人・配偶者・親族・専従者の場所を名前と一緒に出し、打った人だけを書き込み、空の場所は取り除く', () => {
  // 検査用の数字の式: 公開されている例（架空の番号）
  assert.deepEqual(['123456789018', '123456789012', '12345678901', '000000000000', ''].map(isMyNumber), [true, false, false, true, false]);
  assert.equal(myNumberDigits('１２３４ 5678-9018'), '123456789018');

  const x = buildIncomeXtx(caseOf('blue', true));
  const people = myNumberPeople(x);
  assert.deepEqual(people.map((p) => p.name), ['架空 太一', '架空 花子1', '架空 花子2', '架空 春子', '架空 次郎', '架空 次郎', '架空 次郎', '架空 次郎', '架空 花子3', '架空 花子4', '架空 次郎', '架空 花子5']);
  assert.deepEqual(people.map((p) => p.owner), [true, ...Array<boolean>(11).fill(false)]);

  const some = fillMyNumbers(x, ['123456789018', '', '', '000000000000']);
  balanced(some);
  assert.match(some, /<NOZEISHA_BANGO ID="NOZEISHA_BANGO"><gen:kojinbango>123456789018<\/gen:kojinbango><\/NOZEISHA_BANGO>/);
  assert.match(some, /<ABA00125 IDREF="NOZEISHA_BANGO"\/>/);
  assert.match(some, /<ABY00020>架空 春子<\/ABY00020><ABY00030><gen:kojinbango>000000000000</);
  assert.ok(!some.includes(MY_NUMBER_SLOT) && !some.includes('ABE00025') && !some.includes('ABY00170'));

  const none = fillMyNumbers(x, []);
  balanced(none);
  assert.ok(!/NOZEISHA_BANGO|kojinbango|ABA00125|ABY00030/.test(none), '打たなければ、欄そのものが無い');
  assert.throws(() => fillMyNumbers(x, ['123456789012']), /形が違います/);

  const named = buildIncomeXtx({ ...caseOf('blue', false), filer: { ...FILER, name: '架空 <太> & 一' } });
  assert.equal(myNumberPeople(named)[0]!.name, '架空 <太> & 一');
});
