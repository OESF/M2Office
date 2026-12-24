/**
 * @file 申告のデータに、マイナンバーをブラウザーの中だけで書き込む部品（仕様書 第61.11節、ADR-0204）。
 *
 * サーバーは、番号を書く場所を空の要素（{@link MY_NUMBER_SLOT}）で用意したデータを返す。画面がその場所を埋めて保存する。
 * **番号をサーバーに送らない・残さない。** ここの関数をサーバーの処理から呼ばない。
 */

/** 番号を書く場所の印。空の個人番号は、国税庁のスキーマでも正しい形。 */
export const MY_NUMBER_SLOT = '<gen:kojinbango></gen:kojinbango>';

/** 番号を聞く人。 */
export interface MyNumberPerson { name: string; owner: boolean }

const SLOT = /(?:<(\w+)>([^<]*)<\/\1>)?<(\w+)( ID="\w+")?><gen:kojinbango><\/gen:kojinbango><\/\3>/g;
const plain = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');

/** データの中の、番号を書く場所を出てくる順に返す。はじめの 1 つは申告する本人、ほかはすぐ前の欄に名前がある。 */
export function myNumberPeople(xml: string): MyNumberPerson[] {
  const self = /<NOZEISHA_NM ID="NOZEISHA_NM">([^<]*)</.exec(xml)?.[1] ?? '';
  return [...xml.matchAll(SLOT)].map((m) => (m[4] ? { name: plain(self), owner: true } : { name: plain(m[2] ?? ''), owner: false }));
}

/** 打たれた番号を、半角の数字だけにする（全角・空白・ハイフンを直す）。 */
export const myNumberDigits = (s: string): string => s.normalize('NFKC').replace(/[\s\-‐−ー]/g, '');

/** 12 桁で、最後の検査用の数字が合うか。 */
export function isMyNumber(s: string): boolean {
  if (!/^\d{12}$/.test(s)) return false;
  // 省令の式: 下の桁から数えて n 番目（検査用の数字を除く）に、n が 6 までは n+1、7 からは n−5 を掛ける
  const sum = [...s.slice(0, 11)].reverse().reduce((t, c, i) => t + Number(c) * (i < 6 ? i + 2 : i - 4), 0);
  const rest = sum % 11;
  return Number(s[11]) === (rest <= 1 ? 0 : 11 - rest);
}

/**
 * 番号を書き込んだデータを返す。空の人の場所は、要素ごと取り除く。
 *
 * @param numbers {@link myNumberPeople} と同じ並びの番号（半角 12 桁か、空）
 */
export function fillMyNumbers(xml: string, numbers: readonly string[]): string {
  let at = 0;
  let owner = true;
  const out = xml.replace(SLOT, (all, _tag, _name, slot: string, id?: string) => {
    const n = numbers[at++] ?? '';
    if (n !== '' && !isMyNumber(n)) throw new Error('マイナンバーの形が違います');
    if (n !== '') return all.replace(MY_NUMBER_SLOT, `<gen:kojinbango>${n}</gen:kojinbango>`);
    if (id) owner = false;
    return all.replace(`<${slot}${id ?? ''}>${MY_NUMBER_SLOT}</${slot}>`, '');
  });
  return owner ? out : out.replace(/<\w+ IDREF="NOZEISHA_BANGO"\/>/g, '');
}
