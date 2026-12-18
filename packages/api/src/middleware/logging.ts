/**
 * @file API の要求ごとのログと、想定外のエラーの共通処理。
 *
 * 要求ごとに ID を振り、応答の `X-Request-Id` と同じ値でログに残す。
 * 利用者から「エラーになった」と言われたとき、この ID でログを引けるようにするため。
 * 要求の本文と URL の問い合わせ文字列は記録しない（開発規約 第7.5節）。
 *
 * @see 開発規約 第7章 ログ
 */

import { randomUUID } from 'node:crypto';
import type { Context, Next } from 'hono';
import { AiLimitError, DEMO_RESTRICTED_MESSAGE, demoRestrictionOf, type Logger } from '@m2office/core';
import type { AppEnv } from './tenant.js';

/** 要求の ID として受け付ける形。外から渡された値をそのまま信じず、形を確かめる。 */
const REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;

/**
 * 画面が数秒ごとに読み直す口（お知らせ・承認・実行・業務の一覧・秘書の調べもの）。画面の記録（デバッグモード）と同じ扱いにする。
 * 成功して速く返ったものは 1 件ごとには書かない（記録が読み直しで埋まり、ほかの出来事が見えなくなるため）。
 */
const POLLED = /^\/v1\/(notifications|approvals|jobs|agents|secretary\/lookups)$|^\/v1\/secretary\/lookups\/claim$/;

/** これより遅い読み直しは書く（遅さに気づけるように）。 */
const SLOW_MS = 1_000;

/**
 * 読み直しの要求を書かないか。
 *
 * @param logPolls 環境変数 `LOG_POLLS=true` のときは、読み直しも書く（調べるとき）
 */
export function quietPoll(method: string, path: string, status: number, ms: number, logPolls: boolean): boolean {
  return !logPolls && method === 'GET' && status < 400 && ms < SLOW_MS && POLLED.test(path);
}

/**
 * 要求ごとに 1 行のログを書くミドルウェア。
 *
 * @remarks
 * レベルは状態コードで決める。500 以上は `error`、それ以外は `info`。
 * 生存確認（`/health`）は量が多く調査に要らないため `debug` とする。
 * 画面が数秒ごとに読み直す要求は、成功して 1 秒より速く返ったものを書かない（{@link quietPoll}。`LOG_POLLS=true` で書く）。
 */
export function requestLogger(log: Logger, logPolls = process.env['LOG_POLLS'] === 'true') {
  return async (c: Context<AppEnv>, next: Next) => {
    const given = c.req.header('x-request-id');
    const requestId = given && REQUEST_ID.test(given) ? given : randomUUID();
    c.set('requestId', requestId);
    c.set('log', log.child({ requestId }));
    c.header('X-Request-Id', requestId);

    const startedAt = Date.now();
    await next();

    const status = c.res.status;
    const ctx = c.get('ctx');
    const fields = {
      requestId,
      method: c.req.method,
      path: logPath(c.req.path), // 問い合わせ文字列は含めない。受け口の鍵は伏せる
      status,
      ms: Date.now() - startedAt,
      tenantId: ctx?.tenant.id ?? c.get('tenant')?.id,
      userId: ctx?.user.id,
    };
    if (quietPoll(c.req.method, c.req.path, status, fields.ms, logPolls)) return;
    if (c.req.path === '/health') log.debug('要求', fields);
    else if (status >= 500) log.error('要求', fields);
    else log.info('要求', fields);
  };
}

/**
 * 記録に残す要求のパス。道の中の鍵は伏せる（受け口（予約・サイネージ・LINE）、会員証、受付の QR、配信の停止、公開のページ。
 * 仕様書 第31.8.2節・第29.13.1節。会員証などの鍵が記録から漏れると、本人だけが開くページを他人が開ける。2026-10-12 の点検）。
 *
 * @example logPath('/v1/hooks/inventory/abc…') // → '/v1/hooks/inventory/***'
 * @example logPath('/v1/member-card/abc…/qr.svg') // → '/v1/member-card/***' + '/qr.svg'
 */
export function logPath(path: string): string {
  return path.replace(/^(\/v1\/(?:hooks\/[a-z-]+|member-card|reception-invite|unsubscribe|public\/inventory|public\/columns))\/[^/]+/, '$1/***');
}

/**
 * 想定外のエラーを記録し、利用者には中身を見せずに 500 を返す。
 *
 * @remarks
 * 例外のメッセージには内部の事情が含まれうるため、応答には出さない。
 * 代わりに要求の ID を返し、問い合わせのときにログと突き合わせられるようにする。
 */
export function onUnexpectedError(log: Logger) {
  return (err: Error, c: Context<AppEnv>) => {
    const requestId = c.get('requestId');
    // 本文が JSON として読めないのは利用者側の誤りであり、error にしない（開発規約 第7.2節）
    if (err instanceof SyntaxError) {
      return c.json({ error: '要求の形式が正しくありません（JSON として読めません）', requestId }, 400);
    }
    // AI の利用の上限に当たった（仕様書 第6.6.2節・第21.2.3節）。想定外のエラーではない
    if (err instanceof AiLimitError) return c.json({ error: err.message, requestId }, 429);
    // 体験版で止めている操作（データベースの仕掛けが断った。第23.3.2節）。想定外のエラーではない
    const demo = demoRestrictionOf(err);
    if (demo) return c.json({ error: DEMO_RESTRICTED_MESSAGE[demo], demo: true, requestId }, 403);
    (c.get('log') ?? log).error('想定外のエラー', { requestId, method: c.req.method, path: logPath(c.req.path), err });
    return c.json({ error: '内部エラーが発生しました。時間をおいて、もう一度お試しください。', requestId }, 500);
  };
}
