/**
 * @file 人と AI の言葉から、科目を 1 つに決める部品（仕様書 第58.31.17節）。秘書の道具・予算・部門で、同じ決まりを使う。
 *
 * 1 つに決まらないときは推測で選ばず、近いものを返して聞き直させる。
 */

/** 科目の名前の書き方をそろえる（全角と半角・空白・大文字と小文字）。 */
export const accountWords = (v: string): string => v.normalize('NFKC').replace(/\s/g, '').toLowerCase();

/** `short` の文字が、順番どおりに `full` の中にあるか。 */
function inOrder(short: string, full: string): boolean {
  let at = 0;
  for (const ch of full) if (ch === short[at]) at += 1;
  return at >= short.length;
}

/**
 * 名前の近い科目を返す。言葉を含む科目が無ければ、略した言い方（「広告費」→「広告宣伝費」。初めの 2 文字が同じで、残りの文字が順番どおりに出てくるもの）を探す。
 */
export function accountsNear<T extends { name: string }>(list: T[], words: string): T[] {
  const name = accountWords(words);
  if (name.length < 2) return [];
  const has = list.filter((a) => accountWords(a.name).includes(name));
  return has.length > 0 || name.length < 3 ? has : list.filter((a) => { const full = accountWords(a.name); return full.startsWith(name.slice(0, 2)) && inOrder(name, full); });
}

/** 科目を名前で 1 つに決める。ぴったり同じか、近いものが 1 つだけのときに決まる。 */
export function accountNamed<T extends { name: string }>(list: T[], words: string): T | undefined {
  const near = accountsNear(list, words);
  return list.find((a) => accountWords(a.name) === accountWords(words)) ?? (near.length === 1 ? near[0] : undefined);
}
