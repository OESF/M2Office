/**
 * @file 読み上げの AI に渡す、読み方と文を整える（仕様書 第64.9節・第32.18.6節）。画像と動画の作成と、コラムのナレーション付きスライドで使う。
 */

/**
 * 読み上げの AI に渡す読み方。どの場面でも同じ人の声に聞こえるよう、全体の調子を先に置き、場面の読み方を続ける。
 *
 * @remarks 場面の読み方が無いとき（推論が書かなかったとき）でも、棒読みにならないよう全体の調子は必ず渡す
 * @param role だれとして読むか（「日本語のテレビ CM のプロのナレーター」）
 * @param mood 全体の調子（「明るく元気に、テンポよく」）
 * @param delivery その場面の読み方
 */
export const voiceStyle = (role: string, mood: string, delivery: string | undefined) =>
  `${role}として、${mood}、抑揚をつけて自然に読む。${delivery ?? ''}`;

/** 読み上げる文。山括弧と縦棒は、笑い声や間の合図として読まれるので外す。 */
export const spokenText = (text: string) => text.replace(/[<>|]/g, ' ').trim();
