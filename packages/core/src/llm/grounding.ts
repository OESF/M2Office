/**
 * @file AI の書いた文の中の数字が、渡した材料にあるかを確かめる部品（仕様書 第58.8.1節・第58.25.3節）。
 *
 * 会計の経営の相談・税の質問と、意思決定支援の討論で使う。数字を作らせないことは頼み方だけでは守れないので、決まったプログラムで突き合わせる。
 */

const UNIT = String.raw`(?:\s?(億円|万円|千円|円|%|パーセント|割|倍|か月|ヶ月|カ月|件|社|人|日|個|回|年|月))?`;
/** 文の中の数字。長い入力で遅くならないよう、桁の数に上限を付ける。 */
const NUMBER = new RegExp(String.raw`(?<![\d.,A-Za-z])(\d{1,4}(?:,\d{3}){1,5}|\d{1,15})(\.\d{1,4})?${UNIT}`, 'g');

/** 文の中の数字を、単位をそろえて取り出す。年と月（2026 年・12 月）と、先の予定（3 か月後・10 日以内）は数えない。 */
export function numbersIn(v: string): { value: number; unit: string }[] {
  const s = v.normalize('NFKC');
  return [...s.matchAll(NUMBER)].flatMap((m) => {
    const n = Number(`${m[1]!.replace(/,/g, '')}${m[2] ?? ''}`);
    const u = m[3] ?? '';
    if (u === '年' || u === '月') return [];
    if ((u === '日' || /^[かヶカ]月$/.test(u)) && /^(?:後|以内|ごと)/.test(s.slice(m.index + m[0].length))) return [];
    if (u === '億円') return [{ value: n * 100_000_000, unit: '円' }];
    if (u === '万円') return [{ value: n * 10_000, unit: '円' }];
    if (u === '千円') return [{ value: n * 1000, unit: '円' }];
    if (u === '割') return [{ value: n * 10, unit: '%' }];
    return [{ value: n, unit: u === 'パーセント' ? '%' : u === 'ヶ月' || u === 'カ月' ? 'か月' : u }];
  });
}

/** 文の中の数字が、すべて材料にあるか。円は「約 12 万円」のような丸めを、% は小数を丸めたものを認める。`only` を渡すと、その数字だけを見る。 */
export function grounded(sentence: string, allowed: { value: number; unit: string }[], only: (n: { value: number; unit: string }) => boolean = () => true): boolean {
  return numbersIn(sentence).filter(only).every((n) => {
    // 単位の無い小さな数（「3 つの案」など）は、額でも率でもない
    if (!n.unit && n.value < 100) return true;
    return allowed.some((a) => {
      if (n.unit && a.unit && a.unit !== n.unit) return false;
      if (a.value === n.value) return true;
      if (n.unit === '円' && n.value >= 1000) { const step = 10 ** Math.max(3, String(Math.round(n.value)).replace(/0+$/, '').length === 0 ? 3 : String(Math.round(n.value)).length - String(Math.round(n.value)).replace(/0+$/, '').length); return Math.round(a.value / step) * step === n.value || Math.floor(a.value / step) * step === n.value; }
      return n.unit === '%' && Number.isInteger(n.value) && Math.round(a.value) === n.value;
    });
  });
}

/** 材料に無い数字のある文を落とす。 */
export function keepGrounded(v: string, allowed: { value: number; unit: string }[]): { text: string; dropped: number } {
  const parts = v.split(/(?<=[。！？\n])/).map((x) => x.trim()).filter(Boolean);
  const ok = parts.filter((p) => grounded(p, allowed));
  return { text: ok.join(''), dropped: parts.length - ok.length };
}
