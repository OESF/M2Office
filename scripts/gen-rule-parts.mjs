/**
 * @file 会社の決まりの部品の台帳（docs/company-rules-parts.md）を、部品の定義から作る（仕様書 第63.7節）。
 *
 * 部品ごとに、版・入れる条件の問い・元の資料・関わる法律の条・お金や義務が生まれるかを表にし、元の資料の一覧と使い方を添える。
 * 台帳を見れば、法律や告示が変わったときに、どの部品を直すかが分かる。
 *
 * 使い方:
 *   npm run docs:rule-parts            # 書き換える
 *   npm run docs:rule-parts -- --check # 書き換えが要るかだけを確かめる（npm test で使う）
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ARTICLE_89, RULE_PARTS, RULE_SOURCES, RULE_TITLES, WORK_RULES_LEFT_OUT } from '../packages/core/src/index.ts';
import { COMPANY_RULE_DOC_LABELS, COMPANY_RULE_KINDS, COMPANY_RULE_LABELS } from '../packages/shared/src/index.ts';

const FILE = join(import.meta.dirname, '..', 'docs', 'company-rules-parts.md');
const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
const sourceName = (id) => (id === 'own' ? '運営が書いた' : id);

const lines = [
  '# 会社の決まりの部品の台帳',
  '',
  '> このファイルは `npm run docs:rule-parts` が部品の定義（`packages/core/src/company-rules/parts.ts`）から作ります。手で直さないでください。',
  '',
  '会社の決まりづくり（仕様書 第63章）で使う、条文の部品の一覧です。文はすべて運営が書いたもので、国の見本や民間のひな形の文を写していません。',
  '法律や告示が変わったら、「関わる法律」と「元の資料」の列から直す部品を探し、文を直したら版を上げ、変わったわけを `changes.ts` に書きます（書かなければテストが落ちます）。',
  '',
  ...COMPANY_RULE_KINDS.flatMap((kind) => [
    `## ${COMPANY_RULE_LABELS[kind]}（${RULE_TITLES[kind].main}）`,
    '',
    '| 部品 | 版 | 文書 | 見出し | 答えで決まる問い | お金や義務 | 元の資料 | 関わる法律 |',
    '|---|---|---|---|---|---|---|---|',
    ...RULE_PARTS[kind].map((p) => `| \`${p.id}\` | ${p.version} | ${COMPANY_RULE_DOC_LABELS[p.doc]} | ${esc(p.heading || '—')} | ${p.question ? `\`${p.question}\`` : 'いつも'} | ${p.obligation ? '生まれる' : '—'} | ${p.sources.map(sourceName).join('・')} | ${esc(p.law || '—')} |`),
    '',
  ]),
  '## 就業規則で、法律が必ず書くよう求めること（労働基準法 第89条）',
  '',
  'どれかを満たす部品が 1 つも入らないと、「会社の決まりにする」を押せません。交替の決まりは、シフトで働く会社だけに要ります。',
  '',
  '| 号 | 書くこと | 満たす部品 |',
  '|---|---|---|',
  ...Object.entries(ARTICLE_89).map(([k, x]) => `| ${x.no} | ${x.label} | ${RULE_PARTS['work-rules'].filter((p) => p.covers?.includes(k)).map((p) => `\`${p.id}\``).join('・')} |`),
  '',
  '## 就業規則に入れなかったもの',
  '',
  '国のモデル就業規則の章立てと見比べ、入れなかったものとそのわけです。',
  '',
  '| 入れなかったもの | わけ |',
  '|---|---|',
  ...WORK_RULES_LEFT_OUT.map((x) => `| ${esc(x.what)} | ${esc(x.why)} |`),
  '',
  '## 元の資料',
  '',
  '| 名前 | 資料 | 使い方 |',
  '|---|---|---|',
  ...Object.values(RULE_SOURCES).filter((s) => s.id !== 'own').map((s) => `| ${s.id} | [${esc(s.title)}](${s.url}) | ${esc(s.use)} |`),
  '',
];
const next = lines.join('\n');
if (process.argv.includes('--check')) {
  if (!existsSync(FILE) || readFileSync(FILE, 'utf8') !== next) {
    console.error('会社の決まりの部品の台帳が古くなっています。npm run docs:rule-parts を実行してください');
    process.exit(1);
  }
  console.log('会社の決まりの部品の台帳は最新です');
} else {
  writeFileSync(FILE, next);
  console.log(`部品 ${COMPANY_RULE_KINDS.reduce((n, k) => n + RULE_PARTS[k].length, 0)} 個の台帳を書き込みました: ${FILE}`);
}
