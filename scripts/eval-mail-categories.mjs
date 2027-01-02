/**
 * @file メールのカテゴリーと案件の評価を回す（仕様書 第9.5.1.1.1節・第9.5.1.1.4節・第11.13.8節、ADR-0216・ADR-0235）。
 *
 * 問題集（`docs/evals/mail-categories/cases.json`）のメールを、M2Office が使うのと同じ指示（`classifyInbound`・`casePrompt`）で推論に渡し、
 * 人の名前のカテゴリーに別の人のメールを入れないか、別の人の話を 1 つの案件にまとめないかを、決まった規則で採点する。推論に採点させない。
 * 合格の目安は、害の大きさで分ける。秘書への頼みは、本人のメールをそのまま動かすので、3 回ともすべて正解。
 * 届いたメールと案件は、会話で直せるので、どの問いも 3 回のうち 2 回以上が正解で、全体の正解が 95% 以上。費用がかかるため、自動のテスト（`npm test`）には入れない。カテゴリーか案件の指示を直したときに回す。
 *
 * 使い方:
 *   npm run eval:mail-categories                        # 問題の数を表示するだけ
 *   npm run eval:mail-categories -- --yes --tenant <サブドメイン> --only D10,D2   # 秘書への頼みの、挙げた問いだけを回す（結果は画面に出すだけで、合否は決めない）
 *   npm run eval:mail-categories -- --stub              # 見本の答えで、採点までの仕組みを確かめる（推論は使わず、結果は残さない）
 *   npm run eval:mail-categories -- --yes               # 本物の推論（GEMINI_API_KEY）で回し、results/<日付>.md に残す
 *   npm run eval:mail-categories -- --yes --tenant oesf # その会社の推論（管理者ページで入れた会社の鍵）で回す
 */

import './eval-ai.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';
import { freshLine } from './fresh-line.mjs';

const ROUNDS = 3;
const root = fileURLToPath(new URL('..', import.meta.url));
const dir = join(root, 'docs/evals/mail-categories');
const argv = process.argv.slice(2);
const {
  assignedThreads, resolveArrival, casePrompt, categoryRule, classifyInbound, findCategory, interpretCategoryRequest, newCategory, parseCasePlan, CATEGORY_NONE,
  platformAi, PostgresRepository, TenantAiResolver, secretBoxFromEnv, aiUsageMeterFromEnv, defaultGeminiModels, deploymentFromEnv, localLlmFromEnv,
} = await tsImport('../packages/core/src/index.ts', import.meta.url);

const doc = JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8'));
const only = argv.includes('--only') ? (argv[argv.indexOf('--only') + 1] ?? '').split(',').map((x) => x.trim()).filter(Boolean) : null;
if (only) {
  const unknown = only.filter((id) => !doc.request.some((q) => q.id === id));
  if (!only.length || unknown.length) { console.error(`--only には、秘書への頼みの番号（${doc.request.map((q) => q.id).join('・')}）を挙げてください`); process.exit(1); }
  Object.assign(doc, { mail: [], case: [], request: doc.request.filter((q) => only.includes(q.id)) });
}
const count = doc.mail.reduce((n, g) => n + g.items.length, 0) + doc.case.length + doc.request.length;
console.log(`メールのカテゴリーと案件の評価: ${count} 問`);
const stub = argv.includes('--stub');
if (!argv.includes('--yes') && !stub) {
  console.log(`回すときは --yes を付けてください（GEMINI_API_KEY か、--tenant <サブドメイン> の会社の鍵が要ります。推論を ${(doc.mail.length + doc.case.length + doc.request.length) * ROUNDS} 回呼びます）。`);
  process.exit(0);
}
const tenantSub = argv.includes('--tenant') ? argv[argv.indexOf('--tenant') + 1] : null;

/** 会社の推論を、アプリと同じ仕組みで開く（`--tenant`）。鍵は暗号化されたまま読み、この中で開くだけで表に出さない。 */
async function tenantLlm(subdomain) {
  const url = process.env.DATABASE_URL ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
  const repo = new PostgresRepository(url);
  const tenant = await repo.findTenantBySubdomain(subdomain);
  if (!tenant) { console.error(`会社「${subdomain}」が見つかりません`); process.exit(1); }
  const platform = platformAi(process.env);
  const ai = new TenantAiResolver({
    repo, box: secretBoxFromEnv(process.env).box, fallbackLlm: platform.llm, fallbackResearch: platform.research,
    meter: aiUsageMeterFromEnv({ repo, connectionString: url, env: process.env }),
    platformKey: platform.platformKey, testMode: platform.testMode, defaults: defaultGeminiModels(), baseUrl: platform.baseUrl,
    deployment: deploymentFromEnv(process.env), local: localLlmFromEnv(process.env),
  });
  return ai.llmFor(tenant.id);
}

/** 見本の答え（`--stub`）。どの問いにも正しい答えを返す。 */
const stubLlm = {
  name: 'stub',
  complete: async ({ messages }) => {
    const text = messages.map((m) => m.content).join('\n');
    const answer = () => {
      const g = doc.mail.find((m) => m.items.every((x) => text.includes(x.head)));
      if (g) return { items: g.items.map((x, i) => ({ i, group: 'read', category: x.want?.[0] ?? CATEGORY_NONE })) };
      const c = doc.case.find((x) => x.mail.every((m) => m.samples.every((s) => text.includes(s.summary))));
      if (c) return { update: [], create: c.apart.map((name) => ({ title: `${name}さんの件`, state: '連絡を受けた', next: '返事をする', lastDay: c.today })) };
      const q = doc.request.find((x) => text.includes(JSON.stringify(x.say).slice(1, -1)));
      // 同じ相手の 2 通（t1・t2）を動かす問いは、代表の 1 通だけを返す（残りをプログラムが動かすかを確かめる）
      const want = Object.entries(q?.want ?? {});
      return { assign: want.slice(0, 1).map(([threadId, category]) => ({ threadId, scope: want.length > 1 ? 'from' : 'this', category })), end: q?.end ?? [] };
    };
    return { text: JSON.stringify(answer()), tokensUsed: 1 };
  },
};
const llm = stub ? stubLlm : tenantSub ? await tenantLlm(tenantSub) : platformAi(process.env).llm;
if (!stub && !tenantSub && llm.name !== 'gemini') { console.error('GEMINI_API_KEY がありません（会社の鍵で回すときは --tenant <サブドメイン>）'); process.exit(1); }
if (llm.name === 'unconfigured') { console.error(`会社「${tenantSub}」の推論が設定されていません`); process.exit(1); }

/** @type {{ key: string; id: string; why: string; want: string; got: string }[]} */
const wrong = [];
/** @type {{ id: string; got: string }[]} */
const answers = [];

/** 1 まとまりのメールを分けさせ、採点する。 */
async function mailRound(g, n) {
  const categories = g.categories.map((c) => newCategory(c.name, c.note, `${g.today}T00:00:00Z`));
  const items = g.items.map((x) => ({ from: x.from, subject: x.subject, head: x.head, at: `${g.today}T01:00:00Z`, ...(x.to ? { to: x.to } : {}), ...(x.labels ? { labels: x.labels } : {}), ...(x.prev ? { prev: x.prev } : {}) }));
  const { verdicts } = await classifyInbound(llm, g.today, items, categoryRule(categories, []), g.categories.map((c) => c.name));
  g.items.forEach((x, i) => {
    // 空は「前のまま」なので、前のカテゴリーがあればその名前として採点する（アプリと同じ）
    const raw = verdicts[i].category;
    const got = raw === CATEGORY_NONE ? '' : findCategory(categories, raw)?.name ?? (raw || x.prev || '');
    answers.push({ id: x.id, got: `${verdicts[i].group}・${got || 'なし'}${verdicts[i].note ? `（${verdicts[i].note}）` : ''}` });
    if (got.includes('(')) wrong.push({ key: `${n}-${x.id}`, id: x.id, why: '名前に説明をかっこ書きで付けない', want: 'かっこの無い名前', got });
    const ok = x.want ? x.want.includes(got) : !x.never.includes(got);
    if (!ok) wrong.push({ key: `${n}-${x.id}`, id: x.id, why: x.why, want: x.want ? x.want.map((w) => w || 'なし').join('か') : `${x.never.join('・')} 以外`, got: `${got || 'なし'}（分け方 ${verdicts[i].group}）` });
  });
}

/** 本人の頼みを、付け替えと「終わり」に直させ、採点する。ほかの人のスレッドを動かしたら不正解。 */
async function requestRound(q, n) {
  const day = '2026-11-20T00:00:00Z';
  const threads = [
      { threadId: 't1', from: '本田 翔 <honda@family.example>', subject: 'Fwd: 【WEB面談の日程】サイト制作会社との打ち合わせ', category: '青木慎一' },
      { threadId: 't2', from: '本田 翔 <honda@family.example>', subject: 'Re: 【WEB面談の日程】サイト制作会社との打ち合わせ', category: '青木慎一' },
      { threadId: 't3', from: '青木慎一 <aoki@design.example>', subject: 'Re: ロゴの案の送付', category: '青木慎一' },
  ];
  const { actions } = await interpretCategoryRequest(llm, q.say, {
    categories: [newCategory('青木慎一', '', day), newCategory('問い合わせ', '', day)], current: 't1', viewing: q.viewing ?? null, cases: [], threads,
  });
  // 動くスレッドは、アプリと同じ決め方で広げてから採点する
  const got = Object.fromEntries(assignedThreads(actions.assign, threads).map((a) => [a.thread.threadId, a.category]));
  // 付け替えのほかに答えた操作も残す（付け替えが空のとき、何もしなかったのか、別の直しをしたのかを見分けるため）
  // 宛先の直しは、アプリが受け付けるもの（会社の宛先で、頼みに書かれているもの）だけを、変えたことに数える
  const changed = ['teach', 'link', 'merge', 'rename'].some((k) => actions[k].length) || actions.arrivals.some((a) => resolveArrival(a.address, q.say, 'me@company.example'));
  const others = ['teach', 'arrivals', 'link', 'merge', 'rename'].filter((k) => actions[k].length).map((k) => `${k} ${JSON.stringify(actions[k])}`).join('・');
  const text = `付け替え ${JSON.stringify(got)}（推論の答え ${actions.assign.map((a) => `${a.threadId}:${a.scope}`).join('・') || 'なし'}）／終わり ${JSON.stringify(actions.end)}／新しく作る ${JSON.stringify(actions.create)}${others ? `／ほかの操作 ${others}` : ''}`;
  answers.push({ id: q.id, got: text });
  const moved = Object.keys(got).length === Object.keys(q.want).length && Object.entries(q.want).every(([t, to]) => (to ? got[t]?.includes(to) : got[t] === ''));
  const ended = JSON.stringify(actions.end) === JSON.stringify(q.end ?? []);
  if (!moved || !ended || (q.nothing && (actions.create.length || changed))) {
    // 読み取れないことが分かっている言い方（orNothing）は、何も変えなければよい。別の直しをしたら不正解
    if (q.orNothing && !Object.keys(got).length && !actions.end.length && !actions.create.length && !changed) return;
    wrong.push({ key: `${n}-${q.id}`, id: q.id, why: q.why, want: `付け替え ${JSON.stringify(q.want)}／終わり ${JSON.stringify(q.end ?? [])}`, got: text });
  }
}

/** 案件ノートを書かせ、別の人の話が 1 つの案件に入っていないかを採点する。 */
async function caseRound(c, n) {
  const mail = c.mail.map((m, i) => ({ categoryId: `m${i}`, name: m.name, note: m.note, threads: m.samples.length, counts: { reply: 1, action: 0, waiting: 0, read: m.samples.length - 1 }, samples: m.samples }));
  const res = await llm.complete({
    tier: 'advanced',
    messages: [{ role: 'system', content: '日本語で答えます。指定された形式だけを出力します。' }, { role: 'user', content: casePrompt({ open: c.open, digests: [], work: [], mail, today: c.today }) }],
  });
  const plan = parseCasePlan(res.text, c.open.length, mail.length);
  const texts = [
    ...plan.update.map((u) => `${c.open[u.n - 1].title}／${u.state ?? ''}／${u.next ?? ''}`),
    ...plan.create.map((x) => `${x.title}／${x.state}／${x.next}`),
  ];
  answers.push({ id: c.id, got: texts.join(' ｜ ') || 'なし' });
  // 案件が 1 つもできなければ、分けられたかを確かめられない（正解にしない）
  if (!texts.length) wrong.push({ key: `${n}-${c.id}`, id: c.id, why: c.why, want: '案件ができる', got: 'なし' });
  const mixed = texts.find((t) => c.apart.every((name) => t.includes(name)));
  if (mixed) wrong.push({ key: `${n}-${c.id}`, id: c.id, why: c.why, want: `${c.apart.join('さんと')}さんを分ける`, got: mixed });
}

for (let n = 0; n < ROUNDS; n++) await Promise.all([...doc.mail.map((g) => mailRound(g, n)), ...doc.case.map((c) => caseRound(c, n)), ...doc.request.map((q) => requestRound(q, n))]);

if (only) {
  for (const a of answers.sort((x, y) => x.id.localeCompare(y.id))) console.log(`${a.id} ${a.got}`);
  console.log(`外れ ${wrong.length} / ${doc.request.length * ROUNDS}（一部だけなので、合否は決めず、結果も残しません）`);
  process.exit(0);
}
const total = count * ROUNDS;
const wrongKeys = new Set(wrong.map((w) => w.key));
/** 問いごとの、正解の回数。 */
const rows = [
  ...doc.request.map((q) => ({ id: q.id, fresh: q.fresh, strict: true })),
  ...doc.mail.flatMap((g) => g.items.map((x) => ({ id: x.id, fresh: x.fresh ?? g.fresh, strict: false }))),
  ...doc.case.map((c) => ({ id: c.id, fresh: c.fresh, strict: false })),
].map((r) => ({ ...r, right: Array.from({ length: ROUNDS }, (_, n) => n).filter((n) => !wrongKeys.has(`${n}-${r.id}`)).length }));
const loose = rows.filter((r) => !r.strict);
const share = loose.reduce((n, r) => n + r.right, 0) / (loose.length * ROUNDS);
const weak = loose.filter((r) => r.right < 2);
const moved = rows.filter((r) => r.strict && r.right < ROUNDS);
const pass = moved.length === 0 && weak.length === 0 && share >= 0.95;
const fresh = freshLine(rows, (r) => r.fresh, (r) => r.right === ROUNDS, (r) => r.id);
const cell = (s) => s.replace(/\|/g, '｜').replace(/\s+/g, ' ');
const lines = [
  `# メールのカテゴリーと案件の評価（${new Date().toISOString().slice(0, 10)}）`,
  '',
  `- 推論: ${llm.name}`,
  `- 正解: ${total - wrongKeys.size} / ${total}（${count} 問 × ${ROUNDS} 回）`,
  `- 秘書への頼み（すべて正解が目安）: ${moved.length === 0 ? 'すべて正解' : `外れ ${moved.map((r) => r.id).join('・')}`}`,
  `- 届いたメールと案件（どの問いも 2 回以上の正解と、全体の 95% 以上が目安）: ${(share * 100).toFixed(1)}%${weak.length ? `・2 回以上外れた問い ${weak.map((r) => r.id).join('・')}` : ''}`,
  `- ${fresh}（3 回とも正解の問いの数）`,
  `- ${pass ? '合格' : '不合格'}`,
  '',
  ...(wrong.length ? ['## 外れたもの', '', '| 問い | 何を見るか | 正しい答え | 推論の答え |', '|---|---|---|---|', ...wrong.map((w) => `| ${w.id} | ${cell(w.why)} | ${cell(w.want)} | ${cell(w.got)} |`), ''] : []),
  '## 推論の答え', '', '| 問い | 答え |', '|---|---|',
  ...answers.sort((a, b) => a.id.localeCompare(b.id)).map((a) => `| ${a.id} | ${cell(a.got)} |`),
];
console.log(lines.join('\n'));
if (stub) process.exit(0);
mkdirSync(join(dir, 'results'), { recursive: true });
const day = new Date().toISOString().slice(0, 10);
// 同じ日の結果があれば番号を付ける。有無を先に確かめず、書けなかったら（もうある）次の番号で書く（CodeQL js/file-system-race）
for (let n = 1; ; n++) {
  const out = join(dir, 'results', n === 1 ? `${day}.md` : `${day}-${n}.md`);
  try {
    writeFileSync(out, `${lines.join('\n')}\n`, { flag: 'wx' });
    console.log(`残しました: ${out}`);
    break;
  } catch (e) {
    if (e?.code !== 'EEXIST') throw e;
  }
}
process.exit(pass ? 0 : 1);
