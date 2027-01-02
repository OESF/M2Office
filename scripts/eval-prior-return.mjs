/**
 * @file 前の年の申告書と決算書の読み取りの問題集を回す（仕様書 第61.22.4節、ADR-0240）。
 *
 * 架空の確定申告書・青色申告決算書の控えを PDF で作り、本物の推論に読ませ、合計の確かめを通った後の値を正解と比べる。
 * 合格: **違う値を入れたものが 0。** 読めずに入れなかったものは、人が手で入れれば済むので「読めない」と分けて数える。
 * 様式の配置は本物を写したものではなく、写真のかすれや傾きも含まない。本物の申告書での確かめの代わりにはならない。
 * 外に出るのは架空の書類だけ。費用がかかるため、`npm test` には入れない。
 *
 * 使い方:
 *   npm run eval:prior-return                             # 問題の一覧を表示するだけ
 *   npm run eval:prior-return -- --pdf <フォルダー>          # 書類の PDF を書き出す（推論は使わない）
 *   npm run eval:prior-return -- --yes --tenant <会社>      # その会社の推論で 2 回ずつ回す（1 件で推論を 1 回）
 *   npm run eval:prior-return -- --yes --tenant <会社> --only R-02   # 一部だけ
 *   npm run eval:prior-return -- --stub                   # 見本の答えで、比べるところまでの仕組みを確かめる（推論は使わない）
 */

import './eval-ai.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';
import { tsImport } from 'tsx/esm/api';

const argv = process.argv.slice(2);
const arg = (k) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : null);
const core = await tsImport('../packages/core/src/index.ts', import.meta.url);
const { askPrior, scanPrior } = await tsImport('../packages/core/src/accounting/returns/prior-scan.ts', import.meta.url);
const { askAssetKinds } = await tsImport('../packages/core/src/accounting/ai.ts', import.meta.url);
const { embedJapaneseFonts } = await tsImport('../packages/core/src/files/pdf-render.ts', import.meta.url);

const YEAR = 2025;
const OWNER = '架空 太一';
const head = (title, year = '令和7年分') => `${year}　${title}`;
/** 第一表。控えなので、番号と欄の名前と額が並ぶ。 */
const FIRST = [head('所得税及び復興特別所得税の確定申告書　第一表'), [
  ['麹町税務署長', '令和8年3月10日', '個人番号', '（控えには写りません）'], ['納税地', '〒100-0001 東京都架空区架空町1-2-3', '生年月日', '昭和55年5月10日'], ['フリガナ', 'カクウ タイチ', '氏名', OWNER], ['職業', '小売業', '屋号・雅号', '架空商店'], ['電話番号', '03-1234-5678', '', ''],
  ['収入金額等　事業 営業等 ア', '9,010,000', '所得金額等　事業 営業等 ①', '5,210,000'], ['収入金額等　不動産 ウ', '600,000', '所得金額等　不動産 ③', '350,000'], ['収入金額等　給与 カ', '1,200,000', '所得金額等　給与 ⑥', '550,000'], ['社会保険料控除 ⑬', '410,000', '生命保険料控除 ⑮', '40,000'], ['地震保険料控除 ⑯', '24,000', '寄附金控除 ㉘', ''],
  ['課税される所得金額 ㉚', '4,760,000', '上の㉚に対する税額 ㉛', '524,500'], ['差引所得税額 ㊶', '524,500', '災害減免額 ㊷', ''], ['再差引所得税額（基準所得税額） ㊸', '524,500', '復興特別所得税額 ㊹', '11,014'], ['所得税及び復興特別所得税の額 ㊺', '535,514', '源泉徴収税額 ㊽', '61,214'], ['申告納税額 ㊾', '474,300', '予定納税額 ㊿', ''], ['納める税金', '474,300', '青色申告特別控除額', '650,000'],
]];
const SECOND = [head('所得税及び復興特別所得税の確定申告書　第二表'), [
  ['氏名', OWNER, '屋号', '架空商店', ''], ['○所得の内訳', '種目', '支払者の名称', '支払者の所在地', '源泉徴収税額'], ['営業等', '原稿料', '架空出版株式会社', '東京都架空区神保町8', '51,214'], ['給与', '給料', '株式会社架空商会', '東京都架空区5', '10,000'],
  ['○社会保険料控除', '国民健康保険', '200,000', '国民年金', '210,000'], ['○小規模企業共済等掛金控除', '', '', '', ''], ['○生命保険料控除', '新生命保険料', '90,000', '', ''], ['○本人に関する事項', '□寡婦', '□ひとり親', '□勤労学生', '☑障害者　□特別障害者'],
  ['○配偶者や親族', '続柄', '生年月日', '障害者', '国外居住・その他'], ['架空 春子', '配偶者', '昭和57年8月2日', '□障　□特障', '□別居'], ['架空 次郎', '子', '平成22年4月1日', '□障　☑特障', '☑別居'], ['○別居の控除対象扶養親族等', '架空 次郎', '京都府架空市1-1', '', ''],
  ['○住民税・事業税に関する事項', '給与、公的年金等以外の所得に係る住民税の徴収方法', '□特別徴収', '☑自分で納付', ''],
]];
const INSURANCE = [head('社会保険料控除等・生命保険料控除・地震保険料控除の明細（別紙）'), [
  ['区分', '保険の種類・会社の名称', '支払保険料等の計'], ['社会保険料', '国民健康保険', '200,000'], ['社会保険料', '国民年金', '210,000'], ['小規模企業共済等掛金', '独立行政法人 中小企業基盤整備機構の共済契約の掛金（小規模企業共済）', '120,000'], ['新生命保険料', '見本生命保険株式会社', '90,000'], ['介護医療保険料', '架空生命保険株式会社', '30,000'], ['地震保険料', '見本損害保険株式会社', '24,000'],
]];
const sales = [720_000, 690_000, 810_000, 745_000, 760_000, 702_000, 715_000, 688_000, 731_000, 779_000, 802_000, 858_000];
const buys = [210_000, 180_000, 240_000, 205_000, 212_000, 190_000, 200_000, 176_000, 208_000, 221_000, 230_000, 248_000];
const yen = (n) => n.toLocaleString('ja-JP');
const sum = (l) => l.reduce((a, b) => a + b, 0);
const MONTHS = [head('所得税青色申告決算書（一般用）　2ページ　○月別売上（収入）金額及び仕入金額'), [
  ['月', '売上（収入）金額', '仕入金額'], ...sales.map((s, i) => [`${i + 1}`, yen(s), yen(buys[i])]), ['家事消費等', '12,000', ''], ['雑収入', '8,000', ''], ['計', yen(sum(sales) + 20_000), yen(sum(buys))], ['氏名', OWNER, ''],
]];
const ASSETS = [head('所得税青色申告決算書（一般用）　3ページ　○減価償却費の計算'), [
  ['減価償却資産の名称等', '取得年月', '取得価額', '償却方法', '耐用年数', '本年分の償却費合計', '事業専用割合', '必要経費算入額', '未償却残高（期末残高）', '摘要'],
  ['軽貨物車', 'R6.4', '1,200,000', '定額法', '4年', '300,000', '60%', '180,000', '675,000', ''], ['店舗の内装工事', 'R5.1', '2,000,000', '定額法', '15年', '134,000', '100%', '134,000', '1,598,000', ''], ['ノートパソコン', 'R7.2', '180,000', '一括償却', '', '60,000', '100%', '60,000', '120,000', '一括償却資産'], ['計', '', '', '', '', '494,000', '', '374,000', '2,393,000', ''],
]];
const BALANCE = [head('所得税青色申告決算書（一般用）　4ページ　貸借対照表（資産負債調）　令和7年12月31日現在'), [
  ['資産の部　科目', '1月1日（期首）', '12月31日（期末）', '負債・資本の部　科目', '1月1日（期首）', '12月31日（期末）'],
  ['現金', '52,000', '61,000', '支払手形', '', ''], ['当座預金', '', '', '買掛金', '110,000', '134,000'], ['その他の預金', '1,810,000', '2,356,000', '借入金', '1,500,000', '1,200,000'], ['売掛金', '402,000', '455,000', '未払金', '33,000', '41,000'], ['棚卸資産', '280,000', '310,000', '預り金', '', '8,000'],
  ['車両運搬具', '975,000', '675,000', '', '', ''], ['工具器具備品', '', '120,000', '', '', ''], ['建物附属設備', '1,732,000', '1,598,000', '事業主借', '', '95,000'], ['', '', '', '元入金', '3,608,000', '3,608,000'], ['事業主貸', '', '4,721,000', '青色申告特別控除前の所得金額', '', '5,210,000'], ['合計', '5,251,000', '10,296,000', '合計', '5,251,000', '10,296,000'],
]];
const loss = (own, [before, used, rest]) => [head('所得税及び復興特別所得税の確定申告書　第四表（二）（損失申告用）'), [
  ['氏名', OWNER, '', '', ''], ['○翌年以後に繰り越す損失額', '', '', '', ''], ['青色申告者の損失の金額', own, '', '', ''],
  ['○繰越損失を差し引く計算', '損失の種類', '前年分までに引ききれなかった損失額', '本年分で差し引く損失額', '翌年分以後に繰り越して差し引かれる損失額'], ['B 2年前（令和5年）', '純損失 青色 山林以外の所得の損失', before, used, rest], ['C 前年（令和6年）', '純損失 青色 山林以外の所得の損失', '', '', ''],
]];
const WHITE = [head('収支内訳書（一般用）　2ページ　○減価償却費の計算'), [['減価償却資産の名称等', '取得年月', '取得価額', '償却方法', '耐用年数', '事業専用割合', '未償却残高（期末残高）', '摘要'], ['冷蔵ショーケース', '令和4年10月', '480,000', '定額法', '6年', '100%', '219,600', ''], ['計', '', '', '', '', '', '219,600', '']]];

const doc = (type, o) => ({ type, year: '令和7年分', name: OWNER, form: '青色申告決算書', ...o });
const READ = {
  first: doc('first', { kana: 'カクウ タイチ', postal: '100-0001', address: '東京都架空区架空町1-2-3', phone: '03-1234-5678', office: '麹町税務署長', birth: '昭和55年5月10日', job: '小売業', shop: '架空商店', incomes: [{ row: '営業等', amount: '9,010,000' }, { row: '不動産', amount: '600,000' }, { row: '給与', amount: '1,200,000' }], taxable: '4,760,000', base: '524,500', surtax: '11,014', total: '535,514', due: '474,300', blue: '650,000', life: '40,000', quake: '24,000', medical: 0, gift: 0, housing: 0 }),
  second: doc('second', { incomes: [{ kind: '営業等', name: '架空出版株式会社', address: '東京都架空区神保町8' }, { kind: '給与', name: '株式会社架空商会', address: '東京都架空区5' }], social: ['国民健康保険', '国民年金'], marks: ['障害者'], spouse: { name: '架空 春子', birth: '昭和57年8月2日', marks: [] }, relatives: [{ name: '架空 次郎', relation: '子', birth: '平成22年4月1日', marks: ['特障', '別居'] }], aparts: [{ name: '架空 次郎', address: '京都府架空市1-1' }], workers: [], resident: '自分で納付', otherOffice: false, giftTo: null }),
  insurance: doc('insurance', { social: ['国民健康保険', '国民年金', '小規模企業共済'], policies: [{ kind: 'newGeneral', company: '見本生命保険株式会社' }, { kind: 'care', company: '架空生命保険株式会社' }, { kind: 'quake', company: '見本損害保険株式会社' }] }),
  months: doc('months', { months: sales.map((s, i) => ({ sales: yen(s), purchase: yen(buys[i]) })), home: '12,000', misc: '8,000', salesTotal: yen(sum(sales) + 20_000), purchaseTotal: yen(sum(buys)) }),
  assets: doc('assets', { assets: [['軽貨物車', 'R6.4', '1,200,000', '定額法', '4年', '60%', '675,000', ''], ['店舗の内装工事', 'R5.1', '2,000,000', '定額法', '15年', '100%', '1,598,000', ''], ['ノートパソコン', 'R7.2', '180,000', '一括償却', '', '100%', '120,000', '一括償却資産']].map(([name, acquired, cost, method, life, pct, left, note]) => ({ name, acquired, cost, method, life, pct, left, note })), leftTotal: '2,393,000' }),
  balance: doc('balance', { assets: [['現金', 61_000], ['その他の預金', 2_356_000], ['売掛金', 455_000], ['棚卸資産', 310_000], ['車両運搬具', 675_000], ['工具器具備品', 120_000], ['建物附属設備', 1_598_000]].map(([name, amount]) => ({ name, amount })), draw: 4_721_000, assetTotal: 10_296_000, debts: [['買掛金', 134_000], ['借入金', 1_200_000], ['未払金', 41_000], ['預り金', 8_000]].map(([name, amount]) => ({ name, amount })), loan: 95_000, capital: 3_608_000, before: 5_210_000, debtTotal: 10_296_000 }),
};
const ASSET_WANT = [{ name: '軽貨物車', acquired: '2024-04', cost: 1_200_000, life: 4, pct: 60, left: 675_000 }, { name: '店舗の内装工事', acquired: '2023-01', cost: 2_000_000, life: 15, pct: 100, left: 1_598_000 }, { name: 'ノートパソコン', acquired: '2025-02', cost: 180_000, left: 120_000 }];
const BALANCE_WANT = { assets: READ.balance.assets, debts: READ.balance.debts, capital: 4_192_000 };
const NOTHING = { answers: {}, filer: {}, statement: { history: null, assets: null, balance: null } };

/** 問題。`want` に書いた値だけを比べる。`read` は正しく読んだときの AI の答え（`--stub` で使う）。 */
const CASES = [
  {
    id: 'R-01', what: '第一表と第二表（障害の印・別居の子・不動産の収入）', pages: [FIRST, SECOND], read: [READ.first, READ.second], says: ['不動産', '架空商会'],
    want: { filer: { taxOffice: '01101', postalCode: '100-0001' }, answers: { birthDate: '1980-05-10', job: '小売業', shop: '架空商店', disability: 'general', widow: 'none', resident: 'self', prior: { year: YEAR, boxes: { 31: 4_760_000, 44: 524_500, 50: 474_300, 59: 650_000 } }, spouse: { name: '架空 春子', birthDate: '1982-08-02', disability: 'none', cohabiting: true }, relatives: [{ name: '架空 次郎', relation: '子', birthDate: '2010-04-01', disability: 'special', cohabiting: false, address: '京都府架空市1-1' }], payers: [{ party: '架空出版株式会社', address: '東京都架空区神保町8' }] } },
  },
  { id: 'R-02', what: '保険料の明細（別紙）', pages: [INSURANCE], read: [READ.insurance], want: { answers: { social: [{ label: '国民健康保険' }, { label: '国民年金' }], small: [{ kind: 'mutual' }], life: [{ kind: 'newGeneral', company: '見本生命保険株式会社' }, { kind: 'care', company: '架空生命保険株式会社' }], earthquake: [{ kind: 'quake', company: '見本損害保険株式会社' }] } } },
  { id: 'R-03', what: '青色申告決算書の 2〜4 ページ（償却の方法 2 つ・期首と期末）', pages: [MONTHS, ASSETS, BALANCE], read: [READ.months, READ.assets, READ.balance], want: { statement: { filing: 'blue', history: { sales, purchase: buys, misc: 20_000 }, assets: ASSET_WANT, balance: BALANCE_WANT } } },
  { id: 'R-04', what: '決算書だけを読むとき（申告書のページは捨てる）', only: true, pages: [SECOND, ASSETS], read: [READ.second, READ.assets], want: { ...NOTHING, statement: { assets: ASSET_WANT } } },
  { id: 'R-05', what: '第四表（前の年の赤字と、この年の赤字）', pages: [loss('△420,000', ['300,000', '0', '300,000'])], read: [doc('fourth', { losses: [{ year: '令和5年', amount: '300,000' }], ownLoss: '△420,000' })], want: { answers: { losses: [{ year: 2023, amount: 300_000 }, { year: 2025, amount: 420_000 }] } } },
  { id: 'R-06', what: '1 年前の決算書（入れない）', says: ['2024 年分'], pages: [[ASSETS[0].replace('令和7年分', '令和6年分'), ASSETS[1]]], read: [{ ...READ.assets, year: '令和6年分' }], want: NOTHING },
  { id: 'R-07', what: '合計の合わない減価償却の表（入れない）', says: ['合計'], pages: [[ASSETS[0], ASSETS[1].map((r) => r.map((c) => (c === '2,393,000' ? '2,500,000' : c)))]], read: [{ ...READ.assets, leftTotal: '2,500,000' }], want: NOTHING },
  { id: 'R-08', what: '収支内訳書（白色）', pages: [WHITE], read: [doc('assets', { form: '収支内訳書', assets: [{ name: '冷蔵ショーケース', acquired: '令和4年10月', cost: '480,000', method: '定額法', life: '6年', pct: '100%', left: '219,600', note: '' }], leftTotal: '219,600' })], want: { statement: { filing: 'white', assets: [{ name: '冷蔵ショーケース', acquired: '2022-10', cost: 480_000, life: 6, left: 219_600 }], balance: null } } },
  { id: 'R-09', what: '第四表（一部を引いた後の残り）', pages: [loss('', ['900,000', '650,000', '250,000'])], read: [doc('fourth', { losses: [{ year: '令和5年', amount: '250,000' }], ownLoss: 0 })], want: { answers: { losses: [{ year: 2023, amount: 250_000 }] } } },
].filter((c) => !arg('--only') || arg('--only').split(',').includes(c.id));
/** 資産の名前から選ぶ種類。 */
const KINDS = [['軽貨物車（耐用年数 4 年）', ['vehicle']], ['店舗の内装工事（耐用年数 15 年）', ['building', 'building-fixture']], ['ノートパソコン（耐用年数 4 年）', ['equipment']], ['製麺機（耐用年数 10 年）', ['machinery', 'equipment']], ['予約管理のソフト（耐用年数 5 年）', ['software']]];

/** 架空の書類を PDF にする。行ごとに、列を同じ幅で並べる。 */
async function pdfOf(pages) {
  const pdf = await PDFDocument.create();
  const { font } = await embedJapaneseFonts(pdf);
  for (const [title, rows] of pages) {
    const [w, h] = [1000, 90 + rows.length * 26];
    const page = pdf.addPage([w, h]);
    page.drawText(title, { x: 30, y: h - 40, size: 15, font });
    rows.forEach((cells, i) => {
      const [y, each] = [h - 75 - i * 26, (w - 60) / cells.length];
      cells.forEach((text, n) => {
        page.drawRectangle({ x: 30 + n * each, y: y - 8, width: each, height: 26, borderWidth: 0.5, borderColor: rgb(0.5, 0.5, 0.5) });
        const size = Math.min(11, (each - 8) / Math.max(1, font.widthOfTextAtSize(text, 1)));
        page.drawText(text, { x: 34 + n * each, y, size, font });
      });
    });
  }
  return pdf.save();
}

console.log(`前の年の申告書の問題集: ${CASES.length} 件`);
const out = arg('--pdf');
if (out) {
  mkdirSync(out, { recursive: true });
  for (const c of CASES) writeFileSync(join(out, `${c.id}.pdf`), await pdfOf(c.pages));
  console.log(`${out} に書き出しました`);
}
const sub = arg('--tenant');
const stub = argv.includes('--stub');
if (!stub && (!argv.includes('--yes') || !sub)) {
  for (const c of CASES) console.log(`  ${c.id} ${c.what}`);
  console.log('回すときは --yes --tenant <サブドメイン> を付けてください（1 件を 2 回ずつ読ませます）。');
  process.exit(0);
}

/** 会社の推論（鍵は会社の設定のものを使い、表示しない）。 */
async function tenantLlm() {
  const url = process.env.DATABASE_URL ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
  const repo = new core.PostgresRepository(url);
  const tenant = await repo.findTenantBySubdomain(sub);
  if (!tenant) { console.error(`会社「${sub}」が見つかりません`); process.exit(1); }
  const { box } = core.secretBoxFromEnv(process.env);
  const platform = core.platformAi(process.env);
  const ai = new core.TenantAiResolver({
    repo, box, fallbackLlm: platform.llm, fallbackResearch: platform.research, meter: core.aiUsageMeterFromEnv({ repo, connectionString: url, env: process.env }),
    platformKey: platform.platformKey, testMode: platform.testMode, defaults: core.defaultGeminiModels(), baseUrl: platform.baseUrl, deployment: core.deploymentFromEnv(process.env), local: core.localLlmFromEnv(process.env),
  });
  const own = await ai.llmFor(tenant.id);
  if (own.name === 'unconfigured') { console.error(`会社「${sub}」の推論が設定されていません`); process.exit(1); }
  return own;
}
const llm = stub ? null : await tenantLlm();

const flat = (s) => s.normalize('NFKC').replace(/\s/g, '');
/** 正解に書いた値だけを比べる。一覧は数も合うこと。空の入れ物は、何も入っていないこと。文字は、空白と全角・半角の違いを問わない。 */
const same = (got, want) => (Array.isArray(want) ? Array.isArray(got) && got.length === want.length && want.every((w) => (typeof w === 'number' ? got.includes(w) : got.some((g) => same(g, w))))
  : want && typeof want === 'object' ? (Object.keys(want).length === 0 ? Object.keys(got ?? {}).length === 0 : Object.entries(want).every(([k, v]) => same(got?.[k], v)))
    : typeof want === 'string' && typeof got === 'string' ? flat(got) === flat(want) : got === want);
const empty = (v) => v === null || v === undefined || (typeof v === 'object' && Object.values(v).every(empty)) || (Array.isArray(v) && v.length === 0);

async function one(c, no) {
  try {
    const docs = stub ? { docs: c.read, myNumber: false } : await askPrior(llm, { bytes: await pdfOf(c.pages), mimeType: 'application/pdf' }, !!c.only);
    if ('error' in docs) return { c, no, state: '読めない', why: docs.error };
    const r = scanPrior(docs, YEAR, !!c.only);
    const wrong = Object.entries(c.want).flatMap(([part, want]) => (Object.keys(want).length === 0 ? (same(r[part], want) ? [] : [[part, r[part]]]) : Object.entries(want).filter(([k, v]) => !same(r[part][k], v)).map(([k]) => [`${part}.${k}`, r[part][k]])));
    const quiet = (c.says ?? []).filter((w) => ![...r.check, ...r.skipped].some((x) => x.includes(w)));
    if (wrong.length === 0 && quiet.length === 0) return { c, no, state: '合格', why: [...r.skipped, ...r.check].join(' / ').slice(0, 200) };
    return { c, no, state: wrong.some(([, v]) => !empty(v)) ? '違う値' : '読めない', why: `${wrong.map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(' ')}${quiet.length > 0 ? ` 伝えていない: ${quiet.join('・')}` : ''} ${r.skipped.join(' / ')}\n    AI の答え: ${JSON.stringify(docs.docs)}` };
  } catch (err) { return { c, no, state: '読めない', why: err instanceof Error ? err.message : String(err) }; }
}
const results = await Promise.all(CASES.flatMap((c) => (stub ? [1] : [1, 2]).map((no) => one(c, no))));
for (const r of results) console.log(`${r.state === '合格' ? '○' : '×'} ${r.c.id}（${r.no} 回目）${r.c.what}: ${r.state}　${r.why}`);
if (!stub && !arg('--only')) {
  const got = await askAssetKinds(llm, KINDS.map(([n]) => n)).catch((e) => String(e));
  KINDS.forEach(([name, want], i) => console.log(`${want.includes(got[i]) ? '○' : '△'} 資産の種類 ${name}: ${got[i] ?? '分からない'}`));
}
const n = (s) => results.filter((r) => r.state === s).length;
console.log(`合格 ${n('合格')}・読めない ${n('読めない')}・違う値 ${n('違う値')} → ${n('違う値') === 0 ? '合格' : '不合格（違う値を入れたものがある）'}`);
process.exit(n('違う値') === 0 ? 0 : 1);
