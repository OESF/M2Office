/**
 * @file コミュニティに公開を申し込まれたクルーの確かめ（仕様書 第54.7.3節、Q-498、ADR-0168）。
 *
 * 運営の受け付け（マスター管理画面「クルーの公開」）・`npm run crews:add`・`npm run ext:catalog` で同じ確かめを使う。
 * 形の確かめ（取り込みと同じ）・プログラムが無いこと・評価のケース・インジェクションの印（決まりで見つけるもの）をまとめて返す。
 * 最後に載せるかどうかは運営管理者が読んで決める（印は確かめを助けるもの）。
 */

import type { ToolRegistry } from '../tools/registry.js';
import { loadExtensionFiles, type ExtensionFiles, type ExtensionPackage } from '../extensions/loader.js';
import { agentsWithoutEvals } from '../extensions/devkit.js';
import { crewFlags, type CrewFlag } from '../extensions/crew-flags.js';
import { parseSkill } from '../extensions/skill.js';

/** 確かめの結果。 */
export interface CrewSubmissionCheck {
  /** 読めたクルー。形の確かめが通らなければ `null`。 */
  pkg: ExtensionPackage | null;
  /** 載せられない問題（形・プログラム・評価のケース・ライセンス）。 */
  problems: string[];
  /** ロールに書いたライセンス（無ければ空）。 */
  license: string;
  /** インジェクションの印（載せるかは運営が読んで決める）。 */
  flags: CrewFlag[];
}

/**
 * 公開を申し込まれたクルーのファイルを確かめる。
 *
 * @param files クルーのファイル（パス → 中身）
 * @param registry 道具の一覧（M2Office の道具。社外へ送る道具を見分けるのに使う）
 * @param opts.takenAgents すでにある業務の ID（重なりを問題にする）
 * @param opts.allowUrl 印にしない URL（コミュニティのリポジトリ自身など。製品に場所を書かないため、呼ぶ側が渡す）
 * @remarks 危険度: read（読むだけ）。プログラムは動かさない
 */
export function checkCrewSubmission(files: ExtensionFiles, registry: ToolRegistry, opts: { takenAgents?: Set<string>; allowUrl?: (url: string) => boolean } = {}): CrewSubmissionCheck {
  const { pkg, problems, notices = [] } = loadExtensionFiles(files, registry, { ...(opts.takenAgents ? { takenAgents: opts.takenAgents } : {}) });
  const out = [...problems];
  // プログラムなど、取り込むときに除くファイルがあれば載せない（不変則 I-7）
  out.push(...notices.filter((n) => n.includes('取り込みませんでした') || n.includes('実行しません')));
  let license = '';
  if (pkg) {
    const noEvals = agentsWithoutEvals(pkg);
    if (noEvals.length > 0) out.push(`評価のケース（evals/*.json）がない業務があります: ${noEvals.join('・')}`);
    const role = files.get('ROLE.md') ?? files.get('SKILL.md');
    const fm = role ? parseSkill(new TextDecoder().decode(role)).frontmatter : {};
    license = typeof fm['license'] === 'string' ? fm['license'].trim() : '';
    if (!license) out.push('ロール（ROLE.md）に license（ライセンス）がありません');
  }
  const externalTools = pkg ? pkg.manifest.permissions.tools.filter((t) => registry.get(t)?.risk === 'external-send') : [];
  return { pkg: pkg ?? null, problems: out, license, flags: crewFlags(files, { externalTools, ...(opts.allowUrl ? { allowUrl: opts.allowUrl } : {}) }) };
}

/**
 * クルーの ID を付け替える（文のファイルの中の ID をすべて置き換える）。
 *
 * @remarks コミュニティのリポジトリで ID が重なったときと、公式のひな形にするとき（`template.{名前}`）に、運営が `npm run crews:add` で使う。
 * 表の道具の名前（`x.{ID}.{表}.…`）も一緒に変わる。置き換えたあとは、もう一度 {@link checkCrewSubmission} で確かめる
 */
export function renameCrewId(files: ExtensionFiles, from: string, to: string): ExtensionFiles {
  if (from === to) return new Map(files);
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  return new Map([...files].map(([k, v]) => [k, /\.(md|json|csv|txt|ya?ml)$/i.test(k) ? enc.encode(dec.decode(v).split(from).join(to)) : v]));
}
