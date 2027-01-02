/**
 * @file サイネージ（内蔵の拡張）の型（仕様書 第31章、ADR-0051）。
 *
 * 画面（端末 1 台に 1 画面・1 社 3 台まで）・素材（画像・動画・HTML）・流れ（画面ごとの素材の並び）・割り込み・ジングル・呼び出しの受け口を持つ。
 * 料金は取らない標準の機能で、会社ごとに入り切りする（既定は切り。第31.2節）。
 */

/** サイネージの拡張の ID（内蔵の拡張。第12.13節）。 */
export const SIGNAGE_EXTENSION_ID = 'signage';

/** 1 社で登録できる画面の数（全社共通の決まり。第31.4節）。 */
export const SIGNAGE_MAX_SCREENS = 3;

/** 1 社の素材の合計の上限（バイト。2 GB。第31.4節・Q-141 決定）。 */
export const SIGNAGE_STORAGE_LIMIT = 2 * 1024 * 1024 * 1024;

/** 素材の大きさの上限（第31.6.1節）。画像は縮めた後、動画はそのまま。 */
/** 素材と素材の切り替え方（画面ごとに 1 つ。第31.6.2節）。 */
export type SignageTransition = 'fade' | 'slide' | 'wipe' | 'zoom' | 'none';

/** 切り替え方の一覧（画面に出す名前。既定はフェード）。 */
export const SIGNAGE_TRANSITIONS: readonly { id: SignageTransition; label: string }[] = [
  { id: 'fade', label: 'フェード' }, { id: 'slide', label: 'スライド' }, { id: 'wipe', label: 'ワイプ' }, { id: 'zoom', label: 'ズーム' }, { id: 'none', label: 'なし' },
];

export const SIGNAGE_LIMITS = {
  imageBytes: 5 * 1024 * 1024,
  videoBytes: 200 * 1024 * 1024,
  /** 動画の長さの上限（ミリ秒。10 分。第31.6.1節・Q-147）。 */
  videoMs: 10 * 60 * 1000,
  thumbnailBytes: 100 * 1024,
  /** HTML の素材（中に入れた後。10 MB。第31.6.3節・Q-144）。 */
  htmlBytes: 10 * 1024 * 1024,
  /** 割り込みの文の長さ（整えた後。第31.7.1節）。 */
  textChars: 80,
  /** 割り込み表示時間の範囲。 */
  minInterruptSeconds: 5,
  maxInterruptSeconds: 60,
  /** 画面ごとの割り込みの待ちの上限（第31.7.2節）。 */
  queue: 20,
  /** 割り込みの素材の数（会社で）。 */
  interruptAssets: 50,
  /** 画面ごとの時間帯の流れの数（第31.6.6節）。 */
  bands: 3,
  /** 会社のジングルの音（5 秒・300 KB・10 個。第31.7.3節・Q-149）。 */
  soundBytes: 300 * 1024,
  soundMs: 5000,
  sounds: 10,
  /** 画面ごとの流れの行の数。 */
  entries: 100,
  /** 1 つのファイル（PDF・Google スライド）から入れるページの数。流れの行の数と同じにして、まとめて足せるようにする（第31.19.3節）。 */
  pages: 100,
  /** ページの画像の長い辺と大きさ（Google スライドは幅 2,000 画素の PNG で返る。第31.19.3節）。 */
  pageSide: 2000,
  pageBytes: 10 * 1024 * 1024,
  /** 画像表示時間の範囲。 */
  minSeconds: 3,
  maxSeconds: 120,
} as const;

/** 会社のサイネージの設定（第31.4節・第31.15.1節）。 */
export interface SignageSettings {
  /** 使うか（既定は切り）。 */
  enabled: boolean;
  /** 画像と HTML を出す秒数の既定（3〜120）。 */
  imageSeconds: number;
  /** 背景色（`#RRGGBB`）。`null` なら濃い青。 */
  color: string | null;
  /** 割り込み表示時間の既定（5〜60）。 */
  interruptSeconds: number;
  /** 割り込みでジングルを鳴らすか（既定は入り）。 */
  chime: boolean;
  /** 既定のジングル（M2Office の音の名前か、会社の音の ID）。 */
  jingle: string;
  /** 番号と場所を送る呼び出しの言い回し（`{番号}`・`{場所}` を差し込む）。 */
  callTemplate: string;
  /** 番号だけの呼び出しの言い回し。 */
  callTemplateNoPlace: string;
  /** 在庫の入荷と品切れの案内を流すか（第31.6.7節。既定は切り）。 */
  stockNotices: boolean;
}

/** サイネージの既定の設定。 */
export const DEFAULT_SIGNAGE_SETTINGS: SignageSettings = {
  enabled: false, imageSeconds: 10, color: null, interruptSeconds: 15, chime: true, jingle: 'pinpon',
  callTemplate: '{番号}番の方、{場所}へお越しください', callTemplateNoPlace: '{番号}番の方、お越しください', stockNotices: false,
};

/** M2Office が持つジングル（画面の側で合成する。第31.7.3節）。 */
export const SIGNAGE_JINGLES: { id: string; label: string }[] = [
  { id: 'pinpon', label: 'ピンポーン' },
  { id: 'pinponpanpon', label: 'ピンポンパンポーン' },
  { id: 'poron', label: 'ポロン' },
  { id: 'bell', label: 'ベル' },
];

/** 背景色が無いときの色（濃い青。第31.4節）。 */
export const SIGNAGE_DEFAULT_COLOR = '#1f3a5f';

/** 画面の向き。 */
export type SignageOrientation = 'landscape' | 'portrait';

/** 画面を回す角度。 */
export type SignageRotation = 0 | 90 | 180 | 270;

/** 画面の生きている知らせ（第31.5.1節）。割り込みの文を入れない。 */
export interface SignageReport {
  /** いま出している素材の ID（無ければ `null`）。 */
  current: string | null;
  flowVersion: number;
  /** 取り置けた素材の数。 */
  cached: number;
  /** 取り置けなかった素材の ID。 */
  uncached: string[];
  /** 流せなかった素材の ID。 */
  failed: string[];
  /** 同じ HTML で 3 回続けて止まったため、飛ばしている素材の ID（第31.6.3節）。古い再生のページは送らない。 */
  skipped?: string[];
  /** ページの版。 */
  pageVersion: string;
  /** 端末の画面の縦横（回す前）。 */
  viewport: { width: number; height: number };
  /** 取り置きの場所の空き（バイト。分からなければ `null`）。 */
  storageFree: number | null;
  /** 音を出せるか（段 2。分からなければ `null`）。 */
  audio?: boolean | null;
  /** 割り込みを出しているか（段 2。文は入れない）。 */
  interrupting?: boolean;
}

/** 画面（第31.15.1節）。鍵のハッシュは画面に出さない。 */
export interface SignageScreen {
  id: string;
  name: string;
  orientation: SignageOrientation;
  rotation: SignageRotation;
  /** 音の大きさ（0〜100）。 */
  volume: number;
  /** 素材と素材の切り替え方（第31.6.2節）。 */
  transition: SignageTransition;
  /** 静止画をゆっくり拡大して動きを出すか（第31.6.2節）。 */
  kenBurns: boolean;
  flowVersion: number;
  lastSeenAt: string | null;
  /** つながってからの時刻（接続中のときだけ。管理の画面の「接続中 3 時間 12 分」。第31.5.1節）。 */
  onlineSince: string | null;
  lastReport: SignageReport | null;
  /** 最後の知らせから 3 分以内か。 */
  online: boolean;
  registeredAt: string;
}

/** 画像の上に文をのせるときの、字を置く所（第31.19.2節）。 */
export type SignageTextPlace = 'top' | 'bottom' | 'left' | 'right' | 'center';

/** 字を置く所の呼び方。 */
export const SIGNAGE_TEXT_PLACES: Record<SignageTextPlace, string> = { top: '上', bottom: '下', left: '左', right: '右', center: '中央' };

/** 縦横から向きを決める（正方形は横とみなす）。 */
export const signageShape = (width: number, height: number): SignageOrientation => (width >= height ? 'landscape' : 'portrait');

/** その画像で選べる字の置き場所。縦の画像では、左と右は狭すぎるので選べない。 */
export function signageTextPlaces(width: number, height: number): SignageTextPlace[] {
  return signageShape(width, height) === 'landscape' ? ['top', 'bottom', 'left', 'right', 'center'] : ['top', 'bottom', 'center'];
}

/** 後ろで改行してよい助詞（第31.7.1節）。 */
const PARTICLES = new Set(['は', 'が', 'を', 'に', 'へ', 'で', 'と', 'の', 'も', 'や']);
const isMark = (s: string) => /^[、。，．,.!！?？）」』】・]+$/.test(s);

/**
 * 割り込みの文を、途中で改行しないまとまりに分ける（句読点・助詞・空白の後ろだけで切る。第31.7.1節）。純粋な関数。
 *
 * @returns つなげると元の文に戻るまとまり。単語の境目を調べられない環境では、文のまま 1 つ
 */
export function signagePhrases(text: string): string[] {
  if (typeof Intl === 'undefined' || !('Segmenter' in Intl)) return [text];
  const words = [...new Intl.Segmenter('ja', { granularity: 'word' }).segment(text)].map((x) => x.segment);
  const out: string[] = [];
  let cur = '';
  words.forEach((w, i) => {
    // 助詞だけのまとまり（番号を外した後の「の方」の「の」）では切らない
    const alone = cur === '';
    cur += w;
    const next = words[i + 1];
    if (next === undefined || isMark(next)) return;
    if (isMark(w) || /^\s+$/.test(w) || (PARTICLES.has(w) && !alone)) { out.push(cur); cur = ''; }
  });
  return cur ? [...out, cur] : out;
}

/** 画像の上の字の大きさが、画面の短い辺のこの割合を下回るなら、画像を使わずに全面で出す（読めることを先にする）。 */
export const SIGNAGE_MIN_TEXT = 0.05;

/**
 * 画像の上で、文を収める範囲（第31.19.2節）。純粋な関数。
 *
 * 画像と画面の向きが違うと、画像の外に広い余白ができる。そのときは置き場所の決まりによらず余白に出し、画像に重ねない。
 *
 * @param stage 画面の縦横（回した後）
 * @returns 左上からの位置と大きさ（`stage` と同じ単位）
 */
export function signageTextBox(place: SignageTextPlace | null, image: { width: number; height: number }, stage: { width: number; height: number }): { left: number; top: number; width: number; height: number; place: SignageTextPlace } {
  const { width: W, height: H } = stage;
  const wide = signageShape(W, H) === 'landscape';
  const same = signageShape(image.width, image.height) === signageShape(W, H);
  const p: SignageTextPlace = !same ? (wide ? 'right' : 'bottom') : signageTextPlaces(image.width, image.height).includes(place ?? 'bottom') ? place ?? 'bottom' : 'bottom';
  const scale = Math.min(W / Math.max(1, image.width), H / Math.max(1, image.height));
  // 余白の広さ（向きが違うときだけ使う。画像は中央に収まっている）
  const gapX = (W - image.width * scale) / 2;
  const gapY = (H - image.height * scale) / 2;
  const mx = W * 0.03;
  const my = H * 0.04;
  // 余白に出すときは、画像との間を 1% 空ける
  const sideW = same ? W * 0.45 : Math.max(W * 0.25, gapX - W * 0.01);
  const bandH = same ? H * (wide ? 0.38 : 0.3) : Math.max(H * 0.2, gapY - my - H * 0.01);
  if (p === 'left') return { left: mx, top: my, width: sideW - mx, height: H - my * 2, place: p };
  if (p === 'right') return { left: W - sideW, top: my, width: sideW - mx, height: H - my * 2, place: p };
  if (p === 'top') return { left: mx, top: my, width: W - mx * 2, height: bandH, place: p };
  if (p === 'center') return { left: W * 0.08, top: H * 0.25, width: W * 0.84, height: H * 0.5, place: p };
  return { left: mx, top: H - my - bandH, width: W - mx * 2, height: bandH, place: p };
}

/** 素材の種類。 */
export type SignageAssetKind = 'image' | 'video' | 'html';

/** 素材（第31.6.1節）。 */
export interface SignageAsset {
  id: string;
  kind: SignageAssetKind;
  name: string;
  mime: 'image/jpeg' | 'image/png' | 'video/mp4' | 'text/html';
  bytes: number;
  sha256: string;
  width: number;
  height: number;
  /** 動画の長さ（ミリ秒）。画像は `null`。 */
  durationMs: number | null;
  hasThumbnail: boolean;
  /** 割り込みの素材か（画像か HTML）。 */
  isInterrupt: boolean;
  /** 割り込みの素材にしたときの音（`null` なら会社の既定）。 */
  jingle: string | null;
  /** 文をのせるときの字の置き場所（画像だけ。決めていなければ `null` で、下に出す。第31.19.2節）。 */
  textPlace: SignageTextPlace | null;
  /** 呼び出しの背景に使う画像か（会社に、横と縦で 1 枚ずつ。第31.19.2節）。 */
  isCallBack: boolean;
  /**
   * 動画の下に重ねて出す字幕（コラムから作った動画の題名と一言。第32.18.6節）。無ければ `null`。
   *
   * @remarks 生成 AI に字を描かせないため、字は再生の画面が重ねる
   */
  caption: string | null;
  /** ナレーション付きの動画か（コラムのナレーション付きスライド。スケジュールに足すとはじめから音あり。第32.18.6節 段 3、Q-233）。 */
  narration: boolean;
  /** 生成 AI の絵を使ったものか（画像と動画の作成から送った素材。第64.11節）。 */
  aiMade: boolean;
  /** PDF か Google スライドのページなら、そのまとまりの ID と何ページ目か。ふつうの素材は `null`（第31.19.3節）。 */
  setId: string | null;
  page: number | null;
  createdAt: string;
}

/** 1 つのファイル（PDF・Google スライド）から入れた、ページの画像のまとまり（第31.19.3節）。 */
export interface SignageAssetSet {
  id: string;
  kind: 'pdf' | 'slides';
  name: string;
  /** ページの数。 */
  pages: number;
  /** 中身を入れたか差し替えた時刻。 */
  updatedAt: string;
}

/** PDF か Google スライドを入れた後に伝えること（動画のあるページ・スケジュールの上限で入らなかったページ。第31.19.3節）。無ければ空。 */
export function signageSetNotes(r: { videos?: number[]; left: number }): string[] {
  return [
    ...(r.videos?.length ? [`${r.videos.join('・')} ページ目の動画は、絵だけが流れます`] : []),
    ...(r.left ? [`スケジュールの上限（${SIGNAGE_LIMITS.entries} 行）のため、${r.left} ページが入りませんでした`] : []),
  ];
}

/** 流れの 1 行（第31.6.2節）。 */
export interface SignageEntry {
  assetId: string;
  /** 画像の秒数（`null` なら会社の既定。動画は `null`）。 */
  seconds: number | null;
  /** 止めている（流れに残したまま、画面には流さない。行のスライドスイッチで止める・再開する。第31.9.4節）。省けば流す。 */
  paused?: boolean;
  /** 動画の音を出す（動画の行だけ。省けば音なし。大きさは画面の音に合わせる。第31.9.1節）。 */
  sound?: boolean;
}

/**
 * 時間帯の流れの時間帯（第31.6.6節）。名前は持たず、時刻と曜日から呼び方を作る（{@link signageBandLabel}）。
 * 終わりが始めより前なら夜中をまたぐ。曜日は始めた日で見る。
 */
export interface SignageBand {
  id: string;
  /** 始め（`HH:MM`。日本時間） */
  start: string;
  /** 終わり（`HH:MM`。この時刻になったら外れる） */
  end: string;
  /** 曜日（7 ビット。月=1、火=2、水=4、木=8、金=16、土=32、日=64。毎日は 127） */
  days: number;
}

/** 曜日のビット（月〜日の順）。 */
export const SIGNAGE_WEEKDAYS: { bit: number; label: string }[] = [
  { bit: 1, label: '月' }, { bit: 2, label: '火' }, { bit: 4, label: '水' }, { bit: 8, label: '木' },
  { bit: 16, label: '金' }, { bit: 32, label: '土' }, { bit: 64, label: '日' },
];

/** `HH:MM` を 0 時からの分に（読めなければ `null`）。 */
export function signageMinutes(hhmm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h < 24 && min < 60 ? h * 60 + min : null;
}

/** 曜日の呼び方（毎日・平日・土日、ほかは「月・水・金」）。 */
export function signageDaysLabel(days: number): string {
  if (days === 127) return '毎日';
  if (days === 31) return '平日';
  if (days === 96) return '土日';
  return SIGNAGE_WEEKDAYS.filter((d) => days & d.bit).map((d) => d.label).join('・');
}

/** 時間帯の呼び方（「11:00〜14:00 平日」）。 */
export function signageBandLabel(b: Pick<SignageBand, 'start' | 'end' | 'days'>): string {
  return `${b.start}〜${b.end} ${signageDaysLabel(b.days)}`;
}

/** 曜日のビット（日本時間の日付から。月=1 … 日=64）。 */
const weekdayBit = (jstDay: number) => 1 << ((jstDay + 6) % 7);

/**
 * いま当たっている時間帯（無ければ `null`。いつもの流れ）。
 *
 * @param jst 日本時間に直した時刻（`getUTC*` で日本時間の値が読めるもの）
 */
export function activeSignageBand<B extends SignageBand>(bands: B[], jst: Date): B | null {
  const now = jst.getUTCHours() * 60 + jst.getUTCMinutes();
  const today = weekdayBit(jst.getUTCDay());
  const yesterday = weekdayBit((jst.getUTCDay() + 6) % 7);
  for (const b of bands) {
    const s = signageMinutes(b.start);
    const e = signageMinutes(b.end);
    if (s === null || e === null || s === e) continue;
    if (s < e) { if (now >= s && now < e && b.days & today) return b; continue; }
    // 夜中をまたぐ: 始めた日の夜と、次の日の朝
    if ((now >= s && b.days & today) || (now < e && b.days & yesterday)) return b;
  }
  return null;
}

/** 2 つの時間帯が、同じ曜日の同じ時刻で重なるか（重なりは断る。第31.6.6節）。 */
export function signageBandsOverlap(a: Pick<SignageBand, 'start' | 'end' | 'days'>, b: Pick<SignageBand, 'start' | 'end' | 'days'>): boolean {
  // 週の分（月曜 0 時から）の区間にして比べる
  const spans = (x: Pick<SignageBand, 'start' | 'end' | 'days'>): [number, number][] => {
    const s = signageMinutes(x.start) ?? 0;
    const e = signageMinutes(x.end) ?? 0;
    const len = e > s ? e - s : e + 1440 - s;
    return SIGNAGE_WEEKDAYS.flatMap((d, i) => (x.days & d.bit ? [[i * 1440 + s, i * 1440 + s + len] as [number, number]] : []))
      .flatMap(([from, to]) => (to > 7 * 1440 ? [[from, 7 * 1440], [0, to - 7 * 1440]] as [number, number][] : [[from, to]]));
  };
  return spans(a).some(([a1, a2]) => spans(b).some(([b1, b2]) => a1 < b2 && b1 < a2));
}

/** 割り込みの出どころ（第31.15.1節）。 */
export type SignageOrigin = 'staff' | 'secretary' | 'hook' | 'app';

/** 割り込みの画面ごとの状態（第31.7.2節）。 */
export type SignageTargetState = 'waiting' | 'showing' | 'done' | 'cleared' | 'expired';

/** 割り込みを出すときの値（スタッフのページ・秘書・受け口で同じ処理を通す。第31.12.1節）。 */
export interface SignageInterruptInput {
  /** 文（整えて 80 字まで）。 */
  text?: string;
  /** 番号（言い回しに差し込む）。 */
  number?: string;
  /** 場所（言い回しに差し込む）。 */
  place?: string;
  /** 割り込みの素材の ID。文か番号を一緒に送ると、その画像の上に文を出す（第31.19.2節）。 */
  assetId?: string;
  /** 出す先の画面の ID（無ければすべて）。 */
  screens?: string[];
  seconds?: number;
  chime?: boolean;
  jingle?: string;
}

/** 画面の側に渡す割り込み（第31.9.2節）。 */
export interface SignagePlayInterrupt {
  id: string;
  kind: 'text' | 'asset';
  text: string | null;
  /** 大きく出す番号（文の先頭）。 */
  number: string | null;
  /** 素材。`kind` が `text` なら、文をのせる画像（無ければ呼び出しの背景か、背景色）。 */
  assetId: string | null;
  seconds: number;
  /** 鳴らす音（鳴らさなければ `null`）。 */
  jingle: string | null;
  state: SignageTargetState;
  /** 作ってからの経過（ミリ秒。サーバーが数える）。 */
  ageMs: number;
}

/** 管理の画面・スタッフのページに出す割り込み。 */
export interface SignageInterruptView {
  id: string;
  kind: 'text' | 'asset';
  /** 文（出し終えて 24 時間で消える。消えたら `null`）。 */
  text: string | null;
  assetId: string | null;
  origin: SignageOrigin;
  /** 外部のアプリが出したとき、そのアプリの ID（名前は画面の道で添える。第13.4.3節）。 */
  appId?: string;
  /** 外部のアプリが出したとき、そのアプリの名前（画面の道で添える。アプリを削除していれば無い）。 */
  appName?: string;
  seconds: number;
  createdAt: string;
  targets: { screenId: string; state: SignageTargetState; startedAt: string | null; endedAt: string | null }[];
}

/** よく出す案内（第31.9.3節）。 */
export interface SignagePhrase {
  id: string;
  /** 番号を空けた形（`{番号}` を含むことがある）。 */
  template: string;
  hasNumber: boolean;
  count: number;
}

/** 会社のジングルの音（第31.7.3節）。 */
export interface SignageSound {
  id: string;
  name: string;
  mime: 'audio/mpeg' | 'audio/wav';
  bytes: number;
  durationMs: number;
  createdAt: string;
}
