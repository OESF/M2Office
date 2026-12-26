/**
 * @file 人を渡すところに「私」「自分」と書かれたとき、頼んだ人のことだと見分ける。
 *
 * 業務の推論には、頼んだ人の名前を渡していない。「担当は私」と頼まれると、道具に「私」がそのまま届く。
 */

const SELF = /^(私|わたし|わたくし|僕|ぼく|俺|おれ|自分|本人)$/;

/** 頼んだ人自身を指す言葉か。 */
export function isSelfWord(v: string): boolean {
  return SELF.test(v.trim());
}
