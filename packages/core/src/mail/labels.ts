/**
 * @file Gmail のラベルを、カテゴリーの手がかりにする（仕様書 第9.5.1.1.4節、ADR-0235）。
 *
 * 本人が Gmail で作ったラベルの名前だけを推論に渡し、仕事のまとまりを表すかどうかは推論が決める。Gmail の側は変えない（Q-321）。
 * 名前は保存せず、プロセスの記憶に数時間だけ置く。
 */

import type { ConnectorPrincipal, MailConnector, MailHead } from '../connectors/types.js';

/** 読んだラベルの一覧を使い回す時間。 */
const KEEP_MS = 6 * 3_600_000;
/** 1 通について推論に渡すラベルの数と、名前の長さ。 */
const PER_MAIL = 5;
const NAME_CHARS = 60;

/** 人ごとのラベルの一覧。 */
export class MailLabels {
  private readonly kept = new Map<string, { at: number; names: Map<string, string> }>();

  constructor(private readonly mail: Pick<MailConnector, 'labelNames'>) {}

  /**
   * メールに本人が付けているラベルの名前を返す関数を用意する。
   *
   * @returns 一覧を読めなければ、いつも空を返す関数（ラベル無しで振り分けを続ける）
   */
  async reader(p: ConnectorPrincipal, now: Date): Promise<(heads: readonly Pick<MailHead, 'labels'>[]) => string[]> {
    if (!this.mail.labelNames) return () => [];
    const key = `${p.tenantId}\u0000${p.userId}`;
    let hit = this.kept.get(key);
    if (!hit || now.getTime() - hit.at >= KEEP_MS) {
      for (const [k, v] of this.kept) if (now.getTime() - v.at >= KEEP_MS) this.kept.delete(k);
      const names = await this.mail.labelNames(p).catch(() => null);
      // 読めなかったときは、1 時間おいてから試す
      hit = names ? { at: now.getTime(), names } : { at: now.getTime() - KEEP_MS + 3_600_000, names: new Map() };
      this.kept.set(key, hit);
    }
    const { names } = hit;
    return (heads) => [...new Set(heads.flatMap((h) => h.labels))].map((id) => names.get(id)?.replace(/\s+/g, ' ').trim().slice(0, NAME_CHARS) ?? '').filter(Boolean).slice(0, PER_MAIL);
  }
}

/** 振り分けの推論に足す、ラベルの決まり。ラベルの付いたメールが無ければ空。 */
export function labelRule(items: readonly { labels?: string[] }[]): string {
  if (!items.some((x) => x.labels?.length)) return '';
  return [
    'labels は、本人が Gmail で付けたラベルの名前です。本人の分け方を知る手がかりにします。',
    '仕事のまとまり（取り組み・相手・用件）を表すラベルなら、category をそれに合わせる。同じまとまりを指すカテゴリーがもうあればその名前を、無ければラベルの名前を書く（「取引先/〇〇」のような入れ子は、終わりの名前だけにする）。続いている案件や本人が直した例に、はっきり合うものがあれば、そちらを先にする。',
    '「あとで読む」「重要」「対応済み」「2025年」のような、読む順番・状態・時期を表すラベルは、category に使わない。group（返事が要るかなど）は、ラベルでは決めない。',
  ].join('\n');
}
