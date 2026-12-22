/**
 * @file 会社の決まりづくりで聞くこと（仕様書 第63.6節）。決まりごとに 10 問まで。
 *
 * 聞く順・選べる答え・欄・聞く条件を決める。どの問いにも、画面が「まだ決めていない」「おまかせ」を添える。
 * 会社の設定や登録した決まりで分かることは聞かない（{@link RuleFacts}）。
 */

import type { CompanyRuleAnswer, CompanyRuleField, CompanyRuleKind, CompanyRuleQuestion } from '@m2office/shared';

/** 聞かなくても分かっていること。 */
export interface RuleFacts {
  /** 就業規則を登録しているか。登録していれば聞かない（登録が無くても、紙で持っていることがあるので聞く）。 */
  workRules: boolean;
}

/** 答えの一式（問いの ID ごと）。 */
export type RuleAnswers = Record<string, CompanyRuleAnswer>;

/** 問いの定義。`when` が偽なら聞かない。 */
interface QuestionDef {
  id: string;
  text: string;
  topic: string;
  multiple?: boolean;
  choices?: { id: string; label: string; fields?: string[] }[];
  /** いつも出す欄。 */
  fields?: string[];
  defs?: CompanyRuleField[];
  hint?: string;
  when?: (a: RuleAnswers, f: RuleFacts) => boolean;
}

/** 答えの中で、その選択肢を選んだか。 */
export const picked = (a: RuleAnswers, question: string, ...ids: string[]): boolean =>
  a[question]?.state === 'answered' && ids.some((id) => a[question]!.picks.includes(id));

const DEFS: Record<CompanyRuleKind, QuestionDef[]> = {
  harassment: [
    {
      id: 'contact', topic: '相談を受ける人', text: '困ったときの相談は、だれが受けますか。2 人いると、片方に話しにくいときも安心です。',
      fields: ['person1', 'person2'],
      defs: [
        { id: 'person1', label: '相談を受ける人', type: 'text', placeholder: '例: 社長' },
        { id: 'person2', label: 'もう 1 人（いれば）', type: 'text', placeholder: '例: 総務の担当者', optional: true },
      ],
    },
    {
      id: 'how', topic: '相談の受け方', text: '相談は、どうやって受けますか。', multiple: true,
      choices: [
        { id: 'direct', label: '直接話す' }, { id: 'phone', label: '電話', fields: ['phone'] }, { id: 'mail', label: 'メール', fields: ['mail'] },
      ],
      defs: [
        { id: 'phone', label: '電話番号', type: 'text', optional: true }, { id: 'mail', label: 'メールアドレス', type: 'text', optional: true },
      ],
    },
    {
      id: 'customers', topic: 'お客様とのやり取り', text: 'お客様や取引先と、どんなやり取りがありますか。', multiple: true,
      choices: [{ id: 'shop', label: '店や窓口' }, { id: 'phone', label: '電話やメール' }, { id: 'visit', label: '訪問' }, { id: 'few', label: 'ほとんど無い' }],
    },
    {
      id: 'relief', topic: 'お客様に困らされたときに代わる人', text: 'お客様に困らされたとき、だれが代わりますか。',
      fields: ['person'], defs: [{ id: 'person', label: '代わる人', type: 'text', placeholder: '例: 店長か社長' }],
    },
    {
      id: 'recruit', topic: '採用の面接や見学', text: '採用の面接や、職場の見学を受け入れますか。',
      choices: [{ id: 'yes', label: '受け入れる' }, { id: 'no', label: '今は受け入れない' }],
    },
    {
      id: 'workRules', topic: '就業規則', text: '就業規則はありますか。', when: (_a, f) => !f.workRules,
      choices: [{ id: 'yes', label: 'ある' }, { id: 'no', label: '無い' }],
    },
  ],
  expense: [
    {
      id: 'items', topic: '立て替えてよいもの', text: '従業員が、仕事のお金を立て替えることはありますか。あるものを選んでください。', multiple: true,
      choices: [
        { id: 'transport', label: '電車やバスなどの交通費' }, { id: 'lodging', label: '宿泊' }, { id: 'supplies', label: '備品や消耗品' },
        { id: 'entertain', label: 'お客様との食事や手みやげ' }, { id: 'few', label: 'ほとんど無い' },
      ],
    },
    {
      id: 'consult', topic: '買う前に相談してほしい額', text: 'いくらからは、買う前に相談してほしいですか。',
      fields: ['amount'], defs: [{ id: 'amount', label: 'この額から', type: 'yen' }],
    },
    {
      id: 'lodging', topic: '出張の宿泊', text: '泊まりの出張で、宿の代金はどうしますか。',
      choices: [
        { id: 'actual', label: 'かかった分を会社が出す' }, { id: 'limit', label: '1 泊の上限を決める', fields: ['limit'] }, { id: 'none', label: '泊まりの出張は無い' },
      ],
      defs: [{ id: 'limit', label: '1 泊の上限', type: 'yen' }],
      hint: '額の相場はお伝えできません。税金では、同じくらいの会社の額と、役員と従業員のつり合いが見られます。',
    },
    {
      id: 'allowance', topic: '出張の日当', text: '出張の日当を出していますか。', when: (a) => !picked(a, 'lodging', 'none') || picked(a, 'items', 'transport'),
      choices: [{ id: 'no', label: '出していない' }, { id: 'yes', label: '出している', fields: ['amount'] }],
      defs: [{ id: 'amount', label: '1 日の日当', type: 'yen' }],
      hint: '日当を決めると、会社が払う約束になります。額の相場はお伝えできません。税金では、同じくらいの会社の額と、役員と従業員のつり合いが見られます。',
    },
    {
      id: 'seat', topic: '新幹線や飛行機の席', text: '新幹線や飛行機の席に、決まりはありますか。',
      choices: [
        { id: 'free', label: '普通車の自由席と普通席' }, { id: 'reserved', label: '普通車の指定席と普通席' },
        { id: 'president', label: '社長だけ、上の席も使う' }, { id: 'none', label: '使うことは無い' },
      ],
    },
    {
      id: 'car', topic: '自分の車を仕事に使うこと', text: '自分の車を、仕事に使うことはありますか。',
      choices: [
        { id: 'no', label: '使わない' }, { id: 'perKm', label: '使う。走った距離で払う', fields: ['yenPerKm'] }, { id: 'actual', label: '使う。ガソリン代の実費を払う' },
      ],
      defs: [{ id: 'yenPerKm', label: '1 km あたり', type: 'yen' }],
      hint: '使うなら、仕事中の事故にも効く自動車保険に入っているかを、先に確かめてください。',
    },
    {
      id: 'deadline', topic: '出す期限と支払う日', text: '立て替えた経費は、いつまでに出してもらい、いつ払いますか。',
      choices: [
        { id: 'monthly', label: '月ごとにまとめる', fields: ['dueDay', 'payDay'] }, { id: 'withPay', label: '月ごとにまとめ、給与と一緒に払う', fields: ['dueDay'] },
        { id: 'soon', label: '出したら、そのつど払う' },
      ],
      defs: [
        { id: 'dueDay', label: '出す期限（翌月の何日まで。月末なら 31）', type: 'day' }, { id: 'payDay', label: '払う日（何日か。月末なら 31）', type: 'day' },
      ],
    },
    {
      id: 'lostReceipt', topic: '領収書を無くしたとき', text: '領収書を無くしたときは、どうしていますか。',
      choices: [{ id: 'note', label: 'いつ・どこで・何に使ったかを書いてもらい、払う' }, { id: 'ask', label: '社長に相談して決める' }, { id: 'no', label: '払わない' }],
    },
  ],
  approval: [
    {
      id: 'delegate', topic: '社長のほかに決めてよい人', text: '社長のほかに、買い物や契約を決めてよい人はいますか。',
      choices: [{ id: 'yes', label: 'いる', fields: ['person'] }, { id: 'no', label: 'いない。すべて社長が決める' }],
      defs: [{ id: 'person', label: '決めてよい人', type: 'text', placeholder: '例: 店長' }],
    },
    {
      id: 'limit', topic: '任せる額', text: 'その人は、1 回いくらまで、自分で決めてよいですか。', when: (a) => !picked(a, 'delegate', 'no'),
      fields: ['amount'], defs: [{ id: 'amount', label: 'この額まで（税込み）', type: 'yen' }],
    },
    {
      id: 'always', topic: '必ず社長が決めるもの', text: '額に関わらず、必ず社長が決めるものはどれですか。', multiple: true,
      choices: [
        { id: 'contract', label: '新しい契約と解約' }, { id: 'loan', label: '借入れと保証' }, { id: 'hire', label: '採用と、給与を決めること' },
        { id: 'discount', label: '決めた幅を超える値引き' }, { id: 'asset', label: '車や機械などの大きな買い物' },
      ],
    },
    {
      id: 'absence', topic: '社長が不在のときに決める人', text: '社長が不在で連絡もつかないとき、だれが決めますか。',
      choices: [{ id: 'person', label: '代わりの人がいる', fields: ['person'] }, { id: 'wait', label: '連絡がつくまで待つ' }],
      defs: [{ id: 'person', label: '代わりに決める人', type: 'text', placeholder: '例: 副社長' }],
    },
    {
      id: 'recurring', topic: '毎月決まって払うもの', text: '家賃や使用料のように毎月払うものは、始めるときにだけ決めればよいですか。',
      choices: [{ id: 'once', label: '始めるときだけ' }, { id: 'yearly', label: '始めるときと、年に 1 回見直す' }, { id: 'each', label: '毎月決める' }],
    },
  ],
};

/** 1 つの決まりで聞く数の上限（仕様書 第63.5節）。 */
export const RULE_QUESTION_MAX = 10;

function view(d: QuestionDef): CompanyRuleQuestion {
  const byId = (id: string) => d.defs!.find((x) => x.id === id)!;
  return {
    id: d.id, text: d.text, topic: d.topic, multiple: d.multiple ?? false,
    choices: (d.choices ?? []).map((c) => ({ ...c })), fields: (d.fields ?? []).map(byId), allFields: d.defs ?? [], hint: d.hint ?? '',
  };
}

/** その会社に聞くこと（条件に当たるものだけを、聞く順に）。 */
export function questionsFor(kind: CompanyRuleKind, answers: RuleAnswers, facts: RuleFacts): CompanyRuleQuestion[] {
  return DEFS[kind].filter((d) => d.when?.(answers, facts) ?? true).map(view);
}

/** 次に聞くこと。聞き終えたら `null`。 */
export function nextQuestion(kind: CompanyRuleKind, answers: RuleAnswers, facts: RuleFacts): CompanyRuleQuestion | null {
  return questionsFor(kind, answers, facts).find((q) => !answers[q.id]) ?? null;
}

const YEN_MAX = 100_000_000;
const TEXT_MAX = 60;

/**
 * 答えを確かめ、保存する形にそろえる。
 *
 * @returns そろえた答え。足りない・正しくないときは、直し方を書いた理由
 * @remarks 問いに無い選択肢と欄は捨てる。選んだ答えが求める欄が空なら断る（空欄のまま条文にしないため）
 */
export function cleanRuleAnswer(q: CompanyRuleQuestion, raw: unknown): { answer: CompanyRuleAnswer } | { error: string } {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (o['state'] === 'undecided' || o['state'] === 'omakase') return { answer: { state: o['state'], picks: [], texts: {}, numbers: {} } };
  const wanted = Array.isArray(o['picks']) ? o['picks'].map(String) : [];
  let picks = q.choices.filter((c) => wanted.includes(c.id)).map((c) => c.id);
  if (!q.multiple) picks = picks.slice(0, 1);
  if (q.choices.length > 0 && picks.length === 0) return { error: 'どれかを選んでください' };
  // 「ほとんど無い」は、ほかと一緒に選べない
  if (picks.includes('few') && picks.length > 1) picks = picks.filter((p) => p !== 'few');
  const shown = new Set([...q.fields.map((f) => f.id), ...q.choices.filter((c) => picks.includes(c.id)).flatMap((c) => c.fields ?? [])]);
  const texts: Record<string, string> = {};
  const numbers: Record<string, number> = {};
  const values = { ...(o['texts'] as object | undefined), ...(o['numbers'] as object | undefined) } as Record<string, unknown>;
  for (const f of q.allFields.filter((x) => shown.has(x.id))) {
    const v = values[f.id];
    if (f.type === 'text') {
      const t = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
      if (t.length > TEXT_MAX) return { error: `${f.label}は ${TEXT_MAX} 字までにしてください` };
      if (t) texts[f.id] = t;
      else if (!f.optional) return { error: `${f.label}を入れてください` };
      continue;
    }
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v.normalize('NFKC').replace(/[,円\s]/g, '')) : NaN;
    const max = f.type === 'day' ? 31 : YEN_MAX;
    if (!Number.isInteger(n) || n < 1 || n > max) return { error: `${f.label}を${f.type === 'day' ? ' 1〜31 の数で' : '数字で'}入れてください` };
    numbers[f.id] = n;
  }
  return { answer: { state: 'answered', picks, texts, numbers } };
}

/** 円の書き方。 */
export const yen = (n: number): string => `${n.toLocaleString('ja-JP')} 円`;

/** 日の書き方（31 は末日）。 */
export const dayText = (n: number): string => (n >= 31 ? '末日' : `${n} 日`);

/** 答えを 1 行で書く（答えの一覧に出す）。 */
export function answerText(q: CompanyRuleQuestion, a: CompanyRuleAnswer): string {
  if (a.state === 'undecided') return 'まだ決めていない';
  if (a.state === 'omakase') return 'おまかせ';
  const field = (id: string) => {
    const f = q.allFields.find((x) => x.id === id);
    if (!f) return '';
    if (f.type === 'text') return a.texts[id] ?? '';
    const n = a.numbers[id];
    return n === undefined ? '' : f.type === 'yen' ? yen(n) : dayText(n);
  };
  const parts = q.choices.filter((c) => a.picks.includes(c.id)).map((c) => {
    const inside = (c.fields ?? []).map(field).filter(Boolean).join('・');
    return inside ? `${c.label}（${inside}）` : c.label;
  });
  return [...parts, ...q.fields.map((f) => field(f.id)).filter(Boolean)].join('・');
}
