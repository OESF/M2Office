/**
 * @file Google が、行う前に本人の確かめを求めたことを伝える例外（仕様書 第14.3.6.6節）。
 */

import { ConnectorUnavailableError } from '../../connectors/types.js';
import type { GoogleMcpProduct } from './products.js';
import type { DoneGoogleCall } from './scope.js';

/** 選べる答え 1 つ。`label` は Google の言葉のまま。 */
export interface GoogleQuestionChoice {
  value: string;
  label: string;
}

/** Google の問い。 */
export interface GoogleQuestion {
  product: GoogleMcpProduct;
  tool: string;
  /** 問いの文（「…を許可しますか？」）。 */
  title: string;
  /** 行うことの中身（Markdown）。 */
  message: string;
  choices: GoogleQuestionChoice[];
  /** 続きのしるし。中身は読まず、そのまま返す。 */
  requestState: string;
  /** 道具と引数のしるし。 */
  hash: string;
  /** 同じ操作の中で、ここまでに済ませた呼び出し（書いたものと、その元になった読み取り）。 */
  done: DoneGoogleCall[];
}

/**
 * Google の問いで止まった。
 *
 * @remarks
 * 実行エンジンは、書く操作でこれを受けたら実行を待ちにして本人に問いを出す。それ以外の場所では、ただの断りとして扱われる
 * （{@link ConnectorUnavailableError} の 1 つ）。**文に、予定やメールの中身を入れない**（中身は `question` だけが持つ）。
 */
export class GoogleQuestionError extends ConnectorUnavailableError {
  constructor(readonly question: GoogleQuestion, write: boolean) {
    super('needs-answer', write
      ? 'この操作は、行う前に Google があなたの確かめを求めています。ここからは答えられないため、行いませんでした'
      : '会社の Google の設定が、社外の人からのデータを読む前に確かめることになっているため、読めませんでした。管理者に、Google の管理コンソールの「AI とエージェント」の設定を見直すよう伝えてください');
    this.name = 'GoogleQuestionError';
  }
}

/**
 * 失敗を受け流して、代わりの値で続ける。**Google の問いだけは受け流さない**（本人に届かなくなり、できたように見えるため）。
 *
 * @example `await connector.slides.fileState(p, id).catch(unlessAsked(null))`
 */
export function unlessAsked<T>(value: T): (err: unknown) => T {
  return (err) => {
    if (err instanceof GoogleQuestionError) throw err;
    return value;
  };
}
