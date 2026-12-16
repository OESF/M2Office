/**
 * @file クルーのアイコンに選べる名前（仕様書 第54.8.3節、ADR-0167）。
 *
 * 画面の線のアイコン（`packages/web/public/icons.svg` の symbol）のうち、クルーに向くもの。
 * ロール（`ROLE.md`）の `metadata.m2office-icon` に名前を書き、取り込みの確かめ・秘書がクルーを作るときの指示・画面で同じ一覧を使う。
 */

/** クルーに選べるアイコン（名前 → 何を表すか）。AI が中身に合うものを選ぶ手がかりにする。 */
export const CREW_ICONS = {
  mail: 'メール・問い合わせ',
  calendar: '予定・予約',
  tasks: 'やること',
  chat: '会話・連絡',
  phone: '電話・受付',
  drive: 'ファイル・保管',
  folder: 'フォルダ・書類の整理',
  doc: '文書・書類',
  sheet: '表・台帳',
  slides: 'スライド・発表',
  form: 'フォーム・申し込み',
  clipboard: 'チェックリスト・点検',
  check: '確認・完了',
  approvals: '承認・決裁',
  report: '報告・集計',
  dashboard: '数字・状況',
  research: '調べもの',
  knowledge: '知識・資料',
  book: '本・手順書・研修',
  learn: '学び・資格',
  meeting: '会議',
  user: '人・担当者',
  users: '人々・会員・チーム',
  company: '会社・取引先',
  cards: '名刺・連絡先',
  place: '場所・訪問先',
  car: '車・移動',
  box: '箱・備品・物品',
  inventory: '在庫',
  cart: '買い物・注文',
  tool: '工具・修理',
  key: '鍵・貸し出し',
  camera: '写真・撮影',
  video: '動画',
  signage: '掲示・画面',
  notifications: 'お知らせ',
  schedules: '定時・繰り返し',
  history: '記録・履歴',
  scale: '法務・契約',
  sample: '見本・試し',
} as const;

/** クルーに選べるアイコンの名前。 */
export type CrewIconName = keyof typeof CREW_ICONS;

/** クルーに選べるアイコンの名前か。 */
export function isCrewIcon(name: unknown): name is CrewIconName {
  return typeof name === 'string' && Object.hasOwn(CREW_ICONS, name);
}

/** 秘書がクルーを作るときの指示に添える一覧（`名前（何を表すか）` を「・」でつなぐ）。 */
export function crewIconChoices(): string {
  return Object.entries(CREW_ICONS).map(([k, v]) => `${k}（${v}）`).join('・');
}

/** 一覧の説明の言葉のほかに、名前と説明から選ぶときの手がかりの言葉（{@link guessCrewIcon}）。 */
const MORE_WORDS: Partial<Record<CrewIconName, string[]>> = {
  mail: ['メール', '窓口のアドレス'],
  calendar: ['予定', '予約', '日程', '期日', 'カレンダー'],
  tasks: ['ToDo', 'やること', 'タスク'],
  phone: ['電話', '来客', '受付'],
  form: ['フォーム', '申し込み', '申請', '資料請求'],
  clipboard: ['チェックリスト', '点検'],
  approvals: ['承認', '決裁', '稟議'],
  report: ['週報', '日報', '月報', '報告', '集計', 'レポート'],
  research: ['調べ', 'リサーチ', '調査'],
  learn: ['研修', '資格', '出欠', '生徒', '教室', '学校'],
  meeting: ['会議', '議事録', '打ち合わせ'],
  users: ['会員', 'チーム', '名簿'],
  company: ['取引先', '顧客'],
  place: ['訪問', '場所', '店舗'],
  car: ['車', '配送', '移動'],
  box: ['備品', '貸し出し', '機材'],
  inventory: ['在庫', '部品', '倉庫'],
  cart: ['注文', '受注', '買い物', 'ネットショップ'],
  tool: ['修理', '工具', '持ち込み', '制作'],
  scale: ['法律', '契約', '案件', '裁判'],
  schedules: ['毎朝', '毎週', '定時', '朝に'],
  notifications: ['お知らせ', '通知'],
};

/**
 * クルーの名前と説明から、決まりでアイコンを選ぶ（推論が使えない・答えないときの代わり。第54.8.3節）。
 *
 * @returns 合う言葉が最も多いアイコン（名前に出る言葉を重く見る）。合うものが無ければ `sample`
 * @remarks 頭の 1 文字のままのクルーを残さないために使う。推論が使えるときは、推論が選んだものを先に使う
 */
export function guessCrewIcon(name: string, description = ''): CrewIconName {
  let best: CrewIconName = 'sample';
  let top = 0;
  for (const [icon, label] of Object.entries(CREW_ICONS) as [CrewIconName, string][]) {
    if (icon === 'sample') continue;
    const words = [...label.split('・'), ...(MORE_WORDS[icon] ?? [])].filter((w) => w.length >= 2);
    const score = words.reduce((n, w) => n + (name.includes(w) ? 3 : 0) + (description.includes(w) ? 1 : 0), 0);
    if (score > top) { best = icon; top = score; }
  }
  return best;
}
