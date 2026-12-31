/**
 * @file ヘルプの管理者向けの記事のうち「はじめに」と「設定」（はじめに行う設定・ユーザーと権限・グループ・業務と承認・知識・会社の見た目・スライドのテンプレート・会社の決まりを作る）の図を撮る。
 *
 * 会社の決まりは、本物の処理（`CompanyRuleService`）を記憶の中だけで動かし、架空の会社の答えから下書きを作って画面に渡す。
 *
 * 使い方: 画面の開発サーバーを動かしたまま `node --import tsx tools/manual-shots/help-admin-settings.mjs`（図の名前を並べれば、その図だけを撮る）
 *   SHOTS_URL で画面のアドレスを変えられる（既定 http://a.localhost:3104。`WEB_HTTPS=false WEB_PORT=3104 npm run dev -w packages/web`）
 */

import { agentArea } from '../../packages/api/src/agent-group.ts';
import { renderDesignPreview } from '../../packages/core/src/design/preview.ts';
import { DEFAULT_DESIGN } from '../../packages/core/src/design/tokens.ts';
import { BUILTIN_TOOLS, CompanyRuleService, MemoryCompanyRuleStore, effectWorkOf } from '../../packages/core/src/index.ts';
import { DEFAULT_TENANT_SETTINGS, TAX_RATE_TABLE, companySlideDesign } from '../../packages/shared/src/index.ts';
import { AGENTS, ME, USERS, at, keep, off, takeAdminShots, wait } from './admin-page.mjs';
import { NOW, json, marks, type } from './help.mjs';

const COMPANY = {
  ...DEFAULT_TENANT_SETTINGS.company, legalName: '見本商事株式会社', shortName: '見本商事', postalCode: '100-0000', address: '東京都千代田区見本町 1-2-3 見本ビル 4 階', phone: '03-0000-0000',
  invoiceRegistrationNumber: 'T1234567890123', website: 'https://www.mihon-shoji.example', logoFileId: 'logo', paymentTerms: '月末締め翌月末払い',
};
const NOVIEW = { entryOf: () => undefined };
const writes = (a) => a.tools.some((t) => BUILTIN_TOOLS.find((x) => x.name === t)?.risk === 'write-internal');
const EFFECT = { minutesPerRun: {}, works: { 'document-draft': { before: 45, after: 10 } } };
const SETTINGS = {
  ...DEFAULT_TENANT_SETTINGS, company: COMPANY, effect: EFFECT, agents: { disabled: ['recruiting'] },
  writingStyle: { selfReference: '弊社', greeting: 'お世話になっております。見本商事です。', closing: 'どうぞよろしくお願いいたします。', signature: '見本商事株式会社\n03-0000-0000', terms: [], notes: '金額は税込みで書く' },
  invoice: { ...DEFAULT_TENANT_SETTINGS.invoice, logoFileId: 'logo', sealFileId: 'seal', sealKind: 'image/png', bankAccount: '見本銀行 本店 普通 0000000 ミホンシヨウジ（カ', paymentDue: '翌月末', notes: '振込手数料はご負担をお願いいたします。' },
  slides: { templates: [{ id: 't1', name: '社外向け', presentationId: 'mihon-presentation-template-0001', description: '提案書・会社案内', isDefault: false }] },
  catalog: AGENTS.map((a) => ({ id: a.id, name: a.name, description: a.description, usesWriteInternal: writes(a), area: agentArea(NOVIEW, a).name, effect: effectWorkOf(EFFECT, a) })),
};
const TODO = [
  ['company', '会社情報を入力する', 'company', 'admin-setup'], ['ai', 'Gemini の鍵を入れる', 'connectors', 'admin-gemini-key', true], ['google', 'Google Workspace を接続する', 'connectors', 'admin-google-setup'],
  ['agents', '使う業務を選ぶ', 'agents', 'admin-agents'], ['knowledge', '会社の決まりを用意する', 'knowledge', 'admin-knowledge', true], ['users', '同僚を招待する', 'users', 'admin-users'], ['notify', '従業員へ、ダッシュボードで見える範囲を知らせる', null, 'admin-dashboard'],
];
const checklist = (n) => TODO.map(([id, label, go, help, important], i) => ({ id, label, go: go ?? undefined, help, important, done: i < n }));
const wizard = (n) => ({ '/onboarding/wizard': { items: checklist(n), wizardDone: false, extensionsReviewed: n > 4, deployment: 'cloud' } });

// ---- グループと権限区画 ----
const GROUPS = [
  { id: 'g-lead', name: '管理職', description: '', memberIds: ['u-suzuki', 'u-tanaka'], chatSpace: null, usedBy: { compartments: ['人事'], agents: [] } },
  { id: 'g-tech', name: '技術部', description: '', memberIds: ['u-tanaka', 'u-takahashi'], chatSpace: { space: 'spaces/mihon', name: '技術部の連絡', by: 'members', at: at('12-10 09:00') }, usedBy: { compartments: [], agents: [] } },
  { id: 'g-hr', name: '人事', description: '', memberIds: ['u-ogawa'], chatSpace: null, usedBy: { compartments: ['人事'], agents: ['採用支援'] } },
];
const COMPARTMENTS = [
  { id: 'hr', name: 'hr', description: '人事', enabled: true, groups: ['g-hr'], users: ['u-suzuki'] },
  { id: 'legal', name: 'legal', description: '法務', enabled: true, groups: ['g-lead'], users: [] },
];
const ACCESS = {
  scopes: { recruiting: { groups: ['g-hr'], users: ['u-suzuki'] } }, targets: AGENTS.map((a) => ({ id: a.id, name: a.name, kind: 'agent' })),
  groups: GROUPS.map((g) => ({ id: g.id, name: g.name, memberCount: g.memberIds.length })), users: USERS.map(({ id, displayName, email }) => ({ id, displayName, email })),
};
const INVITED = USERS.map((u) => ({ ...u, lastLoginAt: at('12-21 08:50'), invitedAt: at('04-01 09:00') }));

// ---- 知識 ----
const item = (id, category, title, o = {}) => ({
  id, kind: 'policy', category, title, body: '', source: '', compartment: null, updatedAt: at('12-01 10:00'), version: 1, sectionCount: 0, status: 'active', statusAt: null, statusReason: null, effectiveFrom: '2026-04-01', pending: null, lastUsedAt: null, confirmations: 1, ...o,
});
const KNOWLEDGE = {
  items: [
    item('k1', 'rule', '就業規則', { source: '就業規則（2026 年 4 月改定）', version: 3, sectionCount: 58, pending: { version: 4, effectiveFrom: '2027-04-01' } }),
    item('k2', 'rule', '旅費・経費規程', { source: '秘書と作った決まり', version: 1, sectionCount: 12, effectiveFrom: '2026-10-01' }),
    item('k3', 'rule', '給与の決め方', { source: '社内資料', compartment: 'hr', sectionCount: 9 }),
    item('k4', 'rule', '旅費の決まり（旧）', { status: 'retired', statusAt: at('10-01 09:00') }),
    item('m1', 'minutes', '新しいお店の打ち合わせ（12 月 18 日）', { source: '議事録', sectionCount: 5, originRunId: 'r1', googleDerived: true }),
    item('m2', 'minutes', '12 月の全社会議', { source: '議事録', sectionCount: 7, originRunId: 'r2' }),
    item('l1', 'learned', '', { body: '来客用の駐車場は、ビルの裏の 3 番と 4 番を使う。', lastUsedAt: at('12-18 10:00'), confirmations: 3 }),
    item('l2', 'learned', '', { body: '見本工房さまへの請求書は、毎月 25 日までに郵送する。', lastUsedAt: at('12-11 10:00'), confirmations: 2, groupId: 'g-tech', groupName: '経理' }),
    item('l3', 'learned', '', { body: 'コピー用紙は、総務の棚に無ければ小川さんに頼む。', lastUsedAt: at('12-04 10:00') }),
    item('l4', 'learned', '', { body: '会議室 B の鍵は受付にある。', status: 'archived', statusAt: at('12-20 23:00'), statusReason: 'stale' }),
    item('l5', 'learned', '', { body: '交通費は、翌月 10 日までに出す。', status: 'archived', statusAt: at('12-20 23:00'), statusReason: 'conflict' }),
  ],
  compartments: COMPARTMENTS.map(({ id, name, description }) => ({ id, name, description })), semantic: { ready: 79, total: 79 }, consolidated: { at: at('12-20 23:00'), detail: { merged: 2, stale: 1, unused: 0, conflict: 1 } },
};
const VERSIONS = { versions: [
  [4, '2027-04-01', '2026-12-10', 21400, 'pending'], [3, '2026-04-01', '2026-03-20', 21180, 'current'], [2, '2024-04-01', '2026-03-20', 20650],
].map(([version, effectiveFrom, saved, chars, state]) => ({ itemId: 'k1', version, effectiveFrom, title: '就業規則', body: '', source: '', savedAt: `${saved}T01:00:00Z`, current: state === 'current', pending: state === 'pending', chars })) };
const GAPS = { keepDays: 90, items: [
  { question: '結婚したときの休みは何日ですか', count: 4, lastAt: at('12-18 13:20'), answered: false }, { question: '社用車を使うときは、誰に言えばいいですか', count: 3, lastAt: at('12-16 09:40'), answered: false },
  { question: '出張の日当はいくらですか', count: 2, lastAt: at('12-08 11:05'), answered: true },
] };

// ---- 会社の見た目 ----
const TOKENS = {
  ...DEFAULT_DESIGN, colors: { ...DEFAULT_DESIGN.colors, primary: '#2f6f4f', onPrimary: '#ffffff', secondary: '#5b7f95', accent: '#d98e2b', link: '#2f6f4f' },
  shape: { ...DEFAULT_DESIGN.shape, button: 'rounded' }, voice: 'ていねいで、短く。専門の言葉は言い換える', imagery: '自然な光の、落ち着いた写真',
};
const BEFORE = { ...TOKENS, colors: { ...TOKENS.colors, primary: '#3f9d63', link: '#3f9d63' } };
const design = (version, tokens, source, sourceName, day, summary = '') => ({ version, tokens, summary, source, sourceName, createdBy: 'u-suzuki', createdAt: at(day) });
const DESIGN = design(2, TOKENS, 'chat', '頼み「もっと落ち着いた緑に」', '12-21 10:28', '落ち着いた緑を主の色に、温かみのある橙を差し色にした、まじめで親しみやすい見た目です。');
const DESIGNS = { current: DESIGN, history: [DESIGN, design(1, BEFORE, 'ai', 'ロゴとサイトから', '12-21 10:05')] };
const CSS = {
  theme: 'Twenty Twenty-Five', kind: 'block', tuned: true, notes: [], steps: ['WordPress の管理画面で「外観」→「エディター」→「スタイル」を開きます', '右上の「︙」から「追加 CSS」を選びます', 'コピーした CSS を貼り、「保存」を押します'],
  css: ':root {\n  --company-primary: #2f6f4f;\n  --company-accent: #d98e2b;\n}\n.wp-block-button__link {\n  background: var(--company-primary);\n  border-radius: 8px;\n}\n',
};
const png = (bytes) => ({ type: 'image/png', body: Buffer.from(bytes) });
const svg = (body) => ({ type: 'image/svg+xml', body });
const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 60"><circle cx="30" cy="30" r="22" fill="#2f6f4f"/><path d="M20 38V22l10 9 10-9v16" fill="none" stroke="#fff" stroke-width="4"/><text x="62" y="38" font-family="Hiragino Sans,sans-serif" font-weight="700" font-size="24" fill="#2f6f4f">見本商事</text></svg>';
const SEAL = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect x="5" y="5" width="70" height="70" rx="6" fill="none" stroke="#c0392b" stroke-width="5"/><g font-family="Hiragino Mincho ProN,serif" font-weight="700" font-size="27" fill="#c0392b"><text x="12" y="36">見本</text><text x="12" y="66">之印</text></g></svg>';

// ---- 会社の決まり（本物の処理を、記憶の中だけで動かす） ----
const A = (picks = [], texts = {}, numbers = {}) => ({ state: 'answered', picks, texts, numbers });
const ANSWERS = {
  expense: {
    items: A(['transport', 'lodging', 'supplies']), consult: A([], {}, { amount: 20_000 }), lodging: A(['limit'], {}, { limit: 9000 }), allowance: A(['yes'], {}, { amount: 2000 }), seat: A(['free']),
    car: A(['perKm'], {}, { yenPerKm: 25 }), deadline: A(['monthly'], {}, { dueDay: 5, payDay: 25 }), lostReceipt: A(['note']),
  },
  approval: { delegate: A(['yes'], { person: '店長' }), limit: A([], {}, { amount: 100_000 }), always: A(['contract', 'loan', 'hire']), absence: A(['person'], { person: '副社長' }), recurring: A(['yearly']) },
};
/** 架空の会社の決まりづくりを、`answered` まで進めた画面のもと。 */
async function rules(run) {
  const items = [], versions = [];
  const settings = { company: { legalName: '見本商事株式会社' }, onboarding: {}, hr: { enabled: false }, expenses: { enabled: true }, aiPolicy: { mode: 'cloud' } };
  const users = USERS.map((u) => ({ ...u, tenantId: 't' }));
  const repo = {
    getTenantSettings: async () => structuredClone(settings), saveTenantSettings: async (_t, _k, v) => { settings.onboarding = v; }, listKnowledge: async () => items, listUsers: async () => users,
    findUserById: async (_t, id) => users.find((u) => u.id === id) ?? null, listUserCompartments: async () => [],
    saveRuleVersion: async (it, _u, today) => {
      const version = versions.filter((v) => v.id === it.id).length + 1; versions.push({ ...it, v: version });
      const i = items.findIndex((x) => x.id === it.id), next = { ...it, category: 'rule', version }; if (i < 0) items.push(next); else items[i] = next;
      return { version, applied: it.effectiveFrom <= today || version === 1 };
    },
    getKnowledgeVersion: async (_t, id, version) => { const v = versions.find((x) => x.id === id && x.v === version); return v ? { title: v.title, body: v.body, effectiveFrom: v.effectiveFrom } : null; },
    createNotification: async () => undefined, appendAudit: async () => undefined,
  };
  const s = new CompanyRuleService({ store: new MemoryCompanyRuleStore(), repo, llmFor: async () => { throw new Error('AI は使わない'); }, people: async () => null, expensesOn: async () => true, now: () => new Date(NOW) });
  const who = { tenantId: 't', userId: 'u-suzuki' };
  await s.setHeadcount(who, 7); await s.setOvertime(who, true);
  const fill = async (kind, n = 99) => { let d = await s.start(who, kind); for (let i = 0; d.question && i < n; i += 1) d = await s.answer(who, d.id, d.question.id, ANSWERS[kind][d.question.id]); return d; };
  await run({ s, who, fill });
  return s.overview(who);
}
const RULES = {
  start: await rules(async () => undefined),
  question: await rules(async ({ fill }) => { await fill('expense', 2); }),
  draft: await rules(async ({ fill }) => { await fill('expense'); }),
  decided: await rules(async ({ s, who, fill }) => {
    const d = await fill('expense'); await s.decide(who, d.id, '2026-12-21');
    await s.notify(who, d.id, '旅費・経費規程を決めました。読んでください。', { mail: false });
  }),
};
const quiet = { ...RULES.start, recommendations: [], others: [], decided: [], registered: true, reviews: [], nearTen: null };
const ruled = (name) => ({ '/company-rules': RULES[name], '/admin/knowledge': { ...KNOWLEDGE, items: [] } });

// ---- 撮る ----
/** ウィザードの画面の左に、番号を置く余白を取る。 */
const WIZARD = { full: true, width: 860 };
const SIDE = "document.querySelector('.wizard-steps').style.marginTop = '34px'; document.querySelector('.wizard').dataset.shot = '1'; document.querySelector('.wizard').style.minHeight = '0';";
/** 「登録した決まり」から下を消す（決まりづくりの図には要らないため）。 */
const NO_LIST = "{ let el = [...document.querySelectorAll('main.canvas > h3')].find((x) => x.textContent === '登録した決まり'); while (el) { el.style.display = 'none'; el = el.nextElementSibling; } }";
/** 同じ形の行が続くとき、`n` 行目より後を消す。 */
const first = (sel, n) => `[...document.querySelectorAll(${JSON.stringify(sel)})].slice(${n}).forEach((x) => { x.style.display = 'none'; });`;
/** 見出しの欄（`.field`）を、書いてある名前で指す。 */
const F = '.field label, .field > label, label';
await takeAdminShots({
  '/admin/settings': SETTINGS, '/admin/settings/invoice/seal': () => svg(SEAL), '/me/company-logo': () => svg(LOGO), '/tax-rates': { rows: TAX_RATE_TABLE }, '/admin/groups': { items: GROUPS }, '/admin/compartments': { items: COMPARTMENTS }, '/admin/access': ACCESS,
  '/admin/groups/g-tech/chat-space': { found: true, space: '技術部の連絡', notes: ['グループにいて、スペースにいない人: 高橋 健', '会社の外の人: 0 人'] }, '/admin/users': { items: INVITED }, '/admin/connections/google/login-audit': { enabled: false },
  '/admin/knowledge': KNOWLEDGE, '/admin/knowledge/k1/versions': VERSIONS, '/admin/knowledge/k1/sections': { sections: [] }, '/admin/knowledge/gaps': GAPS, '/company-rules': quiet,
  '/admin/company-design': DESIGNS, '/admin/company-design/preview.png': ({ path }) => png(renderDesignPreview(TOKENS, '見本商事', path.includes('compare') ? BEFORE : undefined)), '/admin/company-design/site-css': CSS, '/admin/company-design/edit': { design: DESIGN, notes: ['主の色を、落ち着いた緑に変えました'] },
  '/agents/slide-designs': { templates: [], company: companySlideDesign(TOKENS), defaultChoice: 'company' }, '/agents/doc-templates': { defaultChoice: '標準' }, '/agents/sheet-templates': { defaultChoice: '標準' }, '/slide-themes': { items: [] },
}, [
  ['as-wizard', '/setup', [SIDE, marks([[1, '.wizard-steps li.done', '', 'top'], [2, '.wizard-steps li.current', '', 'top'], [3, '.wizard-body input', '', 'left'], [4, '.wizard-foot .btn', '中断', 'top'], [5, '.wizard-title .btn', '', 'top']])], { ...WIZARD, paths: wizard(1) }],
  ['as-left', '/admin/setup', [marks([[1, '.left button', 'はじめに行う設定', 'bottom'], [2, 'main .checklist .btn', 'ウィザード', 'top'], [3, 'main .checklist li:not(.done) .btn', '', 'left'], [4, '.left button', '会社情報', 'middle'], [5, '.left button', '利用状況', 'middle']])], { full: true, width: 1200, height: 820, paths: { '/onboarding/checklist': { items: checklist(4), done: false } } }],
  ['as-company', '/admin/company/basic', [marks([[1, F, '正式な会社名'], [2, F, '営業日'], [3, F, '適格請求書'], [4, F, '会社のロゴ'], [5, 'button', '保存']])]],
  ['as-writing', '/admin/company/writing', [marks([[1, F, '自社の呼び方'], [2, F, '社外宛ての書き出し'], [3, F, '社外宛ての結び'], [4, F, '署名'], [5, F, '用語の言い換え'], [6, F, 'その他の注意']])]],
  ['as-invoice', '/admin/company/invoice', [marks([[1, F, 'ロゴ'], [2, F, '振込先'], [3, F, '支払期限の既定'], [4, F, '備考の定型文'], [5, F, '印影'], [6, F, '見本から寄せる'], [7, F, '型']])]],
  ['as-users', '/admin/users/list', [marks([[1, 'tbody td:nth-child(3)', '', 'left'], [2, 'tbody .btn', '利用中', 'left'], [3, 'tbody .btn', 'メールから得た', 'top']])], { width: 1120 }],
  ['as-invite', '/admin/users/invite', [marks([[1, F, 'メールアドレス'], [2, 'button', '一般の権限で招待する']])]],
  ['as-groups', '/admin/users/groups', ["[...document.querySelectorAll('main.canvas button')].filter((x) => x.textContent === '確かめる')[1].click();", wait(), marks([[1, 'main input'], [2, 'button', '所属する人', 'left'], [3, 'tr:nth-child(2) button', '確かめる', 'after'], [4, '.badge.warn', '', 'after']])]],
  ['as-compartments', '/admin/users/compartments', ["click('割当の変更');", wait(), marks([[1, '.scope-pick > div'], [2, '.scope-pick > div:nth-child(2)'], [3, 'td .btn', '保存', 'left'], [4, 'tr:last-child button', '無効にする', 'top'], [5, 'main input[placeholder^="区画の名前"]', '', 'left']])]],
  ['as-scope', '/admin/agents/scope', ["{ const row = [...document.querySelectorAll('tbody tr')].find((x) => x.textContent.startsWith('採用支援')); document.querySelector('tbody').prepend(row); row.querySelector('.scope-button').click(); }", wait(), first('tbody tr', 7), marks([[1, '.scope-button', '', 'left'], [2, '.scope-pop label', '全員', 'left'], [3, '.scope-pop .scope-pop-head', 'グループ', 'left'], [4, '.scope-pop .scope-pop-head', '人', 'left']]), "document.querySelector('main.canvas').style.setProperty('padding-bottom', '60px', 'important');"]],
  ['as-automation', '/admin/agents/automation', [first('tbody tr', 4), marks([[1, 'main select'], [2, 'tbody select', '', 'after'], [3, 'button', '保存']])]],
  ['as-enabled', '/admin/agents/enabled', ["{ const row = [...document.querySelectorAll('tbody tr')].find((x) => x.textContent.startsWith('採用支援')); document.querySelector('tbody').prepend(row); }", first('tbody tr', 5), marks([[1, 'tbody tr:first-child td:last-child label, tbody tr:first-child td:last-child', '', 'left'], [2, 'tbody tr:nth-child(2) td:last-child label, tbody tr:nth-child(2) td:last-child', '', 'left']])]],
  ['as-effect', '/admin/agents/effect', ["[...document.querySelectorAll('.effect-group')].forEach((x, i) => { if (![1, 3].includes(i)) x.remove(); });", first('.effect-group:nth-of-type(2) .effect-row', 3), first('.effect-group:nth-of-type(1) .effect-row', 2), "document.querySelector('.effect-settings details').open = true;", marks([[1, '.effect-work .muted'], [2, '.effect-times label', '', 'top'], [3, '.effect-times label:nth-of-type(2)', '', 'top'], [4, '.effect-gain', '', 'top'], [5, '.effect-work .link'], [6, '.effect-settings summary']])]],
  ['as-rules', '/admin/knowledge/rules', [`document.querySelector('.card textarea').style.minHeight = '60px'; document.querySelector('.card textarea').rows = 2;`, "click('版');", wait(), marks([[1, F, '施行日'], [2, F, '本文'], [3, F, '権限区画'], [4, '.table-scroll button', '改定', 'top'], [5, '.sub-row'], [6, '.table-scroll button', '58 節', 'left'], [7, 'main > table button', '戻す', 'top'], [8, 'main button', '知識をまとめて書き出す', 'left']])], { width: 1000 }],
  ['as-minutes', '/admin/knowledge/minutes', [marks([[1, 'thead th:nth-child(3)', '', 'top'], [2, 'tbody .btn', '修正', 'top'], [3, 'tbody .btn', '削除', 'top']])], { width: 1000 }],
  ['as-learned', '/admin/knowledge/learned', [marks([[1, 'main > p'], [2, 'thead .num', '', 'top'], [3, 'tbody .btn', '修正', 'top'], [4, 'main > table'], [5, 'main > table .btn', '戻す', 'top'], [6, 'tbody .muted-badge', '経理', 'after']])], { width: 1000 }],
  ['as-gaps', '/admin/knowledge/gaps', [marks([[1, 'tbody tr td:nth-child(2)', '', 'left'], [2, 'tbody .badge', '', 'after'], [3, 'tbody .btn', '外す', 'left']])]],
  ['as-design', '/admin/company/design', [type('.company-design .field input', 'もっと落ち着いた緑に'), "click('直す');", wait(900), marks([[1, '.company-design-preview'], [2, F, '直したいこと'], [3, F, 'DESIGN.md'], [4, 'button', 'DESIGN.md を書き出す', 'bottom'], [5, 'button', 'サイトに貼る', 'bottom'], [6, 'select', '', 'bottom']]), "document.querySelector('main.canvas').style.setProperty('padding-bottom', '40px', 'important');"]],
  ['as-design-css', '/admin/company/design', ["[...document.querySelectorAll('button')].find((x) => x.textContent.includes('サイトに貼る')).click();", wait(900), "for (const el of [...document.querySelector('.company-design').children].slice(0, -2)) el.style.display = 'none';", marks([[1, '.company-design-css ol'], [2, '.company-design-css pre'], [3, '.company-design-css .btn', 'CSS をコピー']])]],
  ['as-slides', '/admin/company/slides', [marks([[1, F, '会社の既定'], [2, '.slide-design-card, button, label', '＋Google スライド', 'corner'], [3, F, '文書の会社の既定'], [4, F, '表の会社の既定'], [5, '.template-row'], [6, 'button', '＋ テンプレートを追加', 'left']])]],
  ['as-cr-start', '/admin/knowledge/rules', [NO_LIST, marks([[1, '.rule-recommend .btn', '作る', 'left'], [2, '.rule-recommend .badge', '', 'after'], [3, '.rule-recommend .link-btn', '済んでいる', 'top'], [4, 'main.canvas > .rule-row'], [5, 'main.canvas > .link-btn', '今は要らない']])], { paths: ruled('start') }],
  ['as-cr-question', '/admin/knowledge/rules', [NO_LIST, "click('続きから答える');", wait(), keep('.rule-question'), "document.querySelectorAll('.rule-choice input')[1].click(); document.querySelector('.rule-question .rule-row').style.marginTop = '34px';", wait(), marks([[1, '.rule-question > p'], [2, '.rule-choices'], [3, '.rule-row .btn', 'まだ決めていない', 'top'], [4, '.rule-row .btn', 'おまかせ', 'top'], [5, '.rule-free'], [6, '.rule-answers, .rule-details']])], { paths: ruled('question') }],
  ['as-cr-draft', '/admin/knowledge/rules', [NO_LIST, "click('下書きを確かめる');", wait(), keep('.rule-promises'), marks([[1, '.rule-promises'], [2, '.rule-free'], [3, '.rule-details', '本文を読む'], [4, '.rule-details', '答えたこと'], [5, '.rule-from'], [6, 'button', '会社の決まりにする', 'after']])], { paths: ruled('draft') }],
  ['as-cr-decided', '/admin/knowledge/rules', [NO_LIST, "click('従業員に知らせる');", wait(), keep('.rule-notify'), "document.querySelector('.rule-notify').parentElement.querySelector('.rule-details').open = true;", marks([[1, '.rule-notify'], [2, 'button', '直す', 'after'], [3, '.rule-file'], [4, '.rule-card .rule-details']])], { paths: ruled('decided') }],
]);
