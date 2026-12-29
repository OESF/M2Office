/**
 * @file 拡張機能を作る業務のツール（`extensions.build`・`extensions.revise`・`extensions.list_own`・`extensions.share`・`extensions.rollback`・
 * `extensions.rename`・`extensions.set_icon`・`extensions.restore`・`extensions.export`・`extensions.share_template`・`extensions.withdraw_community`・`extensions.import_url`・`extensions.mail_windows`・`extensions.rename_mail_window`・Chat の窓口・Web のフォーム・外からの呼び出しの道具。仕様書 第50.8節・第50.9節・第50.19.6節・第50.19.10節、ADR-0154、Q-393・Q-416・Q-418）。
 *
 * 秘書に「機材の貸し出しを管理したい」と頼むと、業務「拡張機能を作る」がこのツールを呼ぶ。
 * 作った拡張機能の道具は、その拡張機能の表の道具と、M2Office が決めた一覧から選んだ道具だけ（第50.19.5節、Q-405）。
 * 社外へ送る道具を使うものは入れずに保存し、管理者が見てから入れる。お金は扱わない。
 * 作る前に似たものを探し、合えば新しく作らずに使う・直す。片付けたもの（メニューから外したもの）は戻せる（第50.19.6節）。
 * 作ったものはファイルに書き出せる。会社で作ったものは、管理者が承認すればひな形として運営へ出せる（クラウド版だけ）。
 * 管理者が渡した GitHub の公開のスキルのフォルダを取り込み、M2Office の道具に当て直す（第50.19.10節）。
 */

import type { LlmProvider } from '../llm/provider.js';
import type { Tool, ToolContext } from '../tools/registry.js';
import type { ExtensionBuilder } from './builder.js';
import type { MailEntrance } from '../extensions/mail-entrance.js';
import type { ChatEntrance } from '../extensions/chat-entrance.js';
import type { FormEntrance } from '../extensions/form-entrance.js';
import type { CallEntrance } from '../extensions/call-entrance.js';
import type { ExtensionSettings } from '../extensions/settings.js';
import { searchCatalog, type CommunityCatalog } from '../extensions/community.js';
import type { Actor } from './service.js';

/** ツールが使う、作る処理・推論・頼んだ人。 */
export interface ExtensionBuilderToolContext {
  builder: ExtensionBuilder;
  llm: LlmProvider;
  actor(): Promise<Actor>;
}

const UNAVAILABLE = { ok: false, reason: 'クルーを作る準備がありません' };
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** 拡張機能を ID か名前で引く（その人が直せるものの中から）。 */
async function pick(b: ExtensionBuilderToolContext, ctx: ToolContext, who: Actor, name: string) {
  const own = await b.builder.listOwn(ctx.tenantId, who);
  const hit = own.find((e) => e.id === name) ?? own.find((e) => e.name === name) ?? (own.filter((e) => e.name.includes(name) || name.includes(e.name)).length === 1 ? own.find((e) => e.name.includes(name) || name.includes(e.name)) : undefined);
  return { hit, own };
}

/**
 * 頼みから拡張機能を作る。
 *
 * @remarks
 * 危険度: `write-internal`。会社の中で使う拡張機能を入れる。このツール自身は社外に何も出さない。
 * 作ったものが社外へ送る道具を使うなら、入れずに保存して管理者に知らせる（送るのは、入れた後に業務の承認を通ってから。Q-405）。
 * 一般の利用者が頼んだものは、その人だけが使える形で入る（Q-393）。頼みの文はデータとして扱う。
 * 頼んだ人が使える似たものがあれば、新しく作らずに使う・直す（片付けていれば戻す。第50.19.6節）。
 */
export const extensionsBuild: Tool = {
  name: 'extensions.build',
  risk: 'write-internal',
  activityLabel: 'クルーを作っています',
  helpText: '頼みから、表で記録を管理するクルー（台帳・受付簿・チェックリストなど）を作って入れます。社外へ送る道具を使うものは、管理者が確かめてから使えます',
  description: '頼み（request）から、表・画面・ロール・ヘルプを持つクルーを作り、自社として入れる。request は本人の頼みを要約せずに渡す。'
    + '返す path が画面の道。summary・tables をそのまま伝える。pending が空でなければ、社外へ送る道具を使うので管理者が確かめてから使えると伝える。'
    + 'reused が use なら新しく作らず前からあるものを使う、revise なら前からあるものを直した（changes をそのまま伝える）。'
    + 'calcs（閉じた箱の計算の名前）があれば、その計算は画面（path）で切り替えて使い、見本で確かめ終わるまで使えないと伝える。秘書は閉じた箱の計算をしない。'
    + '本人が「新しく作って」「別に作って」と言ったときだけ fresh を true にする。ok が false なら reason と problems を伝える',
  args: {
    properties: {
      request: { type: 'string', description: '本人の頼み（何を管理したいか）。要約しない' },
      fresh: { type: 'boolean', description: '似たものを探さずに新しく作る（本人が新しく作ってと言ったときだけ）' },
    },
    required: ['request'],
  },
  async invoke(args, ctx) {
    const b = ctx.extensionBuilder;
    if (!b) return UNAVAILABLE;
    const request = str(args['request']);
    if (!request) return { ok: false, reason: '何を管理したいかを教えてください' };
    await ctx.progress?.('表と画面を設計しています');
    return b.builder.build(ctx.tenantId, await b.actor(), request, b.llm, { fresh: args['fresh'] === true });
  },
};

/**
 * 作った拡張機能を頼みに合わせて直す（新しい版にする）。
 *
 * @remarks 危険度: `write-internal`。項目を消しても値は 30 日残し、前の版に戻せる（第50.9節）
 */
export const extensionsRevise: Tool = {
  name: 'extensions.revise',
  risk: 'write-internal',
  activityLabel: 'クルーを直しています',
  helpText: '作ったクルーや自社のクルーを、頼みに合わせて直します（項目を足す・名前を変える・表を足すなど）。前の版に戻せます',
  description: 'クルー（extension は ID か名前）を、頼み（request）に合わせて直し、新しい版にする。request は要約しない。'
    + 'AI が作ったものは全体を直す。人が書いたロールには表・画面・決まりを足す。公式のクルーには自社の写しを作って足す（管理者だけ）。'
    + 'changes（データの扱い）と pending をそのまま伝える。どれを直すか分からなければ extensions.list_own で見る',
  args: {
    properties: {
      extension: { type: 'string', description: '直すクルーの ID か名前' },
      request: { type: 'string', description: '直したいこと（例: 返す予定日を足して）' },
    },
    required: ['extension', 'request'],
  },
  async invoke(args, ctx) {
    const b = ctx.extensionBuilder;
    if (!b) return UNAVAILABLE;
    const who = await b.actor();
    const { hit, own } = await pick(b, ctx, who, str(args['extension']));
    if (!hit) return { ok: false, reason: '直せるクルーが見つかりません', choices: own.map((e) => e.name) };
    await ctx.progress?.('表と画面を直しています');
    return b.builder.revise(ctx.tenantId, who, hit.id, str(args['request']), b.llm);
  },
};

/**
 * その人が直せる、作った拡張機能の一覧（版を含む）。
 *
 * @remarks 危険度: `read`
 */
export const extensionsListOwn: Tool = {
  name: 'extensions.list_own',
  risk: 'read',
  activityLabel: '作ったクルーを見ています',
  helpText: 'あなたが直せる、作ったクルー・自社のクルーと版を見ます',
  description: 'その人が直せるクルーと、その版・種類（built は AI が作ったもの・skill は人が書いたロール・official は公式のクルー）・'
    + '使える範囲（me は本人だけ・all は会社の全員）・画面の道・メニューから外しているか（tidied）を返す',
  args: { properties: {} },
  async invoke(_args, ctx) {
    const b = ctx.extensionBuilder;
    if (!b) return UNAVAILABLE;
    return { ok: true, extensions: await b.builder.listOwn(ctx.tenantId, await b.actor()) };
  },
};

/**
 * 作った拡張機能を会社の全員に出す・本人だけに戻す（管理者だけ。Q-393）。
 *
 * @remarks 危険度: `write-internal`（会社の中の利用範囲を変えるだけ）
 */
export const extensionsShare: Tool = {
  name: 'extensions.share',
  risk: 'write-internal',
  activityLabel: 'クルーを使える人を変えています',
  helpText: '作ったクルーを、会社の全員が使えるようにします（管理者だけ）',
  description: '作ったクルー（extension は ID か名前）を、to が all なら会社の全員に出し、me なら頼んだ管理者だけに戻す。管理者でなければ断られる',
  args: {
    properties: {
      extension: { type: 'string', description: 'クルーの ID か名前' },
      to: { type: 'string', description: '使える人', enum: ['all', 'me'] },
    },
    required: ['extension', 'to'],
  },
  async invoke(args, ctx) {
    const b = ctx.extensionBuilder;
    if (!b) return UNAVAILABLE;
    const who = await b.actor();
    const { hit } = await pick(b, ctx, who, str(args['extension']));
    if (!hit) return { ok: false, reason: 'クルーが見つかりません（会社の全員に出すのは管理者です）' };
    return b.builder.share(ctx.tenantId, who, hit.id, args['to'] === 'me' ? 'me' : 'all');
  },
};

/**
 * 作った拡張機能を前の版に戻す（第50.9節）。
 *
 * @remarks 危険度: `write-internal`
 */
export const extensionsRollback: Tool = {
  name: 'extensions.rollback',
  risk: 'write-internal',
  activityLabel: 'クルーを前の版に戻しています',
  helpText: '作ったクルーを前の版に戻します（戻した中身で新しい版を作ります）',
  description: '作ったクルー（extension は ID か名前）を、version の版の中身に戻す。version を省けば 1 つ前の版。版は extensions.list_own で見る',
  args: {
    properties: {
      extension: { type: 'string', description: 'クルーの ID か名前' },
      version: { type: 'string', description: '戻す版（例: 1.0.0）。省けば 1 つ前' },
    },
    required: ['extension'],
  },
  async invoke(args, ctx) {
    const b = ctx.extensionBuilder;
    if (!b) return UNAVAILABLE;
    const who = await b.actor();
    const { hit } = await pick(b, ctx, who, str(args['extension']));
    if (!hit) return { ok: false, reason: '直せるクルーが見つかりません' };
    const version = str(args['version']) || hit.versions[1]?.version;
    if (!version) return { ok: false, reason: '戻せる前の版がありません' };
    return b.builder.rollback(ctx.tenantId, who, hit.id, version, b.llm);
  },
};

/**
 * 入れたクルーの名前を、会社の呼び名に変える（管理者だけ。第54.8.2節、Q-495）。
 *
 * @remarks
 * 危険度: `write-internal`。会社の中のクルーの呼び名を変えるだけ。クルーのファイルと働きには触らず、版も上げない。
 * 公式・コミュニティ・ひな形の写しも、写しを作らずに変えられる
 */
export const extensionsRename: Tool = {
  name: 'extensions.rename',
  risk: 'write-internal',
  activityLabel: 'クルーの名前を変えています',
  helpText: '入れたクルーの名前を、会社の呼び名に変えます（管理者だけ。働きは変わりません）',
  description: '入れたクルー（crew はいまの名前・元の名前・ID のどれか）の名前を name に変える。name を空にすると元の名前に戻る。'
    + 'クルー自体の名前だけを変える（表・項目・選択肢の名前を変える頼みは extensions.revise）。ok が false なら reason と choices を伝える',
  args: {
    properties: {
      crew: { type: 'string', description: '名前を変えるクルー（いまの名前・元の名前・ID）' },
      name: { type: 'string', description: '新しい名前。空なら元の名前に戻す' },
    },
    required: ['crew', 'name'],
  },
  async invoke(args, ctx) {
    const b = ctx.extensionBuilder;
    if (!b) return UNAVAILABLE;
    return b.builder.rename(ctx.tenantId, await b.actor(), str(args['crew']), typeof args['name'] === 'string' ? args['name'] : '');
  },
};

/**
 * 入れたクルーのアイコンを、会社で選んだものに変える（第54.8.3節、Q-497）。
 *
 * @remarks 危険度: `write-internal`（会社の中の見た目だけ。クルーのファイルと働きには触らない）。変えるのは管理者だけ
 */
export const extensionsSetIcon: Tool = {
  name: 'extensions.set_icon',
  risk: 'write-internal',
  activityLabel: 'クルーのアイコンを変えています',
  helpText: '入れたクルーのアイコンを変えます（管理者だけ。働きは変わりません）',
  description: '入れたクルー（crew はいまの名前・元の名前・ID のどれか）のアイコンを icon に変える。icon は線のアイコンの名前（tool・car・box・calendar など）。'
    + '頼みの言葉（「車」「工具」など）に合う名前を選ぶ。空にするとクルーのファイルのアイコンに戻る。ok が false なら reason と choices を伝える',
  args: {
    properties: {
      crew: { type: 'string', description: 'アイコンを変えるクルー（いまの名前・元の名前・ID）' },
      icon: { type: 'string', description: '線のアイコンの名前。空ならクルーのファイルのアイコンに戻す' },
    },
    required: ['crew', 'icon'],
  },
  async invoke(args, ctx) {
    const b = ctx.extensionBuilder;
    if (!b) return UNAVAILABLE;
    return b.builder.setIcon(ctx.tenantId, await b.actor(), str(args['crew']), typeof args['icon'] === 'string' ? args['icon'] : '');
  },
};

/**
 * 片付けた拡張機能（使っていないのでメニューから外したもの）を戻す（第50.19.6節、Q-407）。
 *
 * @remarks 危険度: `write-internal`（その会社の左のメニューに出すだけ）。頼んだ人が使えるものだけ
 */
export const extensionsRestore: Tool = {
  name: 'extensions.restore',
  risk: 'write-internal',
  activityLabel: 'クルーをメニューに戻しています',
  helpText: '使っていないのでメニューから外したクルーを、左のメニューに戻します',
  description: 'クルー（extension は ID か名前）を左のメニューに戻す。記録はそのまま残っている。返す path を伝える。'
    + 'restored が false なら、もともとメニューに出ている',
  args: { properties: { extension: { type: 'string', description: '戻すクルーの ID か名前' } }, required: ['extension'] },
  async invoke(args, ctx) {
    const b = ctx.extensionBuilder;
    if (!b) return UNAVAILABLE;
    return b.builder.restore(ctx.tenantId, await b.actor(), str(args['extension']));
  },
};

/**
 * 拡張機能をファイル（`.m2ext`）に書き出すところを示す（第50.19.10節 M4-1）。
 *
 * @remarks 危険度: `read`。書き出せるかを確かめ、書き出す道（画面で押すとファイルが手元に保存される）を返すだけ。送ることではない
 */
export const extensionsExport: Tool = {
  name: 'extensions.export',
  risk: 'read',
  activityLabel: '書き出すところを用意しています',
  helpText: '作ったクルーをファイル（.m2ext）に書き出すところを示します。記録（表のデータ）は入りません',
  description: 'クルー（extension は ID か名前）をファイル（.m2ext）に書き出す道（path）を返す。path を [ファイルにする](path) の形で伝える。'
    + '入るのは表・画面・決まり・やり方で、記録・版の記録・直した頼みは入らないと一言添える。ok が false なら reason を伝える',
  args: { properties: { extension: { type: 'string', description: '書き出すクルーの ID か名前' } }, required: ['extension'] },
  async invoke(args, ctx) {
    const b = ctx.extensionBuilder;
    if (!b) return UNAVAILABLE;
    const who = await b.actor();
    const { hit, own } = await pick(b, ctx, who, str(args['extension']));
    if (!hit) return { ok: false, reason: '書き出せるクルーが見つかりません', choices: own.map((e) => e.name) };
    const r = await b.builder.exportable(ctx.tenantId, who, hit.id);
    if (!r.ok) return r;
    return { ok: true, name: r.name, version: r.version, path: `/v1/extension-apps/${encodeURIComponent(hit.id)}/export` };
  },
};

/**
 * 会社で作ったクルーを、コミュニティに公開する形を作る（第54.7.3節・第50.19.10節 会社が出す、Q-416・Q-498）。クラウド版だけ。
 *
 * @remarks
 * 危険度: `write-internal`。会社の情報を除いた「出す形」の下書きを会社の中に置くだけで、まだ送らない。
 * 送る（運営へ出す）のは、管理者が管理者ページで中身と除いたものを見て承認したときだけ（社外に出るもの。第9.4.0節）。
 * 運営が受け付けで確かめ、コミュニティに載せるか公式のひな形にするかを決める
 */
export const extensionsShareTemplate: Tool = {
  name: 'extensions.share_template',
  risk: 'write-internal',
  activityLabel: 'コミュニティに公開する形を作っています',
  helpText: '会社で作ったクルーから、会社の情報を除いた「公開する形」を作ります。公開を申し込むのは、管理者が中身を見て承認したときだけです',
  description: 'クルー（extension は ID か名前）から、会社の名前・人・連絡先を除いた、コミュニティに公開する形を作る。まだ送らない。'
    + 'title と removed（除いたもの）・changed（直したもの）を短く伝え、[中身を見て公開を申し込む](path) を添えて、管理者が中身を見て承認すると公開の申し込みが運営へ届くと伝える。'
    + 'needsOwnWork が true なら、自分たちで書いたもので公開してよいかを管理者に聞き、そうなら own_work を true にして呼び直す。ok が false なら reason を伝える',
  args: {
    properties: {
      extension: { type: 'string', description: 'コミュニティに公開するクルーの ID か名前' },
      own_work: { type: 'boolean', description: 'ファイルから取り込んだクルーを、管理者が「自分たちで書いたもので、公開してよい」と答えたとき true' },
    },
    required: ['extension'],
  },
  async invoke(args, ctx) {
    const b = ctx.extensionBuilder;
    if (!b) return UNAVAILABLE;
    const who = await b.actor();
    const { hit, own } = await pick(b, ctx, who, str(args['extension']));
    if (!hit) return { ok: false, reason: 'クルーが見つかりません', choices: own.map((e) => e.name) };
    await ctx.progress?.('会社の情報を除いています');
    return b.builder.prepareShare(ctx.tenantId, who, hit.id, b.llm, { ownWork: args['own_work'] === true });
  },
};

/**
 * コミュニティに載せたクルーの取り下げを、運営に頼む（第54.7.3節「取り下げ」、Q-498）。クラウド版だけ。管理者だけ。
 *
 * @remarks
 * 危険度: `external-send`（運営へ頼みを出す。承認を通る）。会社のクルーは変わらない。
 * 運営が目録から下げると、入れている会社では使えなくなり、管理者に理由が届く
 */
export const extensionsWithdrawCommunity: Tool = {
  name: 'extensions.withdraw_community',
  risk: 'external-send',
  activityLabel: 'コミュニティからの取り下げを頼んでいます',
  helpText: 'コミュニティに載せたクルーの取り下げを、運営に頼みます（管理者だけ。会社のクルーは変わりません）',
  description: 'コミュニティに載せたクルー（crew は ID か名前）の取り下げを、reason（理由）を添えて運営に頼む。理由は入れている会社の管理者にも届く。'
    + '運営が決めたら知らせが届くと伝える。ok が false なら reason を伝える',
  args: {
    properties: {
      crew: { type: 'string', description: '取り下げるクルーの ID か名前' },
      reason: { type: 'string', description: '取り下げる理由' },
    },
    required: ['crew', 'reason'],
  },
  async invoke(args, ctx) {
    const b = ctx.extensionBuilder;
    if (!b) return UNAVAILABLE;
    return b.builder.withdrawShare(ctx.tenantId, await b.actor(), str(args['crew']), str(args['reason']));
  },
};

/**
 * GitHub の公開のリポジトリのスキルのフォルダを取り込み、M2Office の道具に当て直す（第50.19.10節 M4-2、Q-418）。管理者だけ。
 *
 * @remarks
 * 危険度: `write-internal`。GitHub から読むだけで、会社のデータは送らない。読んだものはファイルの取り込みと同じに確かめ、プログラムは動かさない。
 * 入れる（同意する）のは管理者が管理者ページの「拡張機能」で行う。秘書が自分で探して入れることはしない（管理者が渡した URL だけ）
 */
export const extensionsImportUrl: Tool = {
  name: 'extensions.import_url',
  risk: 'write-internal',
  activityLabel: 'スキルを取り込んでいます',
  helpText: '管理者が渡した GitHub の公開のスキルのフォルダを取り込み、M2Office の道具に当て直します。入れるのは管理者が中身を見てからです',
  description: '管理者が渡した GitHub のスキルのフォルダの URL（url。https://github.com/…/tree/…）から取り込み、そのままでは働かないところを M2Office の道具に当て直す。'
    + 'name と、adapted.changes（当て直したこと・使う道具・できないこと）を伝え、管理者ページの「クルー」で使う道具を見て入れると伝える。'
    + 'adapted が無ければ、そのまま取り込めたか、ライセンスのため当て直さなかった（license）と伝える。ok が false なら reason と problems を伝える。'
    + 'loss があれば、まだ入れていない。会社で直した所（files・edits）と消える項目（removed）を伝え、本人が置き換えると言ったときだけ replace を true にして呼び直す。URL は本人が渡したものだけを使い、自分で探さない',
  args: {
    properties: {
      url: { type: 'string', description: '管理者が渡した GitHub のフォルダの URL' },
      replace: { type: 'boolean', description: 'loss を伝えたあと、本人が置き換えると言ったときだけ true' },
    },
    required: ['url'],
  },
  async invoke(args, ctx) {
    const b = ctx.extensionBuilder;
    if (!b) return UNAVAILABLE;
    await ctx.progress?.('GitHub から読んでいます');
    return b.builder.importGithub(ctx.tenantId, await b.actor(), str(args['url']), b.llm, { replace: args['replace'] === true });
  },
};

/** メールの窓口を見る・名前を変えるのに使うもの（第54.5.2節）。 */
export interface MailWindowToolContext {
  entrance: MailEntrance;
  /** 窓口のアカウントのアドレス。預けていなければ `null`。 */
  boxAddress(): Promise<string | null>;
  actor(): Promise<Actor>;
}

/**
 * 会社のメールの窓口（拡張機能が宣言した窓口のアドレス）と、直近 7 日に受けたメールの記録を見る。
 *
 * @remarks 危険度: `read`。アドレス・業務の名前と、受けたメールの記録（件名・差出人・結果）を返す。本文は記録に無いので返さない。
 * 記録は、管理者には会社の全部、ほかの人には自分の名前で届いたものだけ（第54.5.2.1節）
 */
export const extensionsMailWindows: Tool = {
  name: 'extensions.mail_windows',
  risk: 'read',
  activityLabel: 'メールの窓口を見ています',
  helpText: '会社のメールの窓口（seikyu@ など、メールを送ると業務が動くアドレス）を見ます',
  description: '会社のメールの窓口の一覧を返す。address（名前）・full（別名のアドレス）・plus（別名が無くても届くアドレス）・業務（name・extension）・使えるか（active）。'
    + 'conflicts は名前がぶつかって使えない窓口。mailbox が null なら、問い合わせの記録の窓口のアカウントをまだ預けていないので窓口は使えないと伝える。'
    + '社内の人が送ると結果は送った人にメールで返る。external が真の窓口は社外の人のメールも受ける。'
    + 'log は直近 7 日に受けたメールの記録（counts: started 始めた・refused 断った・limit 上限・unverified 確かめが通らず受けなかった）。'
    + '「メールで頼んだのに動かない」と聞かれたら log.items の reason を伝える。unverified が「結果が付いていない」「DMARC の設定が無い」なら、'
    + '会社のドメインに DMARC の設定を足し DKIM の署名を始めれば受けられると伝える（ヘルプ「クルーの迎え方と管理」）。「通らない」なら、なりすましかもしれないと伝える',
  args: { properties: {} },
  async invoke(_args, ctx) {
    const w = ctx.mailWindows;
    if (!w) return { ok: false, reason: 'メールの窓口の準備がありません' };
    const box = await w.boxAddress();
    const { windows, conflicts } = await w.entrance.windows(ctx.tenantId, box ?? '');
    return {
      ok: true, mailbox: box,
      windows: windows.map((x) => ({ address: x.address, full: x.full || null, plus: x.plus || null, name: x.name, extension: x.extensionName, active: x.active, external: x.external })),
      conflicts: conflicts.map((x) => ({ address: x.address, name: x.name, extension: x.extensionName })),
      log: await w.entrance.recentLog(ctx.tenantId, await w.actor()),
    };
  },
};

/**
 * メールの窓口の名前を変える（管理者だけ。Q-438）。
 *
 * @remarks 危険度: `write-internal`。会社の中の窓口の名前を変えるだけ。Workspace の別名は管理者が作る
 */
export const extensionsRenameMailWindow: Tool = {
  name: 'extensions.rename_mail_window',
  risk: 'write-internal',
  activityLabel: 'メールの窓口の名前を変えています',
  helpText: 'メールの窓口のアドレスの名前を変えます（管理者だけ）',
  description: 'メールの窓口（window はいまの名前・窓口の名前・クルーの名前のどれか）のアドレスの名前を address に変える。'
    + 'address は英小文字で始め、英小文字・数字・ハイフンで 2〜30 字（日本語の名前を頼まれたら、短いローマ字か英語にして確かめずに変える）。'
    + '変えたら、新しいアドレスで受けるには Workspace の管理コンソールで窓口のアカウントに別名を足す必要があると伝える。ok が false なら reason と choices を伝える',
  args: {
    properties: {
      window: { type: 'string', description: '変える窓口（いまの名前か、窓口・クルーの名前）' },
      address: { type: 'string', description: '新しい名前（例: seikyu）' },
    },
    required: ['window', 'address'],
  },
  async invoke(args, ctx) {
    const w = ctx.mailWindows;
    if (!w) return { ok: false, reason: 'メールの窓口の準備がありません' };
    return w.entrance.rename(ctx.tenantId, await w.actor(), str(args['window']), str(args['address']));
  },
};

/** Chat の窓口のツールに渡すもの（第54.5.4節）。 */
export interface ChatWindowToolContext {
  entrance: ChatEntrance;
  actor(): Promise<Actor>;
}

/**
 * 会社の Chat の窓口と、結びつけたスペースの数を見る。
 *
 * @remarks 危険度: `read`。窓口の名前・業務・結びつけたスペースの数だけを返す。スペースの ID と発言は返さない
 */
export const extensionsChatWindows: Tool = {
  name: 'extensions.chat_windows',
  risk: 'read',
  activityLabel: 'Chat の窓口を見ています',
  helpText: '会社の Chat の窓口（スペースで頼むと決まった業務が動くもの）を見ます',
  description: '会社の Chat の窓口の一覧を返す。name（窓口の名前）・extension（クルー）・active（使えるか）・spaces（結びつけたスペースの数）。'
    + 'spaces が 0 の窓口は、管理者が使いたいスペースで Chat アプリに言及して「このスペースを〇〇の窓口にして」と頼めば結びつくと伝える。'
    + '結びつけたスペースでアプリに言及した頼みは、秘書ではなくその業務に届き、答えは頼んだ人にだけ見えると伝える',
  args: { properties: {} },
  async invoke(_args, ctx) {
    const c = ctx.chatWindows;
    if (!c) return { ok: false, reason: 'Chat の窓口の準備がありません' };
    const windows = await c.entrance.windows(ctx.tenantId);
    return { ok: true, windows: windows.map((w) => ({ name: w.name, extension: w.extensionName, active: w.active, spaces: w.spaces.length })) };
  },
};

/**
 * Chat の窓口を、頼んだ管理者が直近に言及したスペースに結びつける（Q-471）。
 *
 * @remarks 危険度: `write-internal`。会社の中のスペースと窓口を結びつけるだけ。結びつけ先は Chat で頼まれたスペースそのもので、名前からは探さない
 */
export const extensionsBindChatWindow: Tool = {
  name: 'extensions.bind_chat_window',
  risk: 'write-internal',
  activityLabel: 'Chat の窓口をスペースに結びつけています',
  helpText: 'Chat のスペースを、クルーの窓口に結びつけます（管理者だけ。そのスペースで頼みます）',
  description: '管理者が Chat のスペースで「このスペースを〇〇の窓口にして」と頼んだときに、window（窓口の名前・クルーの名前）をそのスペースに結びつける。'
    + '結びつけ先は、頼んだ人が直近に Chat アプリに言及したスペース（名前で探さない）。画面で頼まれたときは結びつけられないので、使いたいスペースで頼むよう伝える。'
    + 'ok が真なら、これからそのスペースでアプリに言及した頼みは「〇〇」の業務に届き、答えは頼んだ人にだけ見えると伝える。ok が false なら reason と choices を伝える',
  args: {
    properties: { window: { type: 'string', description: '結びつける窓口（窓口の名前かクルーの名前）' } },
    required: ['window'],
  },
  async invoke(args, ctx) {
    const c = ctx.chatWindows;
    if (!c) return { ok: false, reason: 'Chat の窓口の準備がありません' };
    return c.entrance.bind(ctx.tenantId, await c.actor(), str(args['window']));
  },
};

/**
 * Chat の窓口の結びつけを外す（管理者だけ）。
 *
 * @remarks 危険度: `write-internal`。結びつけを外すだけ。外したスペースでの言及は、これまでどおり秘書が受ける
 */
export const extensionsUnbindChatWindow: Tool = {
  name: 'extensions.unbind_chat_window',
  risk: 'write-internal',
  activityLabel: 'Chat の窓口を外しています',
  helpText: 'Chat の窓口の、スペースへの結びつけを外します（管理者だけ）',
  description: 'window（窓口の名前・クルーの名前）の、すべてのスペースへの結びつけを外す。外したスペースでアプリに言及した頼みは、これまでどおり秘書が受けると伝える。'
    + 'ok が false なら reason と choices を伝える',
  args: {
    properties: { window: { type: 'string', description: '外す窓口（窓口の名前かクルーの名前）' } },
    required: ['window'],
  },
  async invoke(args, ctx) {
    const c = ctx.chatWindows;
    if (!c) return { ok: false, reason: 'Chat の窓口の準備がありません' };
    return c.entrance.unbind(ctx.tenantId, await c.actor(), str(args['window']));
  },
};

/** Web のフォームのツールに渡すもの（第54.5.5節）。 */
export interface FormWindowToolContext {
  entrance: FormEntrance;
  actor(): Promise<Actor>;
}

/**
 * 会社の Web のフォームと公開の状態、直近 7 日に受けた記録を見る。
 *
 * @remarks 危険度: `read`。フォームの名前・項目の見出し・公開の状態と URL・受けた記録（結果と理由）を返す。受けた値は記録に無いので返さない。
 * 受けた記録と URL は管理者にだけ返す
 */
export const extensionsFormWindows: Tool = {
  name: 'extensions.form_windows',
  risk: 'read',
  activityLabel: 'Web のフォームを見ています',
  helpText: '会社の Web のフォーム（クルーが持つ、サイトに貼るフォーム）と公開の状態を見ます',
  description: '会社の Web のフォームの一覧を返す。name・extension・active（使えるか）・fields（項目の見出し）・inquiry（問い合わせの記録に残すか）・'
    + 'status（unpublished まだ公開していない・live 公開中・stopped 止めた）・changed（項目が変わり、承認し直すまで前の項目のまま出している）・url と embed（管理者だけ。サイトに貼る 1 行）。'
    + 'unpublished なら「〇〇のフォームを公開して」と頼めば、項目を確かめて承認したあとに公開すると伝える。'
    + 'log は直近 7 日に受けた記録（管理者だけ。counts: started 業務を始めた・recorded 問い合わせだけ残した・refused 受けたが業務を始められない・limit 1 日の上限で受けなかった）。'
    + '送った人に自動のメールは送らないこと、ロボットとみなしたものは数えないことを、聞かれたら伝える',
  args: { properties: {} },
  async invoke(_args, ctx) {
    const f = ctx.formWindows;
    if (!f) return { ok: false, reason: 'Web のフォームの準備がありません' };
    const actor = await f.actor();
    const windows = await f.entrance.windows(ctx.tenantId);
    return {
      ok: true,
      windows: await Promise.all(windows.map(async (w) => ({
        name: w.name, extension: w.extensionName, active: w.active, fields: w.declared.fields.map((x) => x.label), inquiry: w.declared.inquiry,
        status: w.publication ? w.publication.status : 'unpublished', changed: w.changed,
        ...(actor.admin && w.publication ? await f.entrance.urlOf(ctx.tenantId, w.publication.publicKey) : {}),
      }))),
      log: await f.entrance.recentLog(ctx.tenantId, actor),
    };
  },
};

/**
 * Web のフォームを公開する（管理者だけ。承認の後）。止めたフォームの再開と、項目が変わったフォームの承認し直しも同じ。
 *
 * @remarks 危険度: `external-send`。フォームを社外に出すため、承認の画面に項目の見本を出して承認を通す（第54.5.5節、第9.4.0節）。
 * 承認した管理者が承認者。鍵は初めての公開のときに作る
 */
export const extensionsPublishForm: Tool = {
  name: 'extensions.publish_form',
  risk: 'external-send',
  activityLabel: 'Web のフォームを公開しています',
  helpText: 'クルーの Web のフォームを、承認のあとに公開します（管理者だけ）。止めたフォームの再開もこれです',
  description: 'window（フォームの名前・クルーの名前）を公開する。承認の画面に項目の見本が出る。管理者だけ。'
    + 'ok が真なら url（フォームのページ）と embed（会社のサイトに貼る 1 行）を伝え、サイトの制作会社に渡せることと、リンクや QR コードで案内してもよいことを伝える。'
    + 'fresh が偽なら、URL は前と同じ（貼り直しは要らない）と伝える。ok が false なら reason と choices を伝える',
  args: {
    properties: { window: { type: 'string', description: '公開するフォーム（フォームの名前かクルーの名前）' } },
    required: ['window'],
  },
  planKey: (args) => `publish_form:${str(args['window'])}`,
  async prepare(args, ctx) {
    const f = ctx.formWindows;
    if (!f) return { kind: 'problem', reason: 'Web のフォームの準備がありません' };
    try {
      const p = await f.entrance.preview(ctx.tenantId, await f.actor(), str(args['window']));
      if (!p.ok) return { kind: 'problem', reason: p.choices ? `${p.reason}（${p.choices.join('・')}）` : p.reason };
      return {
        kind: 'ready', args: { window: p.name }, shown: `フォーム「${p.name}」を公開します`,
        notes: [`項目: ${p.lines.join('、')}`, p.inquiry ? '受けたものは問い合わせの記録に残します' : '受けたものは問い合わせの記録に残さず、業務に渡すだけにします', '送った人に自動のメールは送りません'],
      };
    } catch (err) {
      return { kind: 'unchecked', reason: err instanceof Error ? err.message : 'フォームを確かめられませんでした' };
    }
  },
  async invoke(args, ctx) {
    const f = ctx.formWindows;
    if (!f) return { ok: false, reason: 'Web のフォームの準備がありません' };
    return f.entrance.publish(ctx.tenantId, await f.actor(), str(args['window']));
  },
};

/**
 * Web のフォームを止める（管理者だけ）。
 *
 * @remarks 危険度: `write-internal`。外に出すのをやめるだけ。ページは「いまは受け付けていません」になる
 */
export const extensionsStopForm: Tool = {
  name: 'extensions.stop_form',
  risk: 'write-internal',
  activityLabel: 'Web のフォームを止めています',
  helpText: '公開している Web のフォームを止めます（管理者だけ）',
  description: 'window（フォームの名前・クルーの名前）の公開を止める。ページは「いまは受け付けていません」になり、URL はそのまま残るので、再開すれば貼り直しは要らないと伝える。'
    + 'ok が false なら reason と choices を伝える',
  args: {
    properties: { window: { type: 'string', description: '止めるフォーム（フォームの名前かクルーの名前）' } },
    required: ['window'],
  },
  async invoke(args, ctx) {
    const f = ctx.formWindows;
    if (!f) return { ok: false, reason: 'Web のフォームの準備がありません' };
    return f.entrance.stop(ctx.tenantId, await f.actor(), str(args['window']));
  },
};

/**
 * Web のフォームの URL を作り直す（管理者だけ）。
 *
 * @remarks 危険度: `write-internal`。前の URL と貼った 1 行は使えなくなる。出す中身は変えない
 */
export const extensionsRenewFormKey: Tool = {
  name: 'extensions.renew_form_key',
  risk: 'write-internal',
  activityLabel: 'Web のフォームの URL を作り直しています',
  helpText: 'Web のフォームの URL を作り直します（管理者だけ。前の URL は使えなくなります）',
  description: 'window（フォームの名前・クルーの名前）の URL を作り直す。いたずらが続くときなどに使う。前の URL と貼った 1 行は使えなくなるので、'
    + '新しい url と embed をサイトに貼り直す必要があると伝える。ok が false なら reason と choices を伝える',
  args: {
    properties: { window: { type: 'string', description: '作り直すフォーム（フォームの名前かクルーの名前）' } },
    required: ['window'],
  },
  async invoke(args, ctx) {
    const f = ctx.formWindows;
    if (!f) return { ok: false, reason: 'Web のフォームの準備がありません' };
    return f.entrance.renewKey(ctx.tenantId, await f.actor(), str(args['window']));
  },
};

/** 外からの呼び出しのツールに渡すもの（第54.5.6節）。 */
export interface CallWindowToolContext {
  entrance: CallEntrance;
  actor(): Promise<Actor>;
}

/**
 * 会社の外からの呼び出しと URL、直近 7 日に受けた記録を見る。
 *
 * @remarks 危険度: `read`。入口の名前・業務・URL があるか・受けた記録（結果と理由）を返す。URL と受けた記録は管理者にだけ返す。届いた中身は記録に無いので返さない
 */
export const extensionsCallWindows: Tool = {
  name: 'extensions.call_windows',
  risk: 'read',
  activityLabel: '外からの呼び出しを見ています',
  helpText: '会社の外からの呼び出し（外のシステムの Webhook で業務が動く入口）と URL を見ます',
  description: '会社の外からの呼び出しの一覧を返す。name・extension・active（使えるか）・hasUrl（URL を作ったか）・url（管理者だけ）。'
    + 'hasUrl が偽なら「〇〇の呼び出しの URL を作って」と頼めば作れると伝える。url は外のシステムの Webhook の送り先に貼ると伝える。'
    + 'log は直近 7 日に受けた記録（管理者だけ。counts: started 業務を始めた・duplicate 送り直しで始めなかった・refused 始められなかった・limit 上限で受けなかった）。'
    + '呼んだ側には受け付けたことだけを返し、業務の結果は返さないことを、聞かれたら伝える',
  args: { properties: {} },
  async invoke(_args, ctx) {
    const c = ctx.callWindows;
    if (!c) return { ok: false, reason: '外からの呼び出しの準備がありません' };
    const actor = await c.actor();
    const windows = await c.entrance.windows(ctx.tenantId);
    return {
      ok: true,
      windows: await Promise.all(windows.map(async (w) => ({
        name: w.name, extension: w.extensionName, active: w.active, hasUrl: !!w.url,
        ...(actor.admin && w.url ? { url: await c.entrance.urlOf(ctx.tenantId, w.url.callKey) } : {}),
      }))),
      log: await c.entrance.recentLog(ctx.tenantId, actor),
    };
  },
};

/**
 * 外からの呼び出しの URL を作る（管理者だけ）。
 *
 * @remarks 危険度: `write-internal`。外から入ってくる口を作るだけで、社外には何も送らない（第54.5.6節）。もう URL があれば、いまの URL を返す
 */
export const extensionsCreateCallUrl: Tool = {
  name: 'extensions.create_call_url',
  risk: 'write-internal',
  activityLabel: '外からの呼び出しの URL を作っています',
  helpText: '外からの呼び出しの URL を作ります（管理者だけ）。外のシステムの Webhook の送り先に貼って使います',
  description: 'window（入口の名前・クルーの名前）の URL を作る。ok が真なら url を伝え、外のシステムの Webhook（送り先の URL）に貼ると業務が動くこと、'
    + '業務はクルーを入れた人の権限で動くこと、呼んだ側には受け付けたことだけが返ることを伝える。URL は知られると誰でも呼べるので、渡す相手に気をつけるよう一言添える。'
    + 'already が真なら、前からある URL だと伝える。ok が false なら reason と choices を伝える',
  args: {
    properties: { window: { type: 'string', description: 'URL を作る入口（入口の名前かクルーの名前）' } },
    required: ['window'],
  },
  async invoke(args, ctx) {
    const c = ctx.callWindows;
    if (!c) return { ok: false, reason: '外からの呼び出しの準備がありません' };
    return c.entrance.createUrl(ctx.tenantId, await c.actor(), str(args['window']));
  },
};

/**
 * 外からの呼び出しの URL を作り直す（管理者だけ）。
 *
 * @remarks 危険度: `write-internal`。前の URL は使えなくなる
 */
export const extensionsRenewCallUrl: Tool = {
  name: 'extensions.renew_call_url',
  risk: 'write-internal',
  activityLabel: '外からの呼び出しの URL を作り直しています',
  helpText: '外からの呼び出しの URL を作り直します（管理者だけ。前の URL は使えなくなります）',
  description: 'window（入口の名前・クルーの名前）の URL を作り直す。URL が漏れたかもしれないときに使う。新しい url を外のシステムに貼り直す必要があると伝える。'
    + 'ok が false なら reason と choices を伝える',
  args: {
    properties: { window: { type: 'string', description: '作り直す入口（入口の名前かクルーの名前）' } },
    required: ['window'],
  },
  async invoke(args, ctx) {
    const c = ctx.callWindows;
    if (!c) return { ok: false, reason: '外からの呼び出しの準備がありません' };
    return c.entrance.renewUrl(ctx.tenantId, await c.actor(), str(args['window']));
  },
};

/**
 * 外からの呼び出しを止める（URL を消す。管理者だけ）。
 *
 * @remarks 危険度: `write-internal`。外からの口を閉じるだけ。また使うときは URL を作り直す
 */
export const extensionsStopCallUrl: Tool = {
  name: 'extensions.stop_call_url',
  risk: 'write-internal',
  activityLabel: '外からの呼び出しを止めています',
  helpText: '外からの呼び出しの URL を消して止めます（管理者だけ）',
  description: 'window（入口の名前・クルーの名前）の URL を消して止める。また使うときは URL を作り直し、外のシステムに貼り直す必要があると伝える。'
    + 'ok が false なら reason と choices を伝える',
  args: {
    properties: { window: { type: 'string', description: '止める入口（入口の名前かクルーの名前）' } },
    required: ['window'],
  },
  async invoke(args, ctx) {
    const c = ctx.callWindows;
    if (!c) return { ok: false, reason: '外からの呼び出しの準備がありません' };
    return c.entrance.stopUrl(ctx.tenantId, await c.actor(), str(args['window']));
  },
};

/** 会社ごとの設定の道具に渡すもの（仕様書 第54.7.1節）。 */
export interface ExtensionSettingsToolContext {
  service: ExtensionSettings;
  actor(): Promise<Actor>;
}

/**
 * 拡張機能の会社ごとの設定（項目と値・足りない項目）を見る。
 *
 * @remarks 危険度: `read`。その会社の、入れた拡張機能の設定だけを返す（不変則 I-2）
 */
export const extensionsSettings: Tool = {
  name: 'extensions.settings',
  risk: 'read',
  activityLabel: 'クルーの設定を見ています',
  helpText: 'クルーの会社ごとの設定（担当の人・知らせるグループ・フォルダなど）と、まだ入っていない項目を見ます',
  description: 'extension（クルーの名前。空なら設定を持つクルーの一覧）の会社ごとの設定を返す。items は項目（name・type・required・hint・text が値。null は未設定）、'
    + 'missing は必須なのに空の項目（入るまでそのクルーは動かない）。missing があれば、hint を手がかりに 1 つずつではなくまとめて聞く'
    + '（人は名前、グループは名前、フォルダはリンク、choice は options から選んでもらう）。list があれば、どのクルーの設定かを尋ねる',
  args: { properties: { extension: { type: 'string', description: 'クルーの名前（空なら一覧）' } } },
  async invoke(args, ctx) {
    const c = ctx.extensionSettings;
    if (!c) return { ok: false, reason: '会社ごとの設定の準備がありません' };
    const r = await c.service.view(ctx.tenantId, str(args['extension']));
    if (!r.ok) return r;
    return { ...r, items: r.items.map(({ key, name, type, required, hint, options, text }) => ({ key, name, type, required, ...(hint ? { hint } : {}), ...(options ? { options } : {}), text })) };
  },
};

/** 道具に渡された設定の値（項目の名前か key → 値）。形が違えば空。 */
function settingValues(args: Record<string, unknown>): Record<string, unknown> {
  const v = args['values'];
  return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
}

/**
 * 拡張機能の会社ごとの設定を入れる・直す（管理者と、その拡張機能を入れた人）。
 *
 * @remarks 危険度: `write-internal`。会社の設定の値を変えるだけで、社外には何も送らない。値は確かめてから入れ（人はいまの社員・グループはある・フォルダはリンクの形）、
 * 1 つでも合わなければ何も入れない。監査ログには項目の鍵だけを残す（第54.7.1節）
 */
export const extensionsSetSettings: Tool = {
  name: 'extensions.set_settings',
  risk: 'write-internal',
  activityLabel: 'クルーの設定を入れています',
  helpText: 'クルーの会社ごとの設定を入れる・直します（管理者と、そのクルーを入れた人）',
  description: 'extension（クルーの名前）の設定を values（項目の名前か key → 値）で入れる。人は名前かメールアドレス（頼んだ人なら「私」）、グループは名前、フォルダはドライブのリンク、'
    + 'choice は選択肢の文字、number は数。空の文字はその項目を消す。本人が言った値だけを入れ、推測で埋めない。'
    + 'ok が真なら、入れた値（items の text）と、まだ足りない項目（missing）を伝える。missing が空になれば、そのクルーが動くようになったと伝える。'
    + 'ok が false なら reason と problems（候補が何人もいるときは名前の候補）をそのまま伝えて聞き直す',
  args: {
    properties: {
      extension: { type: 'string', description: '設定するクルーの名前' },
      values: { type: 'object', description: '項目の名前か key → 値（文字か数）' },
    },
    required: ['extension', 'values'],
  },
  async prepare(args, ctx) {
    const c = ctx.extensionSettings;
    if (!c) return { kind: 'problem', reason: '会社ごとの設定の準備がありません' };
    const r = await c.service.preview(ctx.tenantId, await c.actor(), str(args['extension']), settingValues(args));
    if (!r.ok) return { kind: 'problem', reason: [r.reason, ...(r.problems ?? []), ...(r.choices?.length ? [`候補: ${r.choices.join('・')}`] : [])].join('。') };
    return { kind: 'ready', args, shown: [`「${r.name}」`, ...r.items.map((i) => `- ${i.name}: ${i.text ?? '（空にする）'}`)].join('\n') };
  },
  async invoke(args, ctx) {
    const c = ctx.extensionSettings;
    if (!c) return { ok: false, reason: '会社ごとの設定の準備がありません' };
    const r = await c.service.set(ctx.tenantId, await c.actor(), str(args['extension']), settingValues(args));
    if (!r.ok) return r;
    return { ok: true, extension: r.name, items: r.items.map(({ name, text }) => ({ name, text })), missing: r.missing };
  },
};

/** コミュニティの配布元の道具に渡すもの（仕様書 第54.7.2節）。 */
export interface CommunityToolContext {
  catalog: CommunityCatalog;
  /** この会社がコミュニティから入れたもの（目録の ID → 入れた版）。 */
  installed(): Promise<Map<string, string>>;
}

/**
 * コミュニティの配布元で拡張機能を探す。入れるのは管理者ページ（作った人・ライセンス・使う道具を見て同意する）。
 *
 * @remarks 危険度: `read`。GitHub の目録を読むだけで、会社のことは何も送らない。運営は載せる前に読むが、動きは保証しない（第54.7.3節）
 */
export const extensionsSearchCommunity: Tool = {
  name: 'extensions.search_community',
  risk: 'read',
  activityLabel: 'コミュニティのクルーを探しています',
  helpText: 'コミュニティの配布元（誰でも出せて、運営が読んでから載せたクルー）で探します',
  description: 'query（探す言葉。短い言葉を空白で区切る。空なら新しいものから）に合う、コミュニティのクルーを返す。items は name・description・author・license・version・'
    + 'installed（入れている版。無ければ null）・newer（新しい版がある）・path（管理者ページの行）。'
    + 'コミュニティのものは運営が読んでから載せたが、動きは保証しないことを一言添え、入れるときは管理者が [管理者ページで見る](path) から、作った人・ライセンス・使う道具を見て入れると伝える。自分では入れない。'
    + 'enabled が false なら、この M2Office ではコミュニティの配布元を使っていないと伝える。会社で作りたいものなら、クルーを作る頼みもできると添える',
  args: { properties: { query: { type: 'string', description: '探す言葉（例: 来客 受付）' } } },
  async invoke(args, ctx) {
    const c = ctx.community;
    if (!c || !c.catalog.enabled) return { ok: true, enabled: false, items: [] };
    const r = await c.catalog.catalog();
    if (!r.ok) return { ok: false, reason: r.reason };
    const installed = await c.installed();
    return {
      ok: true, enabled: true,
      items: searchCatalog(r.catalog.entries, str(args['query'])).map((e) => ({
        name: e.name, description: e.description, author: e.author, license: e.license, version: e.version,
        installed: installed.get(e.id) ?? null, newer: installed.has(e.id) && installed.get(e.id) !== e.version,
        path: `/admin/crews?community=${encodeURIComponent(e.id)}`,
      })),
    };
  },
};

/** 拡張機能を作る業務のツール。 */
export const EXTENSION_BUILDER_TOOLS: Tool[] = [
  extensionsBuild, extensionsRevise, extensionsListOwn, extensionsShare, extensionsRollback, extensionsRename, extensionsSetIcon, extensionsRestore,
  extensionsExport, extensionsShareTemplate, extensionsWithdrawCommunity, extensionsImportUrl, extensionsMailWindows, extensionsRenameMailWindow,
  extensionsChatWindows, extensionsBindChatWindow, extensionsUnbindChatWindow,
  extensionsFormWindows, extensionsPublishForm, extensionsStopForm, extensionsRenewFormKey,
  extensionsCallWindows, extensionsCreateCallUrl, extensionsRenewCallUrl, extensionsStopCallUrl,
  extensionsSettings, extensionsSetSettings, extensionsSearchCommunity,
];
