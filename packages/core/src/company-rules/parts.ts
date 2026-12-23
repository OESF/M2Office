/**
 * @file 会社の決まりの条文の部品（仕様書 第63.7節）。文はすべて運営が書いたもので、国の見本や民間のひな形の文を写していない。
 *
 * 部品 1 つは、入れる条件・文・元の資料・関わる法律の条・お金や義務が生まれるかの印・「約束になること」の文を持つ。
 * 文を直したら `version` を上げ、変わったわけを `changes` に書き（changes.ts）、`npm run docs:rule-parts` で部品の台帳（docs/company-rules-parts.md）を作り直す。
 * AI はこの文を書き換えない。会社の答えの数と名前を埋めるのも、このファイルのプログラムである。
 */

import { isBuiltinRuleKind, type AnyCompanyRuleKind, type CompanyRuleDocKind, type CompanyRuleKind } from '@m2office/shared';
import { dayText, isSettled, picked, yen, type RuleAnswers, type RuleFacts } from './answers.js';
import { INFORMATION_PARTS } from './information/parts.js';
import { CHILDCARE_PARTS } from './work-rules/childcare.js';
import type { Article89 } from './work-rules/legal.js';
import { WORK_RULES_PARTS } from './work-rules/parts.js';

/** 部品の元の資料。 */
export interface RuleSource {
  id: string;
  title: string;
  url: string;
  /** どう使ったか。 */
  use: string;
}

/** 元の資料の一覧。 */
export const RULE_SOURCES: Record<string, RuleSource> = {
  power: { id: 'power', title: '事業主が職場における優越的な関係を背景とした言動に起因する問題に関して雇用管理上講ずべき措置等についての指針（令和 2 年厚生労働省告示第 5 号）', url: 'https://www.mhlw.go.jp/stf/seisakunitsuite/bunya/koyou_roudou/koyoukintou/seisaku06/index.html', use: '求められる措置を項目にし、文は運営が書いた' },
  sexual: { id: 'sexual', title: '事業主が職場における性的な言動に起因する問題に関して雇用管理上講ずべき措置等についての指針（平成 18 年厚生労働省告示第 615 号）', url: 'https://www.mhlw.go.jp/stf/seisakunitsuite/bunya/koyou_roudou/koyoukintou/seisaku06/index.html', use: '求められる措置を項目にし、文は運営が書いた' },
  maternity: { id: 'maternity', title: '事業主が職場における妊娠、出産等に関する言動に起因する問題に関して雇用管理上講ずべき措置等についての指針（平成 28 年厚生労働省告示第 312 号）', url: 'https://www.mhlw.go.jp/stf/seisakunitsuite/bunya/koyou_roudou/koyoukintou/seisaku06/index.html', use: '求められる措置を項目にし、文は運営が書いた' },
  care: { id: 'care', title: '子の養育又は家族の介護を行い、又は行うこととなる労働者の職業生活と家庭生活との両立が図られるようにするために事業主が講ずべき措置等に関する指針（平成 21 年厚生労働省告示第 509 号）', url: 'https://www.mhlw.go.jp/stf/seisakunitsuite/bunya/koyou_roudou/koyoukintou/seisaku06/index.html', use: '求められる措置を項目にし、文は運営が書いた' },
  customer: { id: 'customer', title: '事業主が職場における顧客等の言動に起因する問題に関して雇用管理上講ずべき措置等についての指針（令和 8 年厚生労働省告示第 51 号）', url: 'https://www.mhlw.go.jp/content/11900000/001662584.pdf', use: '求められる措置を項目にし、文は運営が書いた' },
  recruit: { id: 'recruit', title: '事業主が求職活動等における性的な言動に起因する問題に関して雇用管理上講ずべき措置等についての指針（令和 8 年厚生労働省告示第 52 号）', url: 'https://www.mhlw.go.jp/content/11900000/001662589.pdf', use: '求められる措置を項目にし、文は運営が書いた' },
  labourBureau: { id: 'labourBureau', title: '総合労働相談コーナーのご案内（厚生労働省）', url: 'https://www.mhlw.go.jp/general/seido/chihou/kaiketu/soudan.html', use: '公的な相談先の名前' },
  travelTax: { id: 'travelTax', title: '所得税基本通達 9-3（国税庁）', url: 'https://www.nta.go.jp/law/tsutatsu/kihon/shotoku/02/02.htm', use: '考え方だけ。文は運営が書いた' },
  labour: { id: 'labour', title: '労働基準法（e-Gov 法令検索）', url: 'https://laws.e-gov.go.jp/law/322AC0000000049', use: '条文が求めることを平易な言葉に直し、文は運営が書いた' },
  labourOrder: { id: 'labourOrder', title: '労働基準法施行規則（e-Gov 法令検索）', url: 'https://laws.e-gov.go.jp/law/322M40000100023', use: '条文が求めることを平易な言葉に直し、文は運営が書いた' },
  contract: { id: 'contract', title: '労働契約法（e-Gov 法令検索）', url: 'https://laws.e-gov.go.jp/law/419AC0000000128', use: '条文が求めることを平易な言葉に直し、文は運営が書いた' },
  aged: { id: 'aged', title: '高年齢者等の雇用の安定等に関する法律（e-Gov 法令検索）', url: 'https://laws.e-gov.go.jp/law/346AC0000000068', use: '条文が求めることを平易な言葉に直し、文は運営が書いた' },
  equal: { id: 'equal', title: '雇用の分野における男女の均等な機会及び待遇の確保等に関する法律（e-Gov 法令検索）', url: 'https://laws.e-gov.go.jp/law/347AC0000000113', use: '条文が求めることを平易な言葉に直し、文は運営が書いた' },
  safety: { id: 'safety', title: '労働安全衛生法（e-Gov 法令検索）', url: 'https://laws.e-gov.go.jp/law/347AC0000000057', use: '条文が求めることを平易な言葉に直し、文は運営が書いた' },
  childcare: { id: 'childcare', title: '育児休業、介護休業等育児又は家族介護を行う労働者の福祉に関する法律（e-Gov 法令検索）', url: 'https://laws.e-gov.go.jp/law/403AC0000000076', use: '条文が求めることを平易な言葉に直し、文は運営が書いた' },
  childcareOrder: { id: 'childcareOrder', title: '育児休業、介護休業等育児又は家族介護を行う労働者の福祉に関する法律施行規則（e-Gov 法令検索）', url: 'https://laws.e-gov.go.jp/law/403M50002000025', use: '条文が求めることを平易な言葉に直し、文は運営が書いた' },
  appi: { id: 'appi', title: '個人情報の保護に関する法律（e-Gov 法令検索）', url: 'https://laws.e-gov.go.jp/law/415AC0000000057', use: '条文が求めることを平易な言葉に直し、文は運営が書いた' },
  appiRule: { id: 'appiRule', title: '個人情報の保護に関する法律施行規則（e-Gov 法令検索）', url: 'https://laws.e-gov.go.jp/law/428M60020000003', use: '条文が求めることを平易な言葉に直し、文は運営が書いた' },
  appiGuide: { id: 'appiGuide', title: '個人情報の保護に関する法律についてのガイドライン（通則編）（個人情報保護委員会）', url: 'https://www.ppc.go.jp/personalinfo/legal/guidelines_tsusoku/', use: '求められる措置と、小さな会社の例を項目にし、文は運営が書いた' },
  ppcAi: { id: 'ppcAi', title: '生成 AI サービスの利用に関する注意喚起等（個人情報保護委員会、令和 5 年 6 月 2 日）', url: 'https://www.ppc.go.jp/news/careful_information/230602_AI_utilize_alert/', use: '確かめることを項目にし、文は運営が書いた' },
  aiGuide: { id: 'aiGuide', title: 'AI 事業者ガイドライン（第 1.2 版。総務省・経済産業省）', url: 'https://www.meti.go.jp/shingikai/mono_info_service/ai_shakai_jisso/index.html', use: '抜けが無いかの見比べだけに使い、文は写していない' },
  own: { id: 'own', title: '運営が書いたもの（元の資料なし）', url: '', use: '運営が書いた' },
};

/** 部品に渡すもの。 */
export interface PartContext {
  a: RuleAnswers;
  facts: RuleFacts;
  /** 会社の名前（空なら「当社」）。 */
  company: string;
}

/** 条文の部品 1 つ。 */
export interface RulePart {
  id: string;
  version: number;
  doc: CompanyRuleDocKind;
  /** 条の見出し（貼り出す知らせと手順では、段落の見出し）。 */
  heading: string;
  /** どの問いの答えで入るか（決まりの台帳に書く）。いつも入るものは空。 */
  question: string;
  when?: (c: PartContext) => boolean;
  /** 本文（段落ごと）。 */
  text: (c: PartContext) => string[];
  /** お金・休み・罰・会社の義務が生まれるか。真なら `promise` が要る（組み立てのときに確かめる）。 */
  obligation: boolean;
  /** 「あなたの会社の約束になること」に並べる文。 */
  promise?: (c: PartContext) => string[];
  /** 法律で決まっていて、どの会社も同じ約束（画面ではたたむ。第63.18.8節）。 */
  lawPromise?: (c: PartContext) => string[];
  /** 約束を並べるまとまり（お金・休み・時間・辞めるとき・処分の順）。 */
  group?: 'money' | 'leave' | 'time' | 'leaving' | 'discipline';
  /** 満たしている、法律で必ず書くこと（労働基準法 第89条第1号〜第3号）。 */
  covers?: Article89[];
  sources: string[];
  /** 関わる法律の条。無ければ空。 */
  law: string;
  /** 版を上げたわけ（第63.19.1節）。`change` は {@link RULE_CHANGES} の ID。版 1 の記録は、後から足した部品に付ける。 */
  changes?: { version: number; change: string }[];
}

const t = (c: PartContext, q: string, f: string) => c.a[q]?.texts[f] ?? '';
const n = (c: PartContext, q: string, f: string) => c.a[q]?.numbers[f];
const state = (c: PartContext, q: string) => c.a[q]?.state;
const settled = (c: PartContext, q: string) => isSettled(c.a, q);
const pick = (c: PartContext, q: string, ...ids: string[]) => picked(c.a, q, ...ids);

// 条の番号は、2026-10-01 に施行された改正の後のもの（2026-12-22 に e-Gov の条文で確かめた。パワーハラスメントは第30条の2 から第31条に移った）
const LAW_POWER = '労働施策総合推進法 第31条';
const LAW_CUSTOMER = '労働施策総合推進法 第33条・第34条';
const LAW_SEXUAL = '男女雇用機会均等法 第11条';
const LAW_CARE = '男女雇用機会均等法 第15条、育児・介護休業法 第25条';
const LAW_RECRUIT = '男女雇用機会均等法 第13条・第14条';
const BUREAU = '都道府県労働局や労働基準監督署にある「総合労働相談コーナー」（無料）';

/** 相談を受ける人（おまかせなら社長）。 */
const contacts = (c: PartContext) => (state(c, 'contact') === 'omakase' ? ['社長'] : [t(c, 'contact', 'person1'), t(c, 'contact', 'person2')].filter(Boolean));
/** 相談の受け方。 */
const ways = (c: PartContext) => {
  const out: string[] = [];
  if (state(c, 'how') !== 'answered' || pick(c, 'how', 'direct')) out.push('直接');
  if (pick(c, 'how', 'phone')) out.push(t(c, 'how', 'phone') ? `電話（${t(c, 'how', 'phone')}）` : '電話');
  if (pick(c, 'how', 'mail')) out.push(t(c, 'how', 'mail') ? `メール（${t(c, 'how', 'mail')}）` : 'メール');
  return out.join('・');
};
const reliefBy = (c: PartContext) => (state(c, 'relief') === 'answered' ? t(c, 'relief', 'person') : '社長か、その場の責任者');
const hasContact = (c: PartContext) => settled(c, 'contact') && contacts(c).length > 0;
const meetsCustomers = (c: PartContext) => !pick(c, 'customers', 'few');

/** 就業規則の処分とつなげるか。M2Office で作った就業規則に、処分を書いていなければつながない（根拠の無い処分を書かないため）。 */
const ruled = (c: PartContext) => (c.facts.workRules && c.facts.discipline !== false) || pick(c, 'workRules', 'yes');

const HARASSMENT: RulePart[] = [
  {
    id: 'har-purpose', version: 1, doc: 'main', heading: '目的', question: '', obligation: false, sources: ['power', 'sexual', 'maternity', 'care', 'customer', 'recruit'], law: LAW_POWER,
    text: (c) => [`この方針は、${c.company || '会社'}で働くすべての人が、ハラスメントを受けず、安心して働けるようにするために定める。`, '会社は、ハラスメントを許さない。見て見ぬふりもしない。'],
  },
  {
    id: 'har-scope', version: 1, doc: 'main', heading: '対象の人と場所', question: '', obligation: false, sources: ['power', 'sexual'], law: LAW_POWER,
    text: () => ['この方針は、役員、正社員、パート、アルバイト、派遣で来ている人のすべてに当てはまる。', '会社の中だけでなく、出張先、お客様のところ、移動の途中、仕事の延長の食事の席、電話やメール、SNS でのやり取りも含む。'],
  },
  {
    id: 'har-forbidden', version: 1, doc: 'main', heading: 'してはいけないこと', question: '', obligation: true, sources: ['power', 'sexual', 'maternity', 'care'], law: `${LAW_POWER}、${LAW_SEXUAL}、${LAW_CARE}`,
    text: () => [
      '次のことを、してはいけない。',
      '（1）立場の強さを使い、仕事に要る範囲を超えて、相手を苦しめること。たたく、物を投げる、人前で強く責め続ける、のけ者にする、できない量の仕事を押しつける、仕事を与えない、私生活に立ち入る、など。仕事に要る範囲の、ふさわしい注意や指導は、これに当たらない',
      '（2）相手が望まない性的な言葉や行い。体に触る、性的な冗談を言う、しつこく誘う、性的なうわさを流す、など。相手の性別や、性的指向、性自認に関わらない',
      '（3）妊娠、出産、育児や介護の休みを理由にした、嫌がらせや、休みを取りにくくする言葉',
      '（4）お客様、取引先の人、仕事を探している人に、（1）から（3）のようなことをすること',
      '「男だから」「女だから」といった決めつけは、ハラスメントのもとになる。ふだんの言葉に気をつける。',
    ],
    promise: () => ['ハラスメントを禁じます。役員と社長にも当てはまります'],
  },
  {
    id: 'har-customer', version: 1, doc: 'main', heading: 'お客様などからの迷惑な行い', question: 'customers', obligation: true, sources: ['customer'], law: LAW_CUSTOMER,
    text: (c) => {
      const extra = [
        ...(pick(c, 'customers', 'shop') ? ['店や窓口に居座り、帰らない'] : []),
        ...(pick(c, 'customers', 'phone') ? ['電話やメールで、同じことを何度も言い続ける'] : []),
        ...(pick(c, 'customers', 'visit') ? ['訪問先で帰らせない、体に触る'] : []),
      ];
      return [
        '会社は、お客様や取引先などからの度を越えた言葉や行いに、毅然とした態度で対応し、働く人を守る。',
        `度を越えた言葉や行いとは、暴力、脅し、ひどい悪口、土下座を求めること、性的な言葉や行い、理由のない要求、法外な支払いや値引きの要求${extra.length ? `、${extra.join('、')}こと` : ''}などをいう。`,
        '商品やサービスへのもっともな苦情や、障害のある人からの手助けの求めは、これに当たらない。ていねいに聞く。',
      ];
    },
    promise: () => ['お客様からの度を越えた言葉や行いから、会社が働く人を守ります'],
  },
  {
    id: 'har-relief', version: 1, doc: 'main', heading: 'お客様に困らされたときの動き方', question: 'relief', obligation: true, sources: ['customer'], law: LAW_CUSTOMER,
    when: (c) => settled(c, 'relief'),
    text: (c) => [
      `（1）1 人で対応しない。すぐに${reliefBy(c)}に知らせ、代わってもらう`,
      '（2）その場で約束をしない。「確かめて、お返事します」と伝える',
      '（3）いつ、だれに、何を言われたか、何をされたかを書いて残す',
      '（4）危ないと感じたら、その場を離れ、110 番に電話する。先に許しを得なくてよい',
    ],
    promise: (c) => [`お客様に困らされたときは、${reliefBy(c)}が代わり、1 人で対応させません`],
  },
  {
    id: 'har-severe', version: 1, doc: 'main', heading: '特に悪質なとき', question: '', obligation: true, sources: ['customer'], law: LAW_CUSTOMER,
    text: () => ['暴力や脅しがあったとき、やめるよう伝えても度を越えた要求を繰り返すときは、会社は、警察への通報、書面での警告、法律の許す範囲で取引や立ち入りを断ることなどを行う。', 'どうするかは社長が決める。'],
    promise: () => ['特に悪質なお客様には、会社が、警察への通報や、法律の許す範囲で取引を断ることなどを行います'],
  },
  {
    id: 'har-recruit', version: 1, doc: 'main', heading: '採用の面接や見学のとき', question: 'recruit', obligation: false, sources: ['recruit'], law: LAW_RECRUIT,
    when: (c) => !pick(c, 'recruit', 'no'),
    text: () => [
      '仕事を探している人に、性的なことを聞いたり、言ったりしない。交際や結婚、出産の予定も聞かない。',
      '面接と見学は、仕事をする時間に、会社かその近くの人目のある場所か、会社が使うオンラインの会議で行う。食事や酒の席には誘わない。',
      '連絡には、会社の電話とメールを使う。個人の SNS では連絡しない。',
      '仕事を探している人からの相談も、この方針の相談の窓口で受ける。面接や見学の案内のときに、窓口を知らせる。',
    ],
  },
  {
    id: 'har-contact', version: 1, doc: 'main', heading: '相談の窓口', question: 'contact', obligation: true, sources: ['power', 'sexual', 'customer', 'recruit', 'labourBureau'], law: LAW_POWER,
    when: hasContact,
    text: (c) => [
      `相談は、${contacts(c).join('か')}が受ける。${ways(c)}で相談できる。`,
      '自分のことだけでなく、見たり聞いたりしたことも相談できる。ハラスメントに当たるか分からないときや、起きそうなときも相談してよい。',
      ...(contacts(c).length < 2 ? [`${contacts(c)[0]}に話しにくいときは、${BUREAU}にも相談できる。`] : [`会社に話しにくいときは、${BUREAU}にも相談できる。`]),
    ],
    promise: (c) => [`相談は、${contacts(c).join('と')}が受けます`],
  },
  {
    id: 'har-after', version: 1, doc: 'main', heading: '相談を受けた後', question: '', obligation: true, sources: ['power', 'sexual', 'customer', 'recruit'], law: LAW_POWER,
    text: () => [
      '会社は、相談を受けたら、すぐに、相談した人と、行ったとされる人の両方から話を聞き、事実を確かめる。',
      '事実が確かめられたら、受けた人を守るために要ること（引き離す、担当を替える、心と体の相談先につなぐ、など）を行う。',
      '事実が確かめられても、確かめられなくても、同じことが起きないように、この方針をもう一度みんなに知らせる。',
    ],
    promise: () => ['相談を受けたら、すぐに事実を確かめ、受けた人を守るために動きます'],
  },
  {
    id: 'har-discipline-rules', version: 1, doc: 'main', heading: '行った人への対処', question: 'workRules', obligation: true, sources: ['power', 'sexual'], law: '労働基準法 第89条、労働契約法 第15条',
    when: ruled,
    text: () => ['ハラスメントを行った人には、会社は厳しく対処する。就業規則に定めた懲戒の対象になることがある。'],
    promise: () => ['ハラスメントを行った人には、就業規則の懲戒も含めて、厳しく対処します'],
  },
  {
    id: 'har-discipline', version: 1, doc: 'main', heading: '行った人への対処', question: 'workRules', obligation: true, sources: ['power', 'sexual'], law: '労働契約法 第15条',
    when: (c) => !ruled(c),
    text: () => ['ハラスメントを行った人には、会社は厳しく対処する。'],
    promise: () => ['ハラスメントを行った人には、厳しく対処します'],
  },
  {
    id: 'har-privacy', version: 1, doc: 'main', heading: '秘密を守る', question: '', obligation: true, sources: ['power', 'sexual', 'customer', 'recruit'], law: LAW_POWER,
    text: () => ['相談した人、行ったとされる人、話を聞かれた人の秘密を守る。性的指向や性自認、病気のことも同じに扱う。', '相談の内容を、対応に要る人のほかには話さない。'],
    promise: () => ['相談した人と、関わった人の秘密を守ります'],
  },
  {
    id: 'har-no-retaliation', version: 1, doc: 'main', heading: '不利な扱いをしない', question: '', obligation: true, sources: ['power', 'sexual', 'maternity', 'care', 'customer', 'recruit'], law: `${LAW_POWER} 第2項、${LAW_CUSTOMER}、${LAW_SEXUAL}、${LAW_CARE}、${LAW_RECRUIT}`,
    text: () => ['会社は、相談したこと、事実の確認に協力したこと、労働局に相談したり助けや調停を求めたりしたことを理由に、解雇やそのほかの不利な扱いをしない。'],
    promise: () => ['相談したことや、確認に協力したことを理由に、不利な扱いをしません'],
  },
  {
    id: 'har-notice', version: 1, doc: 'main', heading: '知らせること', question: '', obligation: false, sources: ['power', 'sexual', 'customer'], law: LAW_POWER,
    text: () => ['会社は、この方針を、働くすべての人に知らせる。新しく入った人にも、入ったときに知らせる。'],
  },
  // ── 貼り出す知らせ ──
  {
    id: 'har-poster', version: 1, doc: 'poster', heading: '', question: '', obligation: false, sources: ['power', 'sexual', 'customer', 'recruit'], law: '',
    text: (c) => [
      `${c.company || '会社'}は、ハラスメントを許しません。`,
      '・相手を苦しめる言葉や行い、性的な言葉や行い、妊娠・育児・介護を理由にした嫌がらせをしない',
      '・お客様や、仕事を探している人にも、しない',
      ...(meetsCustomers(c) && settled(c, 'relief') ? [`・お客様に困らされたら、1 人で対応しない。すぐ${reliefBy(c)}に代わる`] : ['・お客様などに困らされたら、1 人で抱えない。会社が守ります']),
      '・危ないと感じたら、離れて 110 番',
    ],
  },
  {
    id: 'har-poster-contact', version: 1, doc: 'poster', heading: '相談の窓口', question: 'contact', obligation: false, sources: ['power', 'labourBureau'], law: '',
    when: hasContact,
    text: (c) => [`${contacts(c).join('・')}（${ways(c)}）`, `会社の外では: ${BUREAU}`, '相談した人の秘密を守り、不利な扱いをしません。迷うときも、相談してください。'],
  },
  // ── 相談を受けた人の手順 ──
  {
    id: 'har-guide-listen', version: 1, doc: 'guide', heading: '話を聞く', question: '', obligation: false, sources: ['power', 'sexual', 'customer'], law: LAW_POWER,
    text: () => [
      '（1）ほかの人に聞こえない場所で、最後まで聞く。30 分から 1 時間を取る',
      '（2）「あなたにも悪いところがある」「それくらい普通だ」「気にしすぎだ」と言わない',
      '（3）いつ、どこで、だれが、何をしたか、見ていた人はいるか、これまでにもあったかを聞く',
      '（4）どうしてほしいかを聞く。すぐ離れたいか、相手に話してよいかを、必ず確かめる',
      '（5）体や命に危険があるときは、手順を待たずに、離して守る',
    ],
  },
  {
    id: 'har-guide-check', version: 1, doc: 'guide', heading: '確かめて、守る', question: '', obligation: false, sources: ['power', 'sexual', 'customer'], law: LAW_POWER,
    text: () => [
      '（1）相談した人の了解を得てから、行ったとされる人に話を聞く。はじめから決めつけない',
      '（2）話が食い違うときは、見ていた人にも聞く。聞いた人にも、秘密を守るよう頼む',
      '（3）確かめている間も、2 人が顔を合わせないようにする',
      '（4）どうするかは社長が決める。行ったとされる人が社長のときや、会社で決められないときは、総合労働相談コーナーに相談する',
      '（5）相談した人に、会社がしたことを伝える。1 か月ほど後に、もう一度様子を聞く',
    ],
  },
  {
    id: 'har-guide-record', version: 1, doc: 'guide', heading: '記録と秘密', question: '', obligation: false, sources: ['power', 'sexual', 'customer'], law: LAW_POWER,
    text: () => [
      '（1）聞いたことは紙などに書き、鍵のかかる所に置く。メールやチャット、M2Office には書かない',
      '（2）対応に要る人のほかには話さない',
      '（3）解雇や配置の変更など、大きなことを決める前に、総合労働相談コーナーか法テラスに相談する',
    ],
  },
];

const seatText: Record<string, string> = {
  free: '新幹線や特急は普通車の自由席、飛行機は普通席を使う。',
  reserved: '新幹線や特急は普通車の指定席、飛行機は普通席を使う。',
  president: '新幹線や特急は普通車、飛行機は普通席を使う。社長は、仕事に要るときに、その上の席を使える。',
};

const EXPENSE: RulePart[] = [
  {
    id: 'exp-purpose', version: 1, doc: 'main', heading: '目的', question: '', obligation: false, sources: ['own'], law: '',
    text: () => ['この規程は、仕事のために立て替えたお金と、出張のお金を、会社がどう払うかを定める。'],
  },
  {
    id: 'exp-scope', version: 1, doc: 'main', heading: '対象の人', question: '', obligation: false, sources: ['own'], law: '',
    text: () => ['この規程は、役員と、正社員、パート、アルバイトのすべてに当てはまる。'],
  },
  {
    id: 'exp-basic', version: 1, doc: 'main', heading: '会社が払うもの', question: 'items', obligation: true, sources: ['own'], law: '',
    when: (c) => settled(c, 'items'),
    text: (c) => {
      const list = [
        ...(pick(c, 'items', 'transport') ? ['電車、バスなどの交通費'] : []), ...(pick(c, 'items', 'lodging') ? ['出張の宿泊費'] : []),
        ...(pick(c, 'items', 'supplies') ? ['仕事で使う備品や消耗品'] : []), ...(pick(c, 'items', 'entertain') ? ['お客様との食事や手みやげ'] : []),
      ];
      return [
        list.length ? `会社は、仕事のために要るもので、従業員が立て替えた次のものを、かかった分だけ払う。${list.join('、')}。` : '会社は、仕事のために要るもので、従業員が立て替えたものを、かかった分だけ払う。',
        '私用のもの、罰金や反則金、家と会社の行き帰りの交通費（給与で払う通勤手当）は、この規程では払わない。',
        ...(pick(c, 'items', 'entertain') ? ['お客様との食事や手みやげは、相手の勤め先と名前、人数を書く。'] : []),
      ];
    },
    promise: (c) => {
      const words = [
        ...(pick(c, 'items', 'transport') ? ['交通費'] : []), ...(pick(c, 'items', 'lodging') ? ['宿泊費'] : []),
        ...(pick(c, 'items', 'supplies') ? ['備品や消耗品'] : []), ...(pick(c, 'items', 'entertain') ? ['お客様との食事や手みやげ'] : []),
      ];
      return [`仕事のために立て替えた${words.length ? words.join('・') : 'お金'}を、かかった分だけ会社が払います`];
    },
  },
  {
    id: 'exp-consult', version: 1, doc: 'main', heading: '買う前の相談', question: 'consult', obligation: false, sources: ['own'], law: '',
    when: (c) => settled(c, 'consult'),
    text: (c) => [
      n(c, 'consult', 'amount') ? `1 件 ${yen(n(c, 'consult', 'amount')!)}以上のものは、買う前に社長の承認を得る。` : '高いものや、仕事に要るか迷うものは、買う前に社長に相談する。',
      '急ぎで先に相談できなかったときは、買った後すぐに伝える。',
    ],
    promise: (c) => (n(c, 'consult', 'amount') ? [`1 件 ${yen(n(c, 'consult', 'amount')!)}以上のものは、買う前に社長の承認が要ります`] : []),
  },
  {
    id: 'exp-route', version: 1, doc: 'main', heading: '交通費', question: 'items', obligation: true, sources: ['own'], law: '',
    when: (c) => pick(c, 'items', 'transport') || state(c, 'items') === 'omakase' || pick(c, 'lodging', 'actual', 'limit'),
    text: () => ['交通費は、時間と料金からみてふつうの道順の、かかった分を払う。', 'タクシーは、ほかの交通手段が無いとき、荷物が多いとき、急ぐときに使える。'],
    promise: () => ['仕事の交通費は、ふつうの道順でかかった分を会社が払います'],
  },
  {
    id: 'exp-seat', version: 1, doc: 'main', heading: '新幹線や飛行機の席', question: 'seat', obligation: true, sources: ['own', 'travelTax'], law: '所得税法 第9条',
    when: (c) => settled(c, 'seat') && !pick(c, 'seat', 'none'),
    text: (c) => [seatText[c.a['seat']?.picks[0] ?? ''] ?? '新幹線や特急は普通車、飛行機は普通席を使う。'],
    promise: (c) => [pick(c, 'seat', 'president') ? '新幹線は普通車、飛行機は普通席の代金を会社が払います。社長だけは、上の席も使えます' : pick(c, 'seat', 'free') ? '新幹線は普通車の自由席、飛行機は普通席の代金を会社が払います' : pick(c, 'seat', 'reserved') ? '新幹線は普通車の指定席、飛行機は普通席の代金を会社が払います' : '新幹線は普通車、飛行機は普通席の代金を会社が払います'],
  },
  {
    id: 'exp-lodging', version: 1, doc: 'main', heading: '宿泊費', question: 'lodging', obligation: true, sources: ['own', 'travelTax'], law: '所得税法 第9条',
    when: (c) => settled(c, 'lodging') && !pick(c, 'lodging', 'none'),
    text: (c) => (pick(c, 'lodging', 'limit')
      ? [`出張の宿泊費は、1 泊 ${yen(n(c, 'lodging', 'limit')!)}を上限に、かかった分を払う。`, '上限の中で宿が見つからないときは、予約の前に社長に相談する。社長が認めれば、上限を超えた分も払う。']
      : ['出張の宿泊費は、かかった分を払う。高い宿しか無いときは、予約の前に社長に相談する。']),
    promise: (c) => [pick(c, 'lodging', 'limit') ? `出張の宿泊費は、1 泊 ${yen(n(c, 'lodging', 'limit')!)}まで会社が出します` : '出張の宿泊費は、かかった分を会社が出します'],
  },
  {
    id: 'exp-allowance', version: 1, doc: 'main', heading: '出張の日当', question: 'allowance', obligation: true, sources: ['own', 'travelTax'], law: '所得税法 第9条',
    // 出している会社だけに入れる。おまかせ・まだ決めていない・出していないでは入れない（お金の約束を作らない）
    when: (c) => pick(c, 'allowance', 'yes'),
    text: (c) => [`出張した日 1 日につき、日当 ${yen(n(c, 'allowance', 'amount')!)}を払う。`, '日当は、出張先での食事や細かな支払いに充てるもので、領収書は要らない。'],
    promise: (c) => [`出張した日は、1 日 ${yen(n(c, 'allowance', 'amount')!)}の日当を会社が払います`],
  },
  {
    id: 'exp-car', version: 1, doc: 'main', heading: '自分の車を使うとき', question: 'car', obligation: true, sources: ['own'], law: '民法 第715条、自動車損害賠償保障法 第3条',
    when: (c) => pick(c, 'car', 'perKm', 'actual'),
    text: (c) => [
      '自分の車を仕事に使うときは、前もって会社に伝え、認めてもらう。運転免許証と、仕事中の事故にも効く任意の自動車保険の証券を、年に 1 回、会社に見せる。',
      pick(c, 'car', 'perKm') ? `会社は、仕事で走った 1 km につき ${yen(n(c, 'car', 'yenPerKm')!)}を払う。駐車場と有料道路は、かかった分を払う。` : '会社は、仕事で走った分のガソリン代、駐車場と有料道路の、かかった分を払う。',
    ],
    promise: (c) => [pick(c, 'car', 'perKm') ? `自分の車を仕事に使ったら、1 km につき ${yen(n(c, 'car', 'yenPerKm')!)}と、駐車場や有料道路の代金を会社が払います` : '自分の車を仕事に使ったら、ガソリン代と、駐車場や有料道路の代金を会社が払います'],
  },
  {
    id: 'exp-no-car', version: 1, doc: 'main', heading: '自分の車を使うとき', question: 'car', obligation: false, sources: ['own'], law: '',
    when: (c) => pick(c, 'car', 'no'),
    text: () => ['自分の車は、仕事に使わない。どうしても要るときは、前もって社長に相談する。'],
  },
  {
    id: 'exp-deadline', version: 1, doc: 'main', heading: '出し方と、払う日', question: 'deadline', obligation: true, sources: ['own'], law: '',
    when: (c) => settled(c, 'deadline'),
    text: (c) => {
      const how = '立て替えた人は、日付、支払先、額、何に使ったかを書き、領収書かレシートを付けて出す。';
      const due = n(c, 'deadline', 'dueDay');
      const pay = n(c, 'deadline', 'payDay');
      if (pick(c, 'deadline', 'monthly')) return [how, `月ごとにまとめ、翌月 ${dayText(due!)}までに出す。`, `会社は、期限までに出たものを、${pay! >= due! ? 'その月' : 'その次の月'}の ${dayText(pay!)}までに払う。`];
      if (pick(c, 'deadline', 'withPay')) return [how, `月ごとにまとめ、翌月 ${dayText(due!)}までに出す。`, '会社は、期限までに出たものを、次の給与と一緒に払う。'];
      if (pick(c, 'deadline', 'soon')) return [how, '立て替えたら、なるべく早く出す。会社は、確かめたら、そのつど払う。'];
      return [how, '立て替えたら、なるべく早く出す。会社は、確かめたら払う。'];
    },
    promise: (c) => {
      const due = n(c, 'deadline', 'dueDay');
      const pay = n(c, 'deadline', 'payDay');
      if (pick(c, 'deadline', 'monthly')) return [`翌月 ${dayText(due!)}までに出た経費を、${pay! >= due! ? 'その月' : 'その次の月'}の ${dayText(pay!)}までに会社が払います`];
      if (pick(c, 'deadline', 'withPay')) return [`翌月 ${dayText(due!)}までに出た経費を、次の給与と一緒に会社が払います`];
      return ['出してもらった経費は、確かめたら払います'];
    },
  },
  {
    id: 'exp-late', version: 1, doc: 'main', heading: '期限に遅れたとき', question: 'deadline', obligation: false, sources: ['own'], law: '',
    when: (c) => pick(c, 'deadline', 'monthly', 'withPay'),
    text: () => ['期限に遅れて出たものは、次の回に払う。遅れたことだけを理由に、払わないことはしない。'],
  },
  {
    id: 'exp-lost', version: 1, doc: 'main', heading: '領収書を無くしたとき', question: 'lostReceipt', obligation: true, sources: ['own'], law: '',
    when: (c) => settled(c, 'lostReceipt'),
    text: (c) => (pick(c, 'lostReceipt', 'note') ? ['領収書を無くしたときや、もらえないときは、日付、支払先、額、何に使ったかと、領収書が無いわけを書いて出す。会社は、それを確かめて払う。']
      : pick(c, 'lostReceipt', 'no') ? ['領収書を無くしたものは、会社は払わない。電車やバスの運賃のように、領収書をもらえないものは、日付、区間、額を書いて出せば払う。']
        : ['領収書を無くしたときや、もらえないときは、社長に相談する。社長が、仕事のために払ったと認めたものは払う。']),
    promise: (c) => [pick(c, 'lostReceipt', 'note') ? '領収書を無くしても、いつ・どこで・何に使ったかを書けば払います' : pick(c, 'lostReceipt', 'no') ? '領収書を無くしたものは払いません（電車やバスの運賃は、書けば払います）' : '領収書を無くしたときは、社長が認めれば払います'],
  },
  {
    id: 'exp-other', version: 1, doc: 'main', heading: '書いていないこと', question: '', obligation: false, sources: ['own'], law: '',
    text: () => ['この規程に書いていないことは、社長が決める。'],
  },
];

const ALWAYS: Record<string, string> = {
  contract: '新しい契約を結ぶことと、契約をやめること', loan: 'お金を借りることと、保証をすること', hire: '人を採用することと、給与を決めること',
  discount: '前もって決めた幅を超える値引き', asset: '車や機械などの大きな買い物',
};
const ALWAYS_SHORT: Record<string, string> = { contract: '新しい契約と解約', loan: '借入れと保証', hire: '採用と給与', discount: '決めた幅を超える値引き', asset: '大きな買い物' };
const delegateName = (c: PartContext) => t(c, 'delegate', 'person');

const APPROVAL: RulePart[] = [
  {
    id: 'app-purpose', version: 1, doc: 'main', heading: '目的', question: '', obligation: false, sources: ['own'], law: '',
    text: () => ['この基準は、会社のお金を使うことや、約束をすることを、だれが決めるかを定める。'],
  },
  {
    id: 'app-president', version: 1, doc: 'main', heading: '決める人', question: 'delegate', obligation: false, sources: ['own'], law: '',
    text: () => ['会社のお金を使うことと、会社として約束をすることは、社長が決める。ほかの人が決めてよいのは、この基準に書いたものだけとする。'],
  },
  {
    id: 'app-delegate', version: 1, doc: 'main', heading: '任せる人と額', question: 'limit', obligation: true, sources: ['own'], law: '',
    when: (c) => pick(c, 'delegate', 'yes') && !!n(c, 'limit', 'amount'),
    text: (c) => [`${delegateName(c)}は、1 回 ${yen(n(c, 'limit', 'amount')!)}までのことを、自分で決めてよい。`, '額は、消費税を含めた全部の額でみる。同じことのための買い物を、分けて小さく見せてはいけない。', '自分で決めたことは、その月のうちに社長に伝える。'],
    promise: (c) => [`${delegateName(c)}は、1 回 ${yen(n(c, 'limit', 'amount')!)}まで、社長に聞かずに決められます`],
  },
  {
    id: 'app-delegate-ask', version: 1, doc: 'main', heading: '任せる人', question: 'limit', obligation: false, sources: ['own'], law: '',
    // 額をおまかせにしたとき。額を AI が決めないので、額の要らない書き方にする
    when: (c) => pick(c, 'delegate', 'yes') && state(c, 'limit') === 'omakase',
    text: (c) => [`${delegateName(c)}は、いつもの仕事に要る買い物を進めてよい。いつもと違うものは、買う前に社長に相談する。`],
    promise: (c) => [`${delegateName(c)}は、いつもの仕事に要る買い物を、社長に聞かずに進められます`],
  },
  {
    id: 'app-always', version: 1, doc: 'main', heading: '必ず社長が決めるもの', question: 'always', obligation: true, sources: ['own'], law: '',
    when: (c) => settled(c, 'always'),
    text: (c) => {
      const ids = state(c, 'always') === 'omakase' ? ['contract', 'loan', 'hire'] : c.a['always']!.picks;
      return ['次のことは、額に関わらず、社長が決める。', ...ids.map((id, i) => `（${i + 1}）${ALWAYS[id]}`)];
    },
    promise: (c) => [`${(state(c, 'always') === 'omakase' ? ['contract', 'loan', 'hire'] : c.a['always']!.picks).map((id) => ALWAYS_SHORT[id]).join('・')}は、額に関わらず、必ず社長が決めます`],
  },
  {
    id: 'app-recurring', version: 1, doc: 'main', heading: '毎月決まって払うもの', question: 'recurring', obligation: false, sources: ['own'], law: '',
    when: (c) => settled(c, 'recurring'),
    text: (c) => (pick(c, 'recurring', 'each') ? ['家賃や使用料のように毎月払うものも、毎月、払う前に決める。']
      : [
        '家賃や使用料のように毎月払うものは、始めるときに決めれば、毎月は決めなくてよい。額は、1 年分でみる。',
        '額や中身が変わるときは、決め直す。',
        ...(pick(c, 'recurring', 'yearly') ? ['年に 1 回、続けるかを社長が見直す。'] : []),
      ]),
    promise: (c) => [pick(c, 'recurring', 'each') ? '毎月払うものも、毎月、払う前に決めます' : `毎月払うものは、始めるときに決めれば、毎月は決めません${pick(c, 'recurring', 'yearly') ? '（年に 1 回見直します）' : ''}`],
  },
  {
    id: 'app-absence', version: 1, doc: 'main', heading: '社長が不在のとき', question: 'absence', obligation: true, sources: ['own'], law: '',
    when: (c) => settled(c, 'absence'),
    text: (c) => (pick(c, 'absence', 'person')
      ? [`社長と連絡がつかず、待てないときは、${t(c, 'absence', 'person')}が代わりに決める。決めたことは、連絡がついたらすぐに社長に伝える。`]
      : ['社長と連絡がつかないときは、連絡がつくまで待つ。']),
    promise: (c) => [pick(c, 'absence', 'person') ? `社長と連絡がつかないときは、${t(c, 'absence', 'person')}が代わりに決めます` : '社長と連絡がつかないときは、連絡がつくまで待ちます'],
  },
  {
    id: 'app-emergency', version: 1, doc: 'main', heading: '急ぎのとき', question: '', obligation: true, sources: ['own'], law: '',
    text: () => ['けがや火事、設備の故障などで、人の安全を守るために急ぐときは、決まりに関わらず、先に動いてよい。後ですぐに社長に伝える。'],
    promise: () => ['人の安全のために急ぐときは、だれでも先に動けます'],
  },
  {
    id: 'app-record', version: 1, doc: 'main', heading: '記録', question: '', obligation: false, sources: ['own'], law: '',
    text: () => ['決めたことは、だれが、いつ、何を、いくらで決めたかが後から分かるように、書いて残す。'],
  },
];

/** 決まりごとの部品（並びが条の順）。 */
export const RULE_PARTS: Record<CompanyRuleKind, RulePart[]> = { harassment: HARASSMENT, expense: EXPENSE, approval: APPROVAL, 'work-rules': [...WORK_RULES_PARTS, ...CHILDCARE_PARTS], information: INFORMATION_PARTS };

/** できる文書の題名（社外でも通じる名前。Q-639）。 */
export const RULE_TITLES: Record<CompanyRuleKind, Partial<Record<CompanyRuleDocKind, string>>> = {
  harassment: { main: 'ハラスメントの防止に関する方針', poster: 'ハラスメントを許しません', guide: 'ハラスメントの相談を受けた人の手順' },
  expense: { main: '旅費・経費規程' },
  approval: { main: '決裁基準' },
  'work-rules': { main: '就業規則', childcare: '育児と介護の決まり', opinion: '就業規則についての意見書', filing: '就業規則の届出で出すもの' },
  information: { main: '情報の扱いと AI の使い方の決まり', poster: 'AI を使うときの約束', leak: '情報が漏れたときの手順', privacy: '個人情報の取扱いについて' },
};

/** その決まりの部品。拡張機能が足した決まりは、拡張機能のもの（外していれば空）。 */
export const partsOf = (kind: AnyCompanyRuleKind, facts: Pick<RuleFacts, 'custom'>): RulePart[] => (isBuiltinRuleKind(kind) ? RULE_PARTS[kind] : facts.custom?.parts ?? []);
/** その決まりの、文書の種類ごとの題名。 */
export const titlesOf = (kind: AnyCompanyRuleKind, facts: Pick<RuleFacts, 'custom'>): Partial<Record<CompanyRuleDocKind, string>> =>
  (isBuiltinRuleKind(kind) ? RULE_TITLES[kind] : { main: facts.custom?.title ?? '会社の決まり' });
