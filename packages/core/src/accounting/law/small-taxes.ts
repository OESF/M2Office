/**
 * @file 法令の表: 報酬の源泉徴収・印紙税・修繕費の境目・1 人あたりの飲食費（仕様書 第58.22.3節、ADR-0186）。
 *
 * 2026-12-20 に国税庁のページの原文（令和8年4月1日現在法令等）から取り込んだ。**表の無い日には、額を出さない。**
 * 答えるときは、もとのページを読み直し、ここの数字の書かれた文（{@link RULE_QUOTES}）がいまも載っているかを確かめる。無ければ、決まりが変わったものとして扱う。
 */

/** 個人に払う報酬の源泉徴収（No.2795・No.2798・No.2801・No.2804）。率は %。 */
export const WITHHOLDING = {
  /** 支払う日。2027 年からの防衛特別所得税は、復興特別所得税が同じだけ下がるので、合計の率は変わらない（国税庁「防衛特別所得税及び復興特別所得税の源泉徴収のあらまし」令和8年5月） */
  from: '2013-01-01', until: '2037-12-31',
  rate: 10.21, high: 20.42, line: 1_000_000,
  /** 司法書士など: 1 回の支払いから引く額。外交員など: 1 か月に引く額 */
  judicial: 10_000, sales: 120_000,
  checkedOn: '2026-12-20',
} as const;

/** 印紙税の段（その額以下なら、その税額。`null` は上限なし）。 */
export type StampStep = readonly [number | null, number];
const MAN = 10_000;
const OKU = 100_000_000;

/** 印紙税額の一覧表（No.7140・No.7141）。`free` に満たない額は非課税。 */
export const STAMP = {
  /** 第 1 号文書（不動産の譲渡・土地の賃貸借・お金の貸し借り・運送） */
  first: { no: '第 1 号文書', free: MAN, blank: 200, steps: [[10 * MAN, 200], [50 * MAN, 400], [100 * MAN, 1_000], [500 * MAN, 2_000], [1_000 * MAN, 10_000], [5_000 * MAN, 20_000], [OKU, 60_000], [5 * OKU, 100_000], [10 * OKU, 200_000], [50 * OKU, 400_000], [null, 600_000]] },
  /** 第 2 号文書（請負） */
  second: { no: '第 2 号文書', free: MAN, blank: 200, steps: [[100 * MAN, 200], [200 * MAN, 400], [300 * MAN, 1_000], [500 * MAN, 2_000], [1_000 * MAN, 10_000], [5_000 * MAN, 20_000], [OKU, 60_000], [5 * OKU, 100_000], [10 * OKU, 200_000], [50 * OKU, 400_000], [null, 600_000]] },
  /** 第 17 号の 1 文書（売上代金の領収書） */
  receipt: { no: '第 17 号文書', free: 5 * MAN, blank: 200, steps: [[100 * MAN, 200], [200 * MAN, 400], [300 * MAN, 600], [500 * MAN, 1_000], [1_000 * MAN, 2_000], [2_000 * MAN, 4_000], [3_000 * MAN, 6_000], [5_000 * MAN, 10_000], [OKU, 20_000], [2 * OKU, 40_000], [3 * OKU, 60_000], [5 * OKU, 100_000], [10 * OKU, 150_000], [null, 200_000]] },
  /** 第 17 号の 2 文書（売上代金のほかの受取書） */
  other: { no: '第 17 号文書', free: 5 * MAN, blank: 200, steps: [[null, 200]] },
  /** 第 15 号文書（債権の譲渡・債務の引受け）・第 13 号文書（債務の保証） */
  assignment: { no: '第 15 号文書', free: MAN, blank: 200, steps: [[null, 200]] },
  guarantee: { no: '第 13 号文書', free: 0, blank: 200, steps: [[null, 200]] },
  /** 第 7 号文書（継続する取引の基本の契約） */
  basic: { no: '第 7 号文書', free: 0, blank: 4_000, steps: [[null, 4_000]] },
} as const satisfies Record<string, { no: string; free: number; blank: number; steps: readonly StampStep[] }>;

/** 不動産の譲渡と建設工事の請負の、軽減した税額（No.7108）。`over` を超える額だけ。 */
export const STAMP_CUT = {
  from: '2014-04-01', until: '2027-03-31',
  realestate: { over: 10 * MAN, steps: [[50 * MAN, 200], [100 * MAN, 500], [500 * MAN, 1_000], [1_000 * MAN, 5_000], [5_000 * MAN, 10_000], [OKU, 30_000], [5 * OKU, 60_000], [10 * OKU, 160_000], [50 * OKU, 320_000], [null, 480_000]] },
  construction: { over: 100 * MAN, steps: [[200 * MAN, 200], [300 * MAN, 500], [500 * MAN, 1_000], [1_000 * MAN, 5_000], [5_000 * MAN, 10_000], [OKU, 30_000], [5 * OKU, 60_000], [10 * OKU, 160_000], [50 * OKU, 320_000], [null, 480_000]] },
} as const satisfies { from: string; until: string; realestate: { over: number; steps: readonly StampStep[] }; construction: { over: number; steps: readonly StampStep[] } };

/** 修繕費の境目（No.5402）。 */
export const REPAIR = { small: 200_000, unclear: 600_000, part: 10, share: 30, checkedOn: '2026-12-20' } as const;

/** 交際費に入れなくてよい飲食の、1 人あたりの額（No.5265）。払った日で選ぶ。 */
export const DINING_PER_PERSON: { from: string; yen: number }[] = [{ from: '2006-04-01', yen: 5_000 }, { from: '2024-04-01', yen: 10_000 }];

const ANSWER = 'https://www.nta.go.jp/taxes/shiraberu/taxanswer/';
/**
 * 計算に使う決まりと、それが書いてあるはずのページの文。
 *
 * 答えるたびに、読んだページにこの文があるかを確かめる（空白と全角半角の違いは見ない）。**無ければ額を出さず、公式のページを示す。**
 */
export const RULE_QUOTES = {
  small10: { url: `${ANSWER}hojin/5403.htm`, text: '通常1単位として取引されるその単位ごとに判定します' },
  lump3: { url: `${ANSWER}hojin/5403.htm`, text: '取得価額が20万円未満の減価償却資産' },
  small40: { url: `${ANSWER}hojin/5408.htm`, text: '取得価額が40万円未満である減価償却資産（以下「少額減価償却資産」といいます。）を平成18年4月1日から令和11年3月31日までの間に取得などして事業の用に供した場合には、一定の要件のもとに、その取得価額に相当する金額を損金の額に算入することができます' },
  repairRestore: { url: `${ANSWER}hojin/5402.htm`, text: 'その固定資産の維持管理や原状回復のために要したと認められる部分の金額は、修繕費として支出した時に損金算入が認められます' },
  repairSmall: { url: `${ANSWER}hojin/5402.htm`, text: '金額が20万円未満の場合またはおおむね3年以内の期間を周期として行われることが既往の実績その他の事情からみて明らかな修理、改良などである場合は、その支出した金額を修繕費とすることができます' },
  repairUnclear: { url: `${ANSWER}hojin/5402.htm`, text: 'その支出した金額が60万円未満のときまたはその支出した金額がその固定資産の前事業年度終了の時における取得価額のおおむね10パーセント相当額以下であるときは修繕費とすることができます' },
  repairShare: { url: `${ANSWER}hojin/5402.htm`, text: 'その支出した金額の30パーセント相当額とその固定資産の前事業年度終了の時における取得価額の10パーセント相当額とのいずれか少ない金額を修繕費とし、残額を資本的支出としているときは、その処理が認められます' },
  repairImprove: { url: `${ANSWER}hojin/5402.htm`, text: '使用可能期間を延長させ、または価値を増加させるものである場合は、その延長および増加させる部分に対応する金額は、修繕費とはならず、資本的支出となります' },
  dining: { url: `${ANSWER}hojin/5265.htm`, text: '飲食等に参加した者の数で割って計算した金額が10,000円以下である費用' },
  meeting: { url: `${ANSWER}hojin/5265.htm`, text: '会議に関連して、茶菓、弁当その他これらに類する飲食物を供与するために通常要する費用' },
  gift: { url: `${ANSWER}hojin/5265.htm`, text: '接待、供応、慰安、贈答その他これらに類する行為' },
  cap: { url: `${ANSWER}hojin/5265.htm`, text: '800万円にその事業年度の月数を乗じ、これを12で除して計算した金額' },
  staff: { url: `${ANSWER}hojin/5261.htm`, text: '専ら従業員の慰安のために行われる運動会、演芸会、旅行などのために通常要する費用については交際費等から除かれ、福利厚生費などとされます' },
  writer: { url: `${ANSWER}gensen/2795.htm`, text: '（A-100万円）×20.42％＋102,100円' },
  professional: { url: `${ANSWER}gensen/2798.htm`, text: '（A-100万円）×20.42％＋102,100円' },
  judicial: { url: `${ANSWER}gensen/2801.htm`, text: '1回に支払われる金額から10,000円を差し引いた残額に10.21パーセントの税率を乗じて算出します' },
  sales: { url: `${ANSWER}gensen/2804.htm`, text: '報酬・料金の額から1か月当たり12万円' },
  company: { url: `${ANSWER}gensen/2793.htm`, text: '内国法人である馬主に対し、国内において競馬の賞金を支払う者は、その支払の際、所得税および復興特別所得税を源泉徴収する必要があります' },
  split: { url: `${ANSWER}gensen/2795.htm`, text: '請求書等において報酬・料金等の額と消費税等の額が明確に区分されている場合には、その報酬・料金等の額のみを源泉徴収の対象とする金額として差し支えありません' },
  stamp1: { url: `${ANSWER}inshi/7140.htm`, text: '第1号文書から第4号文書までの印紙税額の一覧表' },
  stamp2: { url: `${ANSWER}inshi/7102.htm`, text: '請負とは当事者の一方（請負人）がある仕事の完成を約し、相手方（注文者）がこれに報酬を支払うことを約束することによって成立する契約をいいます' },
  stampList2: { url: `${ANSWER}inshi/7141.htm`, text: '第5号文書から第20号文書までの印紙税額の一覧表' },
  stamp7: { url: `${ANSWER}inshi/7104.htm`, text: '特定の相手方との間において継続的に生じる取引の基本となる契約書のうち次の文書をいい、税額は1通につき4,000円です' },
  stamp17: { url: `${ANSWER}inshi/7141.htm`, text: '売上代金に係る金銭または有価証券の受取書' },
  stampCut: { url: `${ANSWER}inshi/7108.htm`, text: '平成26年4月1日から令和9年3月31日までの間に作成される、次の2種類の契約書について印紙税の税額が軽減されます' },
  stampTax: { url: `${ANSWER}inshi/7124.htm`, text: 'その消費税額等は印紙税の記載金額に含めないこととされています' },
  stampSale: { url: 'https://www.nta.go.jp/law/shitsugi/inshi/12/11.htm', text: '物品の譲渡契約に該当し、第2号文書には該当しません' },
  stampBuilding: { url: `${ANSWER}inshi/7106.htm`, text: '建物の賃貸借契約書は、印紙税の課税対象となりません' },
  stampCard: { url: 'https://www.nta.go.jp/law/shitsugi/inshi/19/37.htm', text: 'その際の領収書であっても金銭又は有価証券の受領事実がありませんから' },
  stampMedical: { url: 'https://www.nta.go.jp/law/shitsugi/inshi/19/28.htm', text: '医療法に基づく医療法人の作成する受取書は、営業に関しないものとして非課税になります' },
  stampNpo: { url: 'https://www.nta.go.jp/law/shitsugi/inshi/19/05.htm', text: 'NPO法人が作成する受取書は、課税物件表第17号文書の非課税物件欄2の規定により、営業に該当しないものとして非課税となります' },
  stampMail: { url: 'https://www.nta.go.jp/about/organization/fukuoka/bunshokaito/inshi_sonota/081024/02.htm', text: '実際に文書が交付されませんから、課税物件は存在しないこととなり、印紙税の課税原因は発生しません' },
  officer: { url: `${ANSWER}hojin/5211.htm`, text: 'を経過する日（以下「3月経過日等」といいます。）まで' },
  officerBad: { url: `${ANSWER}hojin/5211.htm`, text: '法人の一時的な資金繰りの都合や、単に業績目標値に達しなかったことなどはこれに含まれません' },
  officerRole: { url: `${ANSWER}hojin/5211.htm`, text: '役員の職制上の地位の変更、その役員の職務の内容の重大な変更その他これらに類するやむを得ない事情' },
  officerSame: { url: 'https://www.nta.go.jp/law/shitsugi/hojin/11/03.htm', text: '定時株主総会の決議による同額改定の前後で期間を区分し、それぞれの期間ごとに、その期間中の各支給時期において支給される定期給与の額が同額であるかどうかを判定することとなります' },
  bonusNotice: { url: `${ANSWER}hojin/5211.htm`, text: '職務の執行を開始する日後である場合にはその開始する日）から1か月を経過する日' },
  simple: { url: `${ANSWER}shohi/6505.htm`, text: 'その課税期間の初日の前日までに、「消費税簡易課税制度選択届出書」を納税地の所轄税務署長に提出することにより、簡易課税制度を選択することができます' },
  simpleOff: { url: `${ANSWER}shohi/6505.htm`, text: 'その課税期間の初日の前日までに「消費税簡易課税制度選択不適用届出書」を納税地の所轄税務署長に提出する必要があります' },
  wages: { url: `${ANSWER}hojin/5927-2.htm`, text: '平成30年4月1日から令和9年3月31日までの間に開始する各事業年度において国内雇用者に対して給与等を支給する場合' },
  invest: { url: `${ANSWER}hojin/5433.htm`, text: '税額控除限度額は、基準取得価額の7パーセント相当額です' },
  strengthen: { url: `${ANSWER}hojin/5434.htm`, text: '平成29年4月1日から令和9年3月31日までの期間' },
  bonus: { url: `${ANSWER}hojin/5350.htm`, text: '（1）の通知をした金額を通知したすべての使用人に対しその通知をした日の属する事業年度終了の日の翌日から1か月以内に支払っていること' },
  prepay: { url: `${ANSWER}hojin/5380.htm`, text: 'その支払った日から1年以内に提供を受ける役務に係るものを支払った場合' },
  carryback: { url: `${ANSWER}hojin/5763.htm`, text: '青色申告書である確定申告書を提出する事業年度に欠損金額が生じた場合' },
  blue: { url: 'https://www.nta.go.jp/taxes/tetsuzuki/shinsei/annai/hojin/annai/1554_14.htm', text: '青色申告によって申告書を提出しようとする事業年度開始の日の前日まで' },
  extend: { url: `${ANSWER}hojin/5100.htm`, text: '適用を受けようとする事業年度終了の日まで' },
  // 個人事業（第61.22.7節。2027-01-01 に、同じ時点のページの原文から）
  sole10: { url: `${ANSWER}shotoku/2100.htm`, text: '取得価額が10万円未満のものは、その取得に要した金額の全額を業務の用に供した年分の必要経費とします' },
  soleLump3: { url: `${ANSWER}shotoku/2100.htm`, text: 'その一括した減価償却資産の取得価額の合計額の3分の1に相当する金額をその業務の用に供した年以後3年間の各年分において必要経費に算入することができます' },
  sole40: { url: `${ANSWER}shotoku/2100.htm`, text: '一定の要件を満たす青色申告者が、平成18年4月1日から令和11年3月31日までに取得した取得価額10万円以上40万円未満' },
  soleRepairKeep: { url: `${ANSWER}shotoku/1379.htm`, text: '通常の維持管理や修理のために支出されるものは必要経費になります' },
  soleRepairUp: { url: `${ANSWER}shotoku/1379.htm`, text: '資産の使用可能期間を延長させたり、資産の価値を高めたりする部分の支出は資本的支出とされ、修繕費とは区別されます' },
  soleRepair20: { url: `${ANSWER}shotoku/1379.htm`, text: 'おおむね3年以内の期間を周期として行われる修理、改良などであるとき、または一つの修理、改良などの金額が20万円未満のとき' },
  soleRepair60: { url: `${ANSWER}shotoku/1379.htm`, text: 'その金額が60万円未満のときまたはその資産の前年末の取得価額のおおむね10パーセント相当額以下であるとき' },
  soleShare: { url: `${ANSWER}shotoku/2210.htm`, text: 'この家事関連費のうち必要経費になるのは、取引の記録などに基づいて、業務遂行上直接必要であったことが明らかに区分できる場合のその区分できる金額に限られます' },
  soleFamily: { url: `${ANSWER}shotoku/2075.htm`, text: '専らその事業に従事している人に給与を支払っている場合、その支払った金額のうち、相当であると認められる金額を必要経費とすることができます' },
  soleFamilyBy: { url: `${ANSWER}shotoku/2075.htm`, text: 'その開始した日や専従者がいることとなった日から2か月以内）までです' },
  soleFamilyWhite: { url: `${ANSWER}shotoku/2075.htm`, text: '事業専従者控除として、配偶者は最高86万円、15歳以上のその他の親族は最高50万円を必要経費として差し引くことができます' },
  soleNoWithhold: { url: `${ANSWER}gensen/2502.htm`, text: '給与所得について源泉徴収義務を有する個人以外の個人が支払う弁護士報酬などの報酬・料金については、源泉徴収をする必要はありません' },
  soleStamp: { url: `${ANSWER}inshi/7125.htm`, text: '自分の生産物を販売する行為や医師、歯科医師、弁護士、公認会計士などの行為は、一般に営業に当たらないとされています' },
  soleBlue: { url: `${ANSWER}shotoku/2070.htm`, text: '青色申告をしようとする年の3月15日までに「青色申告承認申請書」を納税地の所轄税務署長に提出してください' },
  half: { url: `${ANSWER}gensen/2505.htm`, text: '申請書を提出した月の翌月に源泉徴収する所得税および復興特別所得税から、納期の特例の適用の対象になります' },
} as const;
/** 決まりの名前。 */
export type RuleQuote = keyof typeof RULE_QUOTES;

/** 税額の段から、税額を選ぶ。 */
export const stampOf = (steps: readonly StampStep[], amount: number): number => steps.find(([upTo]) => upTo === null || amount <= upTo)![1];
