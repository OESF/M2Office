/**
 * @file サイトのチャットで、お客様が書いた個人の情報を伏せる（仕様書 第51.6節、Q-420）。
 *
 * 推論の前に、決まった形のもの（電話番号・メールアドレス・郵便番号・カードや口座らしい長い数字・マイナンバーらしい 12 桁）を機械で伏せる。
 * 推論が見つけた残り（名前・住所・病歴など）は {@link maskFound} で伏せる。伏せる前の文は、どこにも残さない。
 */

/** 伏せたところに入れる言葉。 */
export const SITE_CHAT_MASKS = {
  email: '［メールアドレス］',
  phone: '［電話番号］',
  postal: '［郵便番号］',
  number: '［番号］',
  personal: '［個人の情報］',
} as const;

const EMAIL = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}/g;
const POSTAL = /〒\s?\d{3}-?\d{4}|(?<![\d-])\d{3}-\d{4}(?![\d-])/g;
/** 電話らしい並び（国番号か 0 から始まり、区切りが有っても無くてもよい）。桁数はあとで数える。 */
const PHONE = /(?<![\d+])(?:\+81[-\s]?\d|0\d)[\d\s()-]{7,14}\d(?!\d)/g;
/** 区切りを含む長い数字（カード・口座・マイナンバーなど）。 */
const LONG_NUMBER = /(?<!\d)\d(?:[\s-]?\d){9,22}(?!\d)/g;
/** 口座の番号らしい 7 桁（「口座」の言葉の近く）。 */
const ACCOUNT = /(口座[^0-9]{0,10})(\d{7})(?!\d)/g;

const digits = (s: string) => s.replace(/\D/g, '').length;

/**
 * 決まった形の個人の情報を機械で伏せる（推論の前）。
 *
 * @remarks 全角の英数字は半角にそろえてから探す（NFKC）。返す文もそろえた形になる
 * @returns 伏せた文と、伏せたか
 */
export function maskPersonal(input: string): { text: string; masked: boolean } {
  let masked = false;
  const hit = (to: string) => () => { masked = true; return to; };
  let text = input.normalize('NFKC');
  text = text.replace(EMAIL, hit(SITE_CHAT_MASKS.email));
  text = text.replace(POSTAL, hit(SITE_CHAT_MASKS.postal));
  text = text.replace(PHONE, (m) => {
    const n = digits(m);
    if ((m.startsWith('+81') && n >= 11 && n <= 12) || (!m.startsWith('+') && n >= 10 && n <= 11)) { masked = true; return SITE_CHAT_MASKS.phone; }
    return m;
  });
  text = text.replace(LONG_NUMBER, (m) => (digits(m) >= 10 ? hit(SITE_CHAT_MASKS.number)() : m));
  text = text.replace(ACCOUNT, (_m, head: string) => { masked = true; return `${head}${SITE_CHAT_MASKS.number}`; });
  return { text, masked };
}

/**
 * 推論が見つけた個人の情報（文の一部）を伏せる。
 *
 * @param found 推論が返した、伏せるべき文の一部（そのまま文に含まれるものだけを使う）
 * @remarks 1 字だけ・長すぎる（40 字を超える）・伏せた印そのものは使わない（文を壊さないため）
 */
export function maskFound(text: string, found: readonly unknown[]): { text: string; masked: boolean } {
  let out = text;
  let masked = false;
  const parts = found
    .filter((f): f is string => typeof f === 'string')
    .map((f) => f.normalize('NFKC').trim())
    .filter((f) => f.length >= 2 && f.length <= 40 && !Object.values(SITE_CHAT_MASKS).some((m) => f.includes(m)))
    .sort((a, b) => b.length - a.length);
  for (const p of parts) {
    if (!out.includes(p)) continue;
    out = out.split(p).join(SITE_CHAT_MASKS.personal);
    masked = true;
  }
  return { text: out, masked };
}
