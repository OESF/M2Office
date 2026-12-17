/**
 * @file サイトの問い合わせの窓口（AI のチャット。仕様書 第51章、ADR-0156）の型と既定値。
 *
 * 会社のサイトに貼る 1 行で右下にポップアップを出し、会社が承認した情報（会社の案内・案内する URL・よくある QA・規約）だけで AI が答える。
 * 承認は情報の側で行い、1 回ずつの答えに人の承認を挟まない（第51.2節）。画面・API・コアが同じ形を使う。
 */

/** 1 回の質問の長さの上限（字。第51.9節）。 */
export const SITE_CHAT_QUESTION_MAX = 400;
/** 1 つの会話の往復の上限（第51.9節）。 */
export const SITE_CHAT_TURNS_MAX = 20;
/** 同じ人（発信元の印）から 1 時間に受ける質問の数（第51.9節）。 */
export const SITE_CHAT_PER_HOUR = 30;
/** 会社ごとに 1 日に受ける質問の数の既定（第51.9節）。 */
export const SITE_CHAT_DAILY_DEFAULT = 300;
/** 会社ごとに 1 日に受ける質問の数の上限（管理者が 0〜この数で変える）。 */
export const SITE_CHAT_DAILY_MAX = 3000;
/** よくある QA の組の上限（第51.3.3節）。 */
export const SITE_CHAT_QA_MAX = 500;
/** 置いてよいサイトのドメインの数の上限（第51.8節）。 */
export const SITE_CHAT_DOMAINS_MAX = 3;
/** 案内する URL の数の上限。 */
export const SITE_CHAT_LINKS_MAX = 20;
/** 会話の履歴と、前の版を残す日数（第51.7.1節・第51.4節）。 */
export const SITE_CHAT_KEEP_DAYS = 365;
/** 答えの長さの上限（字。短い文で答える。第51.5節）。 */
export const SITE_CHAT_ANSWER_MAX = 500;

/** 会社の基本の情報（第6.6.1節）のうち、チャットに使うものの選び方（第51.3.1節）。 */
export interface SiteChatCompanyFields {
  name: boolean;
  address: boolean;
  phone: boolean;
  website: boolean;
  /** 営業する曜日と祝日の扱い。 */
  businessDays: boolean;
}

/** 案内する URL 1 つ（第51.3.2節）。 */
export interface SiteChatLink {
  /** 会社の中で一意の短い ID（推論が選ぶときの名前）。 */
  id: string;
  /** ボタンに出す名前（例: ご予約）。 */
  label: string;
  /** `https://` の URL か、電話番号を表す `tel:` のリンク。 */
  url: string;
  /** どんな質問のときに出すか（ふだんの言葉）。 */
  when: string;
  /** 答えられないときの案内か（1 つ以上要る）。 */
  fallback: boolean;
}

/** チャットだけの見た目の上書き（第51.8.1節）。空なら会社の見た目（第46章）を使う。 */
export interface SiteChatLook {
  /** ボタン・帯・お客様の吹き出しの色（`#rrggbb`）。 */
  primary: string | null;
  /** 角の丸み（px。0〜24）。 */
  radius: number | null;
}

/** AI が書いて、人がまだ確かめていない文の欄（第51.3.4節）。確かめるまで使わない。 */
export type SiteChatAiField = 'guide' | 'title' | 'greeting';

/** チャットの設定（版を持つもの。第51.3.4節）。 */
export interface SiteChatConfig {
  company: SiteChatCompanyFields;
  /** 案内の文（第51.3.1節）。 */
  guide: string;
  /** チャットで答えない話題（第51.3.1節）。 */
  avoid: string;
  links: SiteChatLink[];
  /** 利用規約（見出し・段落・太字・箇条書き・リンクだけの Markdown。第51.4節）。 */
  terms: string;
  /** 規約の版（規約の文を変えたときだけ上がる。お客様の同意を取り直す）。 */
  termsVersion: number;
  /** ポップアップの名前（空なら会社の名前）。 */
  title: string;
  /** 最初のあいさつ（空なら決まった文）。 */
  greeting: string;
  /** ボタンの位置。 */
  position: 'right' | 'left';
  /**
   * ボタンのアイコン（第51.8.1節）。`logo` は会社のロゴ（PNG・JPEG。無ければ吹き出し）、`chat` は吹き出し。
   * 第 0.704.0 版より前に保存した設定には無い（無ければ `logo`。{@link siteChatIcon}）
   */
  icon?: 'logo' | 'chat';
  look: SiteChatLook;
  /** 置いてよいサイトのドメイン（例: `www.example.jp`）。 */
  domains: string[];
  /** 会社ごとの 1 日の上限。 */
  dailyLimit: number;
  /** AI が書いて、人がまだ確かめていない欄。 */
  unchecked: SiteChatAiField[];
}

/** チャットの状態。 */
export type SiteChatStatus = 'draft' | 'live' | 'stopped';

/** 会社のチャット（設定と状態）。 */
export interface SiteChatState {
  tenantId: string;
  /** 初めて動かす前（draft）・動いている（live）・止めている（stopped）。 */
  status: SiteChatStatus;
  /** 設定の版（保存のたびに上がる）。 */
  version: number;
  config: SiteChatConfig;
  /** 貼る 1 行に入る鍵（32 字）。初めて動かすときに作る。 */
  publicKey: string | null;
  /** 初めて動かした人と日時。 */
  startedBy: string | null;
  startedAt: string | null;
  updatedAt: string;
}

/** 設定の前の版（第51.3.4節）。 */
export interface SiteChatVersion {
  version: number;
  config: SiteChatConfig;
  savedBy: string;
  savedAt: string;
}

/** よくある QA 1 組（第51.3.3節）。 */
export interface SiteChatQa {
  id: string;
  question: string;
  answer: string;
  /** 人が書いた（登録が承認）か、AI が作った案か。 */
  origin: 'human' | 'ai';
  /** AI の案を人が確かめたか（人が書いたものは常に真）。確かめるまで答えに使わない。 */
  checked: boolean;
  /** 履歴から作った案なら、その話題が聞かれた数（プログラムが数えたもの。第51.13.1節）。ほかは null。 */
  asked?: number | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * 履歴から作った QA の案で、承認した情報に書いていなかったところに入れる言葉（第51.13.1節）。
 * これが残っている答えは、確かめられない（書き足してから確かめる）。
 */
export const SITE_CHAT_ANSWER_BLANK = '（答えを書いてください）';

/** 答えに、書き足すところ（{@link SITE_CHAT_ANSWER_BLANK}）が残っているか。 */
export function siteChatAnswerHasBlank(answer: string): boolean {
  return answer.includes(SITE_CHAT_ANSWER_BLANK);
}

/** 既定の規約（第51.4節の見本。業種を問わない形）。 */
export const SITE_CHAT_DEFAULT_TERMS = [
  '## AI チャットの利用規約',
  '',
  'この機能（以下「本サービス」）を使うときは、次の内容に同意したものとみなします。',
  '',
  '### 1. 個人情報を入力しないでください',
  '',
  'チャットには、**お名前・電話番号・メールアドレス・住所・病歴など、個人の情報を入力しないでください。**',
  '',
  '- 入力した内容は、AI が答えを作るためと、答えの質を良くするために使います。',
  '- 入力の履歴は、個人の情報を伏せた形で記録します。',
  '',
  '### 2. 答えについて',
  '',
  '本サービスの答えは AI が作るもので、誤りを含むことがあります。大切なことは、ご案内するページやお問い合わせでお確かめください。',
].join('\n');

/** 既定の設定（初めて開いたとき）。 */
export const DEFAULT_SITE_CHAT_CONFIG: SiteChatConfig = {
  company: { name: true, address: true, phone: false, website: true, businessDays: true },
  guide: '',
  avoid: '',
  links: [],
  terms: SITE_CHAT_DEFAULT_TERMS,
  termsVersion: 1,
  title: '',
  greeting: '',
  position: 'right',
  icon: 'logo',
  look: { primary: null, radius: null },
  domains: [],
  dailyLimit: SITE_CHAT_DAILY_DEFAULT,
  unchecked: [],
};

/** ボタンのアイコン（保存した設定に無ければ既定のロゴ。第51.8.1節）。 */
export function siteChatIcon(config: Pick<SiteChatConfig, 'icon'>): 'logo' | 'chat' {
  return config.icon === 'chat' ? 'chat' : 'logo';
}

/**
 * 答えられた割合と解決した割合（百分率の整数。第51.13.1節「週の数」）。
 *
 * @remarks 答えられた割合は「答えられた質問 ÷ 質問」。解決した割合は「解決した ÷（解決した ＋ 解決しない）」で、押されていない質問は数えない。
 * 割る数が 0 なら null（「0 %」と出さない）。管理の画面と秘書の道具で同じ数え方にするため、ここにまとめる
 */
export function siteChatRates(s: { questions: number; answered: number; resolved: number; unresolved: number }): { answeredRate: number | null; resolvedRate: number | null } {
  const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 100) : null);
  return { answeredRate: pct(s.answered, s.questions), resolvedRate: pct(s.resolved, s.resolved + s.unresolved) };
}
