/**
 * @file 秘書からサイネージを使う（仕様書 第31.11.1節・第31.11.2節）。割り込みを出す・消す、画面の状態、割り込みの素材の音、呼び出しの言い回し、画面を切断する、
 * 渡された画像を流れに足す、Google スライドを読み直す、呼び出しの背景の画像と字の置き場所、時間帯を作る・消す、画像表示時間・割り込み表示時間・背景色・ジングルを変える。
 *
 * **秘書の欄で本人が話した回（音声を含む）にだけ使う。** 決まった言い方で見分けてその場で行い、業務の実行・定時実行・ブリーフ・
 * 会話から学ぶ処理・メールや文書を読んだ結果からは呼ばれない（秘書の返事の処理だけが呼ぶ。第31.14節）。推論に選ばせない。
 * 割り込みを出す処理はスタッフのページと同じもの（{@link SignageInterrupts.create}）を通す。
 */

import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ANNOUNCEMENT_BAND_COLORS, SIGNAGE_JINGLES, SIGNAGE_LIMITS, SIGNAGE_TEXT_PLACES, SIGNAGE_TRANSITIONS, SIGNAGE_WEEKDAYS, signageBandLabel, signageSetNotes, signageShape,
  type SignageAsset, type SignageSettings, type SignageTextPlace, type SignageTransition,
} from '@m2office/shared';
import type { SignageService } from '../signage/service.js';
import type { SignageInterrupts } from '../signage/interrupts.js';
import type { SignageSets } from '../signage/sets.js';
import { thumbnailMime, thumbnailPng } from '../signage/thumbnail.js';

/** 秘書がサイネージを使うのに要るもの。 */
export interface SignageSecretaryDeps {
  service: SignageService;
  interrupts: SignageInterrupts;
  /** PDF と Google スライドのまとまり（第31.19.3節） */
  sets: SignageSets;
  /** サイネージを使っていて、利用範囲に入っているか。 */
  access(tenantId: string, userId: string): Promise<unknown>;
  /** 秘書に渡されたファイル（本人のものだけ。無ければ `null`）。流れに足す画像に使う（第31.11.2節） */
  file?(tenantId: string, userId: string, fileId: string): Promise<{ name: string; bytes: Uint8Array } | null>;
}

/** 秘書への依頼。 */
export type SignageRequest =
  | { kind: 'status' }
  | { kind: 'clear'; all: boolean; screens: string[] }
  | { kind: 'show'; text?: string; number?: string; place?: string; assetHint?: string; screens: string[]; seconds?: number; chime?: boolean }
  | { kind: 'asset-jingle'; assetHint: string; jingle: string }
  | { kind: 'template'; template: string }
  | { kind: 'remove'; screen: string }
  | { kind: 'add-file'; screens: string[]; bandStart?: string }
  /** Google スライドを読み直す（第31.19.3節）。`hint` はまとまりの名前 */
  | { kind: 'reread'; hint: string }
  /** 呼び出しの背景にする・やめる（第31.19.2節）。`assetHint` が無く `off` でなければ、渡された画像 */
  | { kind: 'call-back'; assetHint?: string; off?: boolean }
  /** 呼び出しの背景（`assetHint` があればその素材）の、字の置き場所 */
  | { kind: 'text-place'; assetHint?: string; place: SignageTextPlace }
  | { kind: 'band-add'; screens: string[]; start: string; end: string; days: number }
  | { kind: 'band-remove'; screens: string[]; start: string }
  | { kind: 'settings'; patch: Partial<Pick<SignageSettings, 'imageSeconds' | 'interruptSeconds' | 'color' | 'jingle' | 'chime'>> }
  | { kind: 'look'; screens: string[]; transition?: SignageTransition; kenBurns?: boolean };

/** 「17時」「17:30」「5時半」を `HH:MM` に（読めなければ `null`）。 */
function timeOf(t: string): string | null {
  const m = /^(\d{1,2})(?::(\d{2})|時(?:(\d{1,2})分|(半))?)$/.exec(t);
  if (!m) return null;
  const h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : m[3] ? Number(m[3]) : m[4] ? 30 : 0;
  return h < 24 && min < 60 ? `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}` : null;
}

const TIME = '(\\d{1,2}(?::\\d{2}|時(?:\\d{1,2}分|半)?))';

/** 曜日の言い方をビットに（言われなければ毎日）。 */
function daysOf(m: string): number {
  if (/平日/.test(m)) return 31;
  if (/(土日|週末)/.test(m)) return 96;
  if (/毎日/.test(m)) return 127;
  const hit = /([月火水木金土日](?:曜日?)?(?:[・、,と][月火水木金土日](?:曜日?)?)*)(?:曜日?)?(?:の|だけ|に|は)/.exec(m.replace(/(時間帯|月曜?から|日から)/g, ''));
  if (!hit) return 127;
  const bits = SIGNAGE_WEEKDAYS.filter((d) => hit[1]!.includes(d.label)).reduce((a, d) => a | d.bit, 0);
  return bits || 127;
}

/** 「入口の画面」「入口に」から画面の名前を取り出す（流れ・時間帯の頼み）。 */
function flowScreens(raw: string): string[] {
  const m = raw.normalize('NFKC').replace(/\s+/g, '');
  const hit = /^(?:サイネージの)?([^「『、。のに]+?)の画面/.exec(m) ?? /^([^「『、。のに\d]+?)(?:の流れ|のスケジュール|[にの]\d)/.exec(m);
  if (!hit) return [];
  return hit[1]!.split(/[と・]/).map((x) => x.trim()).filter((x) => x && !/^(この画像|この写真|画像|写真|サイネージ|画面|全部|すべて|平日|土日|週末|毎日|今日|明日|[月火水木金土日](?:曜日?)?)$/.test(x));
}

/** 色の名前か `#RRGGBB`（読めなければ `null`）。 */
function colorOf(word: string): string | null {
  const w = word.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(w)) return w;
  const named = ANNOUNCEMENT_BAND_COLORS.find((c) => c.label === word.trim() || (word.trim() === '紺' && c.id === 'navy') || (word.trim() === 'グレー' && c.id === 'gray') || (word.trim() === 'オレンジ' && c.id === 'orange'));
  return named ? named.color : null;
}

/** 「〇〇を呼び出しの背景にして」。 */
// @wordlist 定型（第49.4節）
const CALL_BACK = /^(?:サイネージの)?(.+?)を(?:サイネージの)?(?:呼び出し|割り込み)の背景に(?:して|使って|変えて|設定して)/;
/** 「呼び出しの字を左に出して」「焼き上がりの案内の字を上にして」。 */
// @wordlist 定型（第49.4節）
const TEXT_PLACE = /^(?:サイネージの)?(?:呼び出し(?:の背景)?|割り込み|(.+?)の案内)の(?:字|文字|番号)を(上|下|左|右|真ん中|中央)に/;
/** 「〇〇の画像に」と、その後の「〜と出して」の目印。 */
// @wordlist 定型（第49.4節）
const ONTO_IMAGE = /の(?:画像|写真|案内)に[、,\s]*/;
// @wordlist 定型（第49.4節）
const SAID_SHOW = /(?:と|って)(?:出して|表示して)/;
/**
 * 「焼き上がりの画像に、食パン 10 時と出して」「焼き上がりの画像に「食パン 10 時」を出して」から、素材の名前と文を取り出す。
 *
 * @remarks 目印の位置で前から順に切る。1 つの正規表現にまとめると、長い文で遅くなる
 */
function onImage(raw: string): { hint: string; text: string } | null {
  const at = ONTO_IMAGE.exec(raw);
  const hint = at ? raw.slice(0, at.index).replace(/^サイネージの/, '') : '';
  if (!at || !hint) return null;
  const rest = raw.slice(at.index + at[0].length);
  const close = { '「': '」', '『': '』', '"': '"' }[rest[0] ?? ''];
  const end = close ? rest.indexOf(close, 1) : SAID_SHOW.exec(rest)?.index ?? -1;
  if (end < 1 || (close && !/^[^「『]*(?:出して|表示して)/.test(rest.slice(end + 1)))) return null;
  const text = rest.slice(close ? 1 : 0, end).trim();
  return text ? { hint, text } : null;
}

/** 「店内の案内のスライドを読み直して」。 */
// @wordlist 定型（第49.4節）
const REREAD = /^(?:サイネージの)?(.+?)の?(?:google)?スライドを(?:読み直して|読みなおして|更新して|最新にして)/i;

/**
 * 画像を渡したときの、流れに足す依頼と、呼び出しの背景にする依頼を見分ける（第31.11.2節・第31.19.2節）。
 *
 * @returns サイネージへの依頼でなければ `null`（ほかの業務への取次に回す）
 */
export function signageFileRequest(message: string): Extract<SignageRequest, { kind: 'add-file' | 'call-back' }> | null {
  const m = message.normalize('NFKC').replace(/\s+/g, '');
  if (CALL_BACK.test(m)) return { kind: 'call-back' };
  if (!/(サイネージ|流れ|スケジュール|画面)/.test(m) || !/(足して|入れて|追加|流して|加えて)/.test(m)) return null;
  const band = new RegExp(`${TIME}(?:から|〜|~)(?:の)?(?:時間帯|流れ|スケジュール)`).exec(m);
  const start = band ? timeOf(band[1]!) : null;
  return { kind: 'add-file', screens: flowScreens(message), ...(start ? { bandStart: start } : {}) };
}

// @wordlist 形を読む（第49.4節）
const QUOTED = /[「『"](.+?)[」』"]/;
/** 呼び出しの文そのもの（「〇番の方・患者様・お客様」で始まり「ください」「どうぞ」で終わる。空白を除いた形で見る）。 */
// @wordlist 定型（第49.4節）
const CALL_SENTENCE = /^\d{1,4}番(?:の)?(?:方|患者様|患者さん|お客様|お客さま|さん)[、,]?.+(?:ください|くださいませ|どうぞ)[。.!！]*$/;

/** 「待合だけに」「入口と待合に」「入口の画面に」から画面の名前を取り出す（かぎかっこの中は見ない）。 */
export function screensIn(message: string): string[] {
  const m = message.replace(/[「『][^」』]*[」』]/g, '「」').replace(/\s+/g, '');
  const hit = /^(?:サイネージの)?([^「『、。]+?)(?:の画面)?(?:だけ|のみ)(?:に|へ)/.exec(m)
    ?? /^(?:サイネージの)?([^「『、。]+?)の画面(?:だけ)?(?:に|へ)/.exec(m)
    ?? /^(?:サイネージの)?([^「『、。]+?)(?:に|へ)(?:「」|だけ)/.exec(m)
    ?? /を(?:サイネージの)?([^「『、。を]+?)(?:の画面)?(?:だけ)?(?:に|へ)(?:だけ)?(?:出|表示|流)/.exec(m);
  if (!hit) return [];
  return hit[1]!.split(/[と・,、]/).map((x) => x.trim()).filter((x) => x && !/^(画面|サイネージ|全部|すべて|全画面|みんな)$/.test(x) && !/\d+番/.test(x));
}

/**
 * サイネージへの依頼を見分ける。
 *
 * @returns サイネージへの依頼でなければ `null`（ふつうの会話に回す）
 */
export function signageRequest(message: string): SignageRequest | null {
  const raw = message.normalize('NFKC').trim();
  const m = raw.replace(/\s+/g, '');
  if (/(方法|やり方|どうやって|とは|仕組み|できる\?|できますか)/.test(m)) return null;
  if (/サイネージ.*(つなが|状態|動いて|映って)|(画面|サイネージ).*(つながって|オンライン)/.test(m)) return { kind: 'status' };
  // 時間帯を作る・消す（第31.11.2節）
  if (/時間帯/.test(m)) {
    const range = new RegExp(`${TIME}(?:から|〜|~|-)${TIME}`).exec(m);
    if (range && /(作って|足して|追加|作成|設けて)/.test(m)) {
      const start = timeOf(range[1]!);
      const end = timeOf(range[2]!);
      if (start && end) return { kind: 'band-add', screens: flowScreens(raw), start, end, days: daysOf(m) };
    }
    const one = new RegExp(`${TIME}(?:から|〜|~)?(?:の)?時間帯`).exec(m);
    if (one && /(消して|削除|なくして|やめて)/.test(m)) {
      const start = timeOf(one[1]!);
      if (start) return { kind: 'band-remove', screens: flowScreens(raw), start };
    }
  }
  // 画像なしで「流れに足して」は、画像を渡すよう答える
  if (/(画像|写真).*(流れ|スケジュール|サイネージ)|(流れ|スケジュール|サイネージ).*(画像|写真)/.test(m) && /(足して|入れて|追加|加えて)/.test(m)) return { kind: 'add-file', screens: flowScreens(raw) };
  // 会社の設定（管理者。第31.11.2節）
  const imgSec = /(?:サイネージの)?(?:画像|素材)の?(?:表示の?)?(?:秒数|時間)を(\d{1,3})秒/.exec(m);
  if (imgSec) return { kind: 'settings', patch: { imageSeconds: Number(imgSec[1]) } };
  const intSec = /割り込み(?:の秒数|の?表示時間)?(?:は|を)(\d{1,2})秒に/.exec(m);
  if (intSec) return { kind: 'settings', patch: { interruptSeconds: Number(intSec[1]) } };
  const color = /(?:背景色|背景の色|店の色)を(.+?)に(?:して|変えて)/.exec(m);
  if (color) {
    const c = colorOf(color[1]!);
    if (c) return { kind: 'settings', patch: { color: c } };
  }
  const sound = /(?:(?:サイネージ|呼び出し|割り込み)の(?:音|ジングル)|ジングル)を(.+?)に(?:して|変えて)/.exec(m);
  if (sound) {
    const j = SIGNAGE_JINGLES.find((x) => x.label === sound[1] || x.id === sound[1]);
    if (j) return { kind: 'settings', patch: { jingle: j.id, chime: true } };
  }
  if (/(?:(?:サイネージ|呼び出し|割り込み)の(?:音|ジングル)|ジングル)を?(?:鳴らさないで|止めて|消して|なしにして|切って)/.test(m)) return { kind: 'settings', patch: { chime: false } };
  if (/(?:(?:サイネージ|呼び出し|割り込み)の(?:音|ジングル)|ジングル)を?(?:鳴らして|戻して|入れて)/.test(m)) return { kind: 'settings', patch: { chime: true } };
  // 画面の切り替え方と画像の動き（第31.6.2節。画面の名前が無ければすべての画面）
  const tr = /切り替え(?:方)?を(フェード|スライド|ワイプ|ズーム|なし)に(?:して|変えて)/.exec(m);
  if (tr) return { kind: 'look', screens: flowScreens(raw), transition: SIGNAGE_TRANSITIONS.find((t) => t.label === tr[1])!.id };
  if (/(?:画像|写真)の動きを?(?:止めて|なくして|やめて|切って)/.test(m)) return { kind: 'look', screens: flowScreens(raw), kenBurns: false };
  if (/(?:画像|写真)を?(?:ゆっくり)?(?:動かして|動きをつけて)|(?:画像|写真)の動きを?(?:つけて|入れて)/.test(m)) return { kind: 'look', screens: flowScreens(raw), kenBurns: true };
  const seconds = Number(/(\d{1,2})秒/.exec(m)?.[1]) || undefined;
  const chime = /音(なし|無し|を?鳴らさず|を?出さず)/.test(m) ? false : undefined;
  // 呼び出しの背景と、字の置き場所（第31.19.2節。「呼び出しの背景を消して」を、割り込みを消す頼みと取り違えないよう先に見る）
  if (/(呼び出し|割り込み)の背景(?:の?画像)?を?(?:やめて|外して|なしに|消して|なくして|元に戻して)/.test(m)) return { kind: 'call-back', off: true };
  const back = CALL_BACK.exec(m);
  // 「この画像を…」は、何を指すかを会話の中から読むので、推論に任せる
  if (back) return /^(この|その|これ|それ|さっき|いま|今)/.test(back[1]!) ? null : { kind: 'call-back', assetHint: back[1]! };
  const tp = TEXT_PLACE.exec(m);
  if (tp) {
    const place = (Object.keys(SIGNAGE_TEXT_PLACES) as SignageTextPlace[]).find((p) => SIGNAGE_TEXT_PLACES[p] === tp[2]) ?? 'center';
    return { kind: 'text-place', ...(tp[1] ? { assetHint: tp[1] } : {}), place };
  }
  // Google スライドを読み直す（第31.19.3節）。合う素材が無ければ、ふつうの会話に回す
  const reread = REREAD.exec(m);
  if (reread) return { kind: 'reread', hint: reread[1]! };
  // 割り込みを消す（「呼び出しを消して」「全部消して」）
  if (/(呼び出し|割り込み|案内|サイネージ|画面の表示).*(消して|止めて|取り消して|下げて)|^(全部|すべて)消して/.test(m)) {
    return { kind: 'clear', all: /(全部|すべて|全て)/.test(m), screens: screensIn(raw) };
  }
  // 呼び出しの言い回し（管理者）
  const tpl = /言い回しを[「『](.+?)[」』]に/.exec(raw);
  if (tpl) {
    let n = 0;
    const template = tpl[1]!.replace(/[〇○◯]+|\{番号\}|\{場所\}/g, (x) => (x.startsWith('{') ? x : ++n === 1 ? '{番号}' : '{場所}'));
    return { kind: 'template', template };
  }
  // 画面を切断する（管理者）
  const rm = /^(.+?)の画面を(?:外して|切断して)/.exec(m);
  if (rm) return { kind: 'remove', screen: rm[1]! };
  // 割り込みの素材の音（「焼き上がりの案内はベルにして」）
  const jg = /^(.+?)(?:の案内)?は(.+?)(?:の音)?にして/.exec(m);
  if (jg) {
    const j = SIGNAGE_JINGLES.find((x) => x.label === jg[2] || x.id === jg[2]);
    if (j) return { kind: 'asset-jingle', assetHint: jg[1]!, jingle: j.id };
  }
  // 画像の上に文をのせて出す（第31.19.2節）。合う素材が無ければ、ふつうの会話に回す
  const on = onImage(raw);
  if (on) return { kind: 'show', assetHint: on.hint, text: on.text, screens: [], seconds, chime };
  const screens = screensIn(raw);
  // 呼び出しの文そのもの（「12番の方、第2診療室へお入りください。」）は、その文をそのまま出す（すべての画面。第31.11.1節）
  if (!QUOTED.test(raw) && CALL_SENTENCE.test(m)) {
    return { kind: 'show', text: raw.replace(/[。.!！]+$/, ''), screens: [], seconds, chime };
  }
  // 番号で呼ぶ（「12番の方を呼んで」「12番、レントゲン室」）
  const short = /^(\d{1,4})番[、,](.+?)(?:へ|に)?(?:呼んで|呼び出して)?$/.exec(m);
  if (short && !QUOTED.test(raw)) return { kind: 'show', number: short[1]!, place: short[2]!, screens: [], seconds, chime };
  const call = /(\d{1,4})番(?:の(?:方|患者様|お客様))?(?:を|さんを)?[、,]?(?:(.+?)(?:に|へ))?(?:呼んで|呼び出して|お呼びして|案内して)?$/.exec(m);
  if (call && (/(呼んで|呼び出して|お呼び|案内して)/.test(m) || /^\d{1,4}番[、,]/.test(m))) {
    const placeRaw = call[2] ?? (/^\d{1,4}番[、,](.+?)$/.exec(m)?.[1] ?? '');
    const place = placeRaw.replace(/(に|へ)(呼んで|呼び出して)?$/, '').replace(/(呼んで|呼び出して|お呼びして|案内して)$/, '');
    return { kind: 'show', number: call[1]!, ...(place ? { place } : {}), screens, seconds, chime };
  }
  // かぎかっこの文をそのまま出す（秘書が言い換えない）
  const quoted = QUOTED.exec(raw);
  if (quoted && /(出して|表示して|流して|映して)/.test(m)) return { kind: 'show', text: quoted[1]!, screens, seconds, chime };
  // 「〜って出して」は、その文を出す
  const said = /^(.+?)って(?:サイネージに|画面に)?(?:出して|表示して)/.exec(raw.replace(/^(?:サイネージ|画面)に/, ''));
  if (said) return { kind: 'show', text: said[1]!.trim(), screens, seconds, chime };
  // 「焼き上がりの案内を出して」は、割り込みの素材の名前で選ぶ（合うものが無ければ、ふつうの会話に回す）
  // 「去年の保守契約書を出して」のような、資料を探す頼みは取らない（サイネージ・画面・案内・表示の言葉があるときだけ。仕様書 第10.7.4.6節）
  const hint = /^(?:サイネージに)?(.+?)(?:の案内)?を(?:サイネージに)?(?:出して|表示して)/.exec(m);
  if (hint && /サイネージ|画面|案内|表示して/.test(m)) return { kind: 'show', assetHint: hint[1]!, screens, seconds, chime };
  return null;
}

const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
/** 名前の合う素材（ぴったりを先に、無ければ片方がもう片方を含むもの）。 */
const findByName = <T extends { name: string }>(assets: T[], hint: string): T | undefined => {
  const h = norm(hint);
  return assets.find((a) => norm(a.name) === h) ?? assets.find((a) => norm(a.name).includes(h) || h.includes(norm(a.name)));
};

/**
 * 割り込みを出す・消す前に、本人に確かめる文（会社の自動化ポリシーで社内への書き込みを確かめる会社。第31.11.1節・第31.17節 #8）。
 *
 * @returns 確かめる依頼でなければ `null`（出す・消す以外は確かめない）
 */
export function signageConfirmText(req: SignageRequest): string | null {
  if (req.kind !== 'show' && req.kind !== 'clear') return null;
  const where = req.screens.length ? `${req.screens.join('と')}の画面` : 'すべての画面';
  if (req.kind === 'clear') return `${req.all || req.screens.length ? `${where}の割り込み` : 'いま表示しているメッセージ'}を消します。よろしいですか？（はい／いいえ）`;
  const what = req.assetHint ? `「${req.assetHint}」${req.text ? `の画像に「${req.text}」` : ''}` : req.number ? `${req.number}番の呼び出し${req.place ? `（${req.place}）` : ''}` : `「${req.text ?? ''}」`;
  return `${where}に${what}を表示します。よろしいですか？（はい／いいえ）`;
}

/** 確かめに「はい」と答えたか。 */
// @wordlist 定型（第49.4節）
export const SIGNAGE_YES = /^(はい|うん|ええ|お願い(します)?|出して(ください)?|消して(ください)?|ok|オーケー|大丈夫|それで(お願いします)?)[。！!、\s]*$/i;
/** 確かめに「いいえ」と答えたか。 */
// @wordlist 安全の側（第49.4節）
export const SIGNAGE_NO = /^(いいえ|いや|やめて|やめる|やめます|キャンセル|取りやめ|やっぱりやめ)/;

/**
 * サイネージへの依頼に答える（その場で行う）。
 *
 * @param admin 本人が管理者か（言い回しを変える・画面を外すのは管理者だけ）
 * @returns 答えの文。サイネージへの依頼でなかったとき（合う割り込みの素材が無いなど）は `null`
 * @remarks 危険度: write-internal（会社のサイネージの画面に出す・消す。社外への送信に当たらない。ADR-0051）
 */
export async function answerSignage(deps: SignageSecretaryDeps, tenantId: string, userId: string, admin: boolean, req: SignageRequest, fileId?: string): Promise<string | null> {
  const { service, interrupts } = deps;
  const screens = (await service.deps.store.listScreens(tenantId)).filter((s) => s.status === 'active');
  const byName = (names: string[]) => screens.filter((s) => names.some((n) => norm(n) === norm(s.name)));
  const allNames = () => screens.map((s) => s.name).join('・') || 'なし';
  /** 流れ・時間帯の頼みの画面（名前が無く画面が 1 つならその画面。決まらなければ尋ねる文）。 */
  const oneScreen = (wanted: string[]): { id: string; name: string } | string => {
    if (wanted.length) {
      const hit = byName(wanted);
      return hit.length === 1 ? hit[0]! : `「${wanted.join('・')}」という画面がありません（画面: ${allNames()}）。`;
    }
    if (screens.length === 1) return screens[0]!;
    return screens.length ? `どの画面かを教えてください（画面: ${allNames()}）。「入口の画面のスケジュールに追加して」のように言えます。` : '登録した画面はまだありません。';
  };
  /** 渡された画像を素材に登録する。できなければ、本人に返す文。 */
  const addFile = async (): Promise<SignageAsset | string> => {
    const f = deps.file && fileId ? await deps.file(tenantId, userId, fileId).catch(() => null) : null;
    if (!f) return '渡されたファイルが見つかりませんでした。';
    const mime = thumbnailMime(f.bytes);
    if (!mime) return 'サイネージに入れられるのは、JPEG か PNG の画像です。動画・PDF・PowerPoint は、サイネージの画面から追加してください。';
    if (f.bytes.length > SIGNAGE_LIMITS.imageBytes) return '画像が大きすぎます（5 MB まで）。サイネージの画面から足すと、縮めてから入れます。';
    const dir = await mkdtemp(join(tmpdir(), 'm2o-sec-'));
    try {
      const path = join(dir, 'image');
      await writeFile(path, f.bytes);
      const added = await service.addAsset(tenantId, userId, {
        path, bytes: f.bytes.length, sha256: createHash('sha256').update(f.bytes).digest('hex'), mime, name: f.name.replace(/\.[a-z0-9]+$/i, '').slice(0, 60) || '画像', thumbnail: thumbnailPng(f.bytes),
      });
      return 'error' in added ? `足せませんでした（${added.error}）。` : added.asset;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
  if (req.kind === 'call-back') {
    if (!admin) return '呼び出しの背景を変えられるのは管理者です。管理者に頼んでください。';
    const all = await service.deps.store.listAssets(tenantId);
    if (req.off) {
      const now = all.filter((a) => a.isCallBack);
      for (const a of now) await service.setInterruptAsset(tenantId, userId, a.id, { isCallBack: false });
      return now.length ? '呼び出しの背景の画像をやめました。これからは背景色で出します。' : '呼び出しの背景の画像は使っていません。';
    }
    const a = req.assetHint ? findByName(all.filter((x) => x.kind === 'image'), req.assetHint) : await addFile();
    if (!a || typeof a === 'string') return a ?? null;
    const r = await service.setInterruptAsset(tenantId, userId, a.id, { isCallBack: true });
    if ('error' in r) return `呼び出しの背景にできませんでした（${r.error}）。`;
    const shape = signageShape(a.width, a.height) === 'landscape' ? '横' : '縦';
    return `「${a.name}」を、${shape}の画面の呼び出しの背景にしました。字は${SIGNAGE_TEXT_PLACES[r.asset.textPlace ?? 'bottom']}に出します。`;
  }
  if (req.kind === 'text-place') {
    if (!req.assetHint && !admin) return '呼び出しの背景の、字の置き場所を変えられるのは管理者です。管理者に頼んでください。';
    const all = await service.deps.store.listAssets(tenantId);
    const hit = req.assetHint ? findByName(all.filter((a) => a.isInterrupt && a.kind === 'image'), req.assetHint) : undefined;
    const target = req.assetHint ? (hit ? [hit] : []) : all.filter((a) => a.isCallBack);
    if (!target.length) return req.assetHint ? null : '呼び出しの背景の画像は、まだ決まっていません。サイネージの素材で「呼び出しの背景に使う」に印を付けてください。';
    const done: string[] = [];
    for (const a of target) if (!('error' in await service.setInterruptAsset(tenantId, userId, a.id, { textPlace: req.place }))) done.push(a.name);
    return done.length ? `${done.map((n) => `「${n}」`).join('と')}の字を、${SIGNAGE_TEXT_PLACES[req.place]}に出すようにしました。` : '縦の画像では、字を左や右には置けません。上・下・中央から選んでください。';
  }
  if (req.kind === 'add-file') {
    if (!fileId) return 'サイネージのスケジュールに追加する画像を、秘書の欄のクリップで渡してください（JPEG か PNG）。';
    const target = oneScreen(req.screens);
    if (typeof target === 'string') return target;
    const flow = await service.flow(tenantId, target.id);
    if (!flow) return `「${target.name}」の画面が見つかりません。`;
    const band = req.bandStart ? flow.bands.find((b) => b.start === req.bandStart) ?? null : null;
    if (req.bandStart && !band) return `「${target.name}」に ${req.bandStart} から始まる時間帯がありません（${flow.bands.map(signageBandLabel).join('・') || '時間帯なし'}）。`;
    const asset = await addFile();
    if (typeof asset === 'string') return asset;
    for (let i = 0; i < 2; i += 1) {
      const cur = await service.flow(tenantId, target.id, band?.id ?? null);
      if (!cur) break;
      const r = await service.replaceFlow(tenantId, userId, target.id, [...cur.entries, { assetId: asset.id, seconds: null }], cur.version, band?.id ?? null);
      if (!('error' in r)) return `「${target.name}」の${band ? `時間帯（${signageBandLabel(band)}）の` : 'いつもの'}スケジュールの最後に「${asset.name}」を追加しました。`;
    }
    return '素材には入れましたが、スケジュールに追加できませんでした。サイネージの画面から追加してください。';
  }
  if (req.kind === 'reread') {
    const set = findByName((await deps.sets.list(tenantId)).filter((s) => s.kind === 'slides'), req.hint);
    if (!set) return null;
    const r = await deps.sets.readSlides({ tenantId, userId }, { setId: set.id });
    if ('error' in r) return `「${set.name}」を読み直せませんでした（${r.error}）。いま流しているものは、そのままです。`;
    return `「${set.name}」を読み直しました（${r.set.pages} ページ）。${signageSetNotes(r).map((n) => `${n}。`).join('')}`;
  }
  if (req.kind === 'band-add') {
    const target = oneScreen(req.screens);
    if (typeof target === 'string') return target;
    const r = await service.addBand(tenantId, userId, target.id, { start: req.start, end: req.end, days: req.days });
    if ('error' in r) return `時間帯を作れませんでした（${r.error}）。`;
    return `「${target.name}」に時間帯「${signageBandLabel(r.band)}」を作りました。サイネージの画面でその時間帯のスケジュールに素材を並べるか、画像を渡して「${r.band.start} からの流れに足して」と頼んでください（空の間はいつもの流れを流します）。`;
  }
  if (req.kind === 'band-remove') {
    const target = oneScreen(req.screens);
    if (typeof target === 'string') return target;
    const flow = await service.flow(tenantId, target.id);
    const band = flow?.bands.find((b) => b.start === req.start);
    if (!band) return `「${target.name}」に ${req.start} から始まる時間帯がありません（${flow?.bands.map(signageBandLabel).join('・') || '時間帯なし'}）。`;
    await service.deleteBand(tenantId, userId, band.id);
    return `「${target.name}」の時間帯「${signageBandLabel(band)}」と、そのスケジュールを削除しました（素材は残っています）。`;
  }
  if (req.kind === 'look') {
    const target = req.screens.length ? byName(req.screens) : screens;
    if (!target.length) return req.screens.length ? `「${req.screens.join('・')}」という画面がありません（画面: ${allNames()}）。` : '登録した画面がありません。';
    for (const s of target) {
      const r = await service.updateScreen(tenantId, userId, s.id, { ...(req.transition ? { transition: req.transition } : {}), ...(req.kenBurns !== undefined ? { kenBurns: req.kenBurns } : {}) });
      if ('error' in r) return `${s.name}を直せませんでした（${r.error}）。`;
    }
    const names = target.map((s) => s.name).join('と');
    if (req.transition) return `${names}の切り替えを${SIGNAGE_TRANSITIONS.find((t) => t.id === req.transition)?.label ?? req.transition}にしました。`;
    return req.kenBurns ? `${names}で、画像をゆっくり動かすようにしました。` : `${names}の画像の動きを止めました。`;
  }
  if (req.kind === 'settings') {
    if (!admin) return 'サイネージの設定は管理者が変えられます。管理者に頼んでください。';
    const p = req.patch;
    if (p.imageSeconds !== undefined && (p.imageSeconds < SIGNAGE_LIMITS.minSeconds || p.imageSeconds > SIGNAGE_LIMITS.maxSeconds)) return `画像表示時間は ${SIGNAGE_LIMITS.minSeconds}〜${SIGNAGE_LIMITS.maxSeconds} 秒にしてください。`;
    if (p.interruptSeconds !== undefined && (p.interruptSeconds < SIGNAGE_LIMITS.minInterruptSeconds || p.interruptSeconds > SIGNAGE_LIMITS.maxInterruptSeconds)) return `割り込み表示時間は ${SIGNAGE_LIMITS.minInterruptSeconds}〜${SIGNAGE_LIMITS.maxInterruptSeconds} 秒にしてください。`;
    const settings = await service.settings(tenantId);
    await service.deps.repo.saveTenantSettings(tenantId, 'signage', { ...settings, ...p }, userId);
    service.settingsChanged(tenantId);
    const said = [
      p.imageSeconds !== undefined ? `画像表示時間を ${p.imageSeconds} 秒` : '',
      p.interruptSeconds !== undefined ? `割り込み表示時間を ${p.interruptSeconds} 秒` : '',
      p.color ? `背景色を${ANNOUNCEMENT_BAND_COLORS.find((c) => c.color === p.color)?.label ?? p.color}` : '',
      p.jingle ? `ジングルを${SIGNAGE_JINGLES.find((j) => j.id === p.jingle)?.label ?? p.jingle}` : '',
      p.chime === false ? 'ジングルを鳴らさないよう' : p.chime === true && !p.jingle ? 'ジングルを鳴らすよう' : '',
    ].filter(Boolean);
    return `${said.join('、')}にしました。すぐ画面に届きます。`;
  }
  if (req.kind === 'status') {
    const o = await service.overview(tenantId);
    if (!o.screens.length) return '登録した画面はまだありません。';
    const ago = (iso: string | null) => (iso ? `${Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000))} 分前` : '通信なし');
    return o.screens.map((s) => `${s.name}: ${s.online ? '接続中' : `未接続（最後の通信 ${ago(s.lastSeenAt)}）`}${s.lastReport?.audio === false ? '・音が出せません' : ''}`).join('\n');
  }
  if (req.kind === 'clear') {
    const target = req.screens.length ? byName(req.screens) : null;
    if (req.screens.length && !target?.length) return `「${req.screens.join('・')}」という画面がありません（画面: ${screens.map((s) => s.name).join('・')}）。`;
    if (req.all || target) {
      const n = await interrupts.clearAll(tenantId, userId, target?.map((s) => s.id));
      return n ? `${target ? target.map((s) => s.name).join('と') + 'の' : ''}割り込みを消しました。` : '出している割り込みはありません。';
    }
    // いま出しているもの（最新）を消す
    const latest = (await interrupts.recent(tenantId)).find((i) => i.targets.some((t) => t.state === 'showing' || t.state === 'waiting'));
    if (!latest) return '表示しているメッセージはありません。';
    await interrupts.clear(tenantId, userId, latest.id);
    return '割り込みを消しました。';
  }
  if (req.kind === 'template') {
    if (!admin) return '呼び出しの言い回しは管理者が変えられます。管理者に頼んでください。';
    if (!req.template.includes('{番号}')) return '言い回しには番号の場所（〇）を入れてください。';
    const settings = await service.settings(tenantId);
    const key = req.template.includes('{場所}') ? 'callTemplate' : 'callTemplateNoPlace';
    await service.deps.repo.saveTenantSettings(tenantId, 'signage', { ...settings, [key]: req.template }, userId);
    service.settingsChanged(tenantId);
    return `呼び出しの言い回しを「${req.template.replace('{番号}', '〇').replace('{場所}', '〇〇')}」にしました。`;
  }
  if (req.kind === 'remove') {
    if (!admin) return '画面を外せるのは管理者です。管理者に頼んでください。';
    const s = byName([req.screen])[0];
    if (!s) return `「${req.screen}」という画面がありません（画面: ${screens.map((x) => x.name).join('・') || 'なし'}）。`;
    await service.removeScreen(tenantId, userId, s.id);
    return `「${s.name}」の画面を切断しました。30 日のうちに同じ端末で登録し直せば、名前とスケジュールのまま戻ります。`;
  }
  const assets = (await service.deps.store.listAssets(tenantId)).filter((a) => a.isInterrupt);
  const findAsset = (hint: string) => findByName(assets, hint);
  if (req.kind === 'asset-jingle') {
    const a = findAsset(req.assetHint);
    if (!a) return null;
    await service.setInterruptAsset(tenantId, userId, a.id, { jingle: req.jingle });
    return `「${a.name}」の音を${SIGNAGE_JINGLES.find((j) => j.id === req.jingle)?.label ?? req.jingle}にしました。`;
  }
  // 出す
  const target = req.screens.length ? byName(req.screens) : null;
  if (req.screens.length && !target?.length) {
    // 名前の合う画面が無ければ出さない（違う画面に出さないため）
    return `「${req.screens.join('・')}」という画面がありません（画面: ${screens.map((s) => s.name).join('・') || 'なし'}）。表示していません。`;
  }
  let assetId: string | undefined;
  let label = '';
  if (req.assetHint) {
    const a = findAsset(req.assetHint);
    if (!a) return null;
    if (req.text && a.kind !== 'image') return `「${a.name}」は画像ではないので、メッセージをのせられません。`;
    assetId = a.id;
    label = a.name;
  }
  const r = await interrupts.create(tenantId, userId, {
    ...(assetId ? { assetId } : {}), ...(req.text ? { text: req.text } : {}), ...(req.number ? { number: req.number } : {}), ...(req.place ? { place: req.place } : {}),
    ...(target ? { screens: target.map((s) => s.id) } : {}), ...(req.seconds ? { seconds: req.seconds } : {}), ...(req.chime !== undefined ? { chime: req.chime } : {}),
  }, 'secretary');
  if ('error' in r) return `表示できませんでした（${r.error}）。`;
  const names = (ids: string[]) => ids.map((id) => screens.find((s) => s.id === id)?.name).filter(Boolean).join('と');
  if (!r.screens.length) return `同じメッセージを${names(r.merged)}に表示しています。`;
  const said = (await interrupts.recent(tenantId)).find((i) => i.id === r.id)?.text;
  const shown = `${assetId ? `「${label}」` : ''}${assetId && said ? 'の画像に' : ''}${said ? `『${said}』` : ''}`;
  return `${names(r.screens)}に${shown}を表示しました。`;
}
