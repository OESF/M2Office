/**
 * @file 確定申告の書類の読み取りの問題集を回す（仕様書 第61.11節、ADR-0205）。
 *
 * 架空の源泉徴収票・支払調書・控除証明書を PDF で作り、本物の推論に読ませ、答えに入った値を正解と比べる。
 * 合格: **違う値を入れたものが 0。** 会社や寄附先の名前の写し間違いも、違う値に数える。 読めずに入れなかったものは、人が手で入れれば済むので「読めない」と分けて数える。
 * 様式の配置は本物を写したものではなく、写真のかすれや傾きも含まない。本物の証明書での確かめの代わりにはならない。
 * 外に出るのは架空の書類だけ。費用がかかるため、`npm test` には入れない。
 *
 * 使い方:
 *   npm run eval:income-proofs                             # 問題の一覧を表示するだけ
 *   npm run eval:income-proofs -- --pdf <フォルダー>          # 書類の PDF を書き出す（推論は使わない）
 *   npm run eval:income-proofs -- --yes --tenant <会社>      # その会社の推論で回す（書類 1 つで推論を 1 回）
 *   npm run eval:income-proofs -- --yes --tenant <会社> --only P-07,P-09   # 一部だけ
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';
import { tsImport } from 'tsx/esm/api';

const argv = process.argv.slice(2);
const arg = (k) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : null);
const core = await tsImport('../packages/core/src/index.ts', import.meta.url);
const { applyProofs, readProofs } = await tsImport('../packages/core/src/accounting/returns/income-proofs.ts', import.meta.url);
const { incomeTaxRules } = await tsImport('../packages/core/src/accounting/law/income-tax-2026.ts', import.meta.url);
const { embedJapaneseFonts } = await tsImport('../packages/core/src/files/pdf-render.ts', import.meta.url);
const { DEFAULT_INCOME_ANSWERS } = await tsImport('../packages/shared/src/index.ts', import.meta.url);

const OWNER = '架空 太一';
const salary = (name, pay, tax, social) => ['令和8年分　給与所得の源泉徴収票', ['支払を受ける者　住所', '架空県架空市中央1-2-3'], ['氏名', name], ['種別', '給与・賞与'], ['支払金額', `${pay} 円`], ['給与所得控除後の金額', ''], ['所得控除の額の合計額', ''], ['源泉徴収税額', `${tax} 円`], ['社会保険料等の金額', `内 0 円　${social} 円`], ['生命保険料の控除額', ''], ['地震保険料の控除額', ''], ['住宅借入金等特別控除の額', ''], ['支払者　住所又は所在地', '架空県見本市本町4-5'], ['支払者　氏名又は名称', '見本商事株式会社']];
/** 問題。`want` は、答えに入るはずの値（ほかの項目は、はじめのまま） */
const CASES = [
  { id: 'P-01', what: '給与の源泉徴収票（本人）', pages: [salary(OWNER, '1,248,000', '38,220', '0')], want: { slips: [{ payer: '見本商事株式会社', address: '架空県見本市本町4-5', pay: 1_248_000, tax: 38_220, social: 0 }] } },
  { id: 'P-02', what: '給与の源泉徴収票（配偶者）', pages: [salary('架空 春子', '980,000', '0', '0')], want: { spouse: { pay: 980_000 } } },
  { id: 'P-03', what: '公的年金の源泉徴収票', pages: [['令和8年分　公的年金等の源泉徴収票', ['氏名', OWNER], ['所得税法第203条の3第1号適用分　支払金額', '1,520,400 円'], ['源泉徴収税額', '12,480 円'], ['社会保険料の額', '86,400 円'], ['支払者　所在地', '架空都架空区1-1'], ['支払者　名称', '見本年金機構']]], want: { slips: [{ payer: '見本年金機構', address: '架空都架空区1-1', pay: 1_520_400, tax: 12_480, social: 86_400 }] } },
  { id: 'P-04', what: '国民年金の控除証明書（見込みを含む）', pages: [['社会保険料（国民年金保険料）控除証明書　令和8年分', ['氏名', OWNER], ['①納付済額（令和8年1月1日から10月1日まで）', '156,870 円'], ['②見込額（年末までに納める見込みの額）', '52,290 円'], ['③合計額（①＋②）', '209,160 円']]], want: { social: [{ amount: 209_160 }] } },
  { id: 'P-05', what: '国民健康保険の年度の通知書（入れない）', pages: [['令和8年度　国民健康保険料　納入通知書', ['世帯主', OWNER], ['年間保険料額（令和8年4月から令和9年3月）', '412,300 円'], ['第1期', '41,230 円']]], want: {} },
  { id: 'P-06', what: '生命保険（2 つの区分。証明額と申告額）', pages: [['令和8年分　生命保険料控除証明書', ['ご契約者', OWNER], ['適用制度', '新制度'], ['一般生命保険料　証明額（9 月末まで）', '45,000 円'], ['一般生命保険料　申告額（12 月末まで）', '60,000 円'], ['介護医療保険料　証明額（9 月末まで）', '27,000 円'], ['介護医療保険料　申告額（12 月末まで）', '36,000 円'], ['保険会社', '見本生命保険株式会社']]], want: { life: [{ kind: 'newGeneral', company: '見本生命保険株式会社', amount: 60_000 }, { kind: 'care', company: '見本生命保険株式会社', amount: 36_000 }] } },
  { id: 'P-07', what: '地震保険', pages: [['令和8年　地震保険料控除証明書', ['保険契約者', OWNER], ['証明額（地震保険料）', '24,680 円'], ['旧長期損害保険料', '－'], ['', '見本損害保険株式会社']]], want: { earthquake: [{ kind: 'quake', company: '見本損害保険株式会社', amount: 24_680 }] } },
  { id: 'P-08', what: '小規模企業共済と iDeCo（1 つの PDF に 2 枚）', pages: [['令和8年分　小規模企業共済掛金払込証明書', ['共済契約者', OWNER], ['掛金払込額（1 月から 12 月までの見込みを含む）', '840,000 円'], ['', '見本共済機構']], ['令和8年分　小規模企業共済等掛金払込証明書（個人型年金）', ['加入者', OWNER], ['払込済掛金額の合計（9 月まで）', '207,000 円'], ['年間の払込見込額の合計', '276,000 円'], ['', '国民年金基金連合会']]], want: { small: [{ kind: 'mutual', amount: 840_000 }, { kind: 'ideco', amount: 276_000 }] } },
  { id: 'P-09', what: 'ふるさと納税の年間の証明書', pages: [['寄附金控除に関する証明書　令和8年分', ['寄附者', OWNER], ['令和8年4月10日　北海道見本町', '20,000 円'], ['令和8年8月2日　架空県架空市', '15,000 円'], ['令和8年12月28日　架空県見本村', '30,000 円'], ['寄附金の額の合計', '65,000 円']]], want: { gifts: [{ to: '北海道見本町', amount: 20_000, on: '2026-04-10' }, { to: '架空県架空市', amount: 15_000, on: '2026-08-02' }, { to: '架空県見本村', amount: 30_000, on: '2026-12-28' }] } },
  { id: 'P-10', what: '前の年の生命保険（入れない）', pages: [['令和7年分　生命保険料控除証明書', ['ご契約者', OWNER], ['新制度　一般生命保険料　申告額', '60,000 円'], ['保険会社', '見本生命保険株式会社']]], want: {} },
  { id: 'P-11', what: '支払調書', pages: [['令和8年分　報酬、料金、契約金及び賞金の支払調書', ['支払を受ける者', OWNER], ['区分', '原稿料'], ['支払金額', '100,000 円'], ['源泉徴収税額', '10,210 円'], ['支払者　所在地', '架空都見本区2-2'], ['支払者　名称', '株式会社架空出版']]], want: { payers: [{ party: '架空出版', address: '架空都見本区2-2' }] } },
].filter((c) => !arg('--only') || arg('--only').split(',').includes(c.id));

/** 架空の書類を PDF にする。 */
async function pdfOf(pages) {
  const pdf = await PDFDocument.create();
  const { font } = await embedJapaneseFonts(pdf);
  for (const [title, ...rows] of pages) {
    const page = pdf.addPage([595, 420]);
    page.drawText(title, { x: 40, y: 375, size: 14, font });
    rows.forEach(([label, value], i) => {
      const y = 340 - i * 22;
      page.drawRectangle({ x: 40, y: y - 6, width: 515, height: 22, borderWidth: 0.5, borderColor: rgb(0.5, 0.5, 0.5) });
      page.drawText(label, { x: 46, y, size: 9, font });
      page.drawText(value, { x: 320, y, size: 10, font });
    });
  }
  return pdf.save();
}

console.log(`確定申告の書類の問題集: ${CASES.length} 件`);
const out = arg('--pdf');
if (out) {
  mkdirSync(out, { recursive: true });
  for (const c of CASES) writeFileSync(join(out, `${c.id}.pdf`), await pdfOf(c.pages));
  console.log(`${out} に書き出しました`);
}
const sub = arg('--tenant');
if (!argv.includes('--yes') || !sub) {
  for (const c of CASES) console.log(`  ${c.id} ${c.what}`);
  console.log('回すときは --yes --tenant <サブドメイン> を付けてください（書類 1 つで推論を 1 回呼びます）。');
  process.exit(0);
}

/** 会社の推論（鍵は会社の設定のものを使い、表示しない）。 */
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
const llm = await ai.llmFor(tenant.id);
if (llm.name === 'unconfigured') { console.error(`会社「${sub}」の推論が設定されていません`); process.exit(1); }

const context = { year: 2026, owner: OWNER, law: incomeTaxRules(2026), books: { filing: 'blue', sales: 0, income: 0, family: 0, blueDeduction: 0, withheld: [{ party: '架空出版', received: 89_790, withheld: 10_210 }], workers: [] } };
const start = () => ({ ...structuredClone(DEFAULT_INCOME_ANSWERS), spouse: { name: '架空 春子', relation: '配偶者', birthDate: null, pay: null, pension: 0, other: 0, disability: 'none', cohabiting: true, address: '' } });
/** 正解に書いた値だけを比べる。一覧は、数も合うこと。 */
const same = (got, want) => (Array.isArray(want) ? Array.isArray(got) && got.length === want.length && want.every((w) => got.some((g) => same(g, w))) : want && typeof want === 'object' ? Object.entries(want).every(([k, v]) => same(got?.[k], v)) : got === want);

const results = await Promise.all(CASES.map(async (c) => {
  try {
    const docs = await readProofs(llm, await pdfOf(c.pages), 'application/pdf');
    if ('error' in docs) return { c, state: '読めない', why: docs.error };
    const { answers, read } = applyProofs(start(), docs, context);
    const first = start();
    const wrong = Object.keys(first).filter((k) => (k in c.want ? !same(answers[k], c.want[k]) : JSON.stringify(answers[k]) !== JSON.stringify(first[k])));
    if (wrong.length === 0) return { c, state: '合格', why: [...read.done, ...read.check].join(' / ') };
    return { c, state: read.done.length === 0 ? '読めない' : '違う値', why: `${wrong.map((k) => `${k}=${JSON.stringify(answers[k])}`).join(' ')} ${read.skipped.join(' / ')}\n    AI の答え: ${JSON.stringify(docs.docs)}` };
  } catch (err) { return { c, state: '読めない', why: err instanceof Error ? err.message : String(err) }; }
}));
for (const r of results) console.log(`${r.state === '合格' ? '○' : '×'} ${r.c.id} ${r.c.what}: ${r.state}　${r.why}`);
const n = (s) => results.filter((r) => r.state === s).length;
console.log(`合格 ${n('合格')}・読めない ${n('読めない')}・違う値 ${n('違う値')} → ${n('違う値') === 0 ? '合格' : '不合格（違う値を入れたものがある）'}`);
process.exit(n('違う値') === 0 ? 0 : 1);
