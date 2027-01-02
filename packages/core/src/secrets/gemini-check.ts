/**
 * @file Gemini の鍵の貼り間違いの確かめと、接続の確認（文章と音声）。管理者ページの「接続の確認」とマスター管理画面の「AI」から呼ぶ。
 *
 * 文章はモデルを 1 回だけ呼ぶ。音声は Gemini Live の WebSocket を開き、setupComplete が来たら閉じる
 * （AI Radio の `server/lib/live-client.js` の接続先と setup の形を引き継ぐ）。
 * 鍵は URL に付けてサーバーから直接つなぐ。ブラウザには渡さない。
 *
 * @see 仕様書 第14.3.3節「Gemini」
 */

const BASE = 'https://generativelanguage.googleapis.com/v1beta';
const LIVE_URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

export type CheckResult = { ok: true; ms: number } | { ok: false; ms: number; error: string };

/**
 * 鍵の貼り間違いを見つけ、利用者に見せる言葉を返す。おかしくなければ `null`。
 *
 * @remarks 鍵の**形**は見ない。Google は形を変えることがあり（2026-05-28 からの鍵は `AQ.` で始まり「.」を含む）、
 * 決まった字だけを許すと正しい鍵を断ってしまう。使えるかどうかは、実際に問い合わせて確かめる。
 * 同じ鍵を続けて何度も貼ると、つながった長い値になるため、繰り返しだけは断る。
 */
export function geminiKeyProblem(key: string): string | null {
  for (let unit = 8; unit * 2 <= key.length && key.length <= 4000; unit += 1) {
    if (key.length % unit === 0 && key.slice(unit) === key.slice(0, -unit)) return `同じ鍵が ${key.length / unit} 回つながっています。鍵を 1 回だけ貼り直してください`;
  }
  if (/\s/.test(key)) return '鍵の途中に空白か改行が混じっています。もう一度コピーして貼ってください';
  if (key.length < 20 || key.length > 200) return `Gemini の鍵の長さではありません（${key.length} 字）。Google AI Studio で鍵の全体をコピーして貼ってください`;
  return null;
}

/** Google の返した断りの理由を、利用者が次に何をすればよいか分かる言葉にする。知らない理由はそのまま返す。 */
function refusalText(message: string): string {
  if (/API key not valid|API_KEY_INVALID/i.test(message)) {
    return 'Google がこの鍵を認めませんでした。鍵の全体が 1 回だけ入っているかを確かめてください。出したばかりの鍵は、1 分ほど待つと使えます';
  }
  if (/API key expired/i.test(message)) return 'この鍵は期限が切れています。Google AI Studio で新しい鍵を出してください';
  return message;
}

/** 文章のモデルを 1 回呼んで確かめる。 */
export async function checkGeminiText(apiKey: string, model: string, base = BASE): Promise<CheckResult> {
  const started = Date.now();
  try {
    const res = await fetch(`${base}/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: '「はい」とだけ答えてください。' }] }], generationConfig: { maxOutputTokens: 8 } }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      if (res.status === 402) return { ok: false, ms: Date.now() - started, error: 'この鍵の前払いの残高がなくなっています。Google AI Studio で残高を足してください' };
      const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      return { ok: false, ms: Date.now() - started, error: json.error?.message ? refusalText(json.error.message) : `HTTP ${res.status}` };
    }
    return { ok: true, ms: Date.now() - started };
  } catch (err) {
    return { ok: false, ms: Date.now() - started, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Gemini Live の接続を開き、準備ができたら閉じる。 */
export function checkGeminiLive(apiKey: string, model: string, url = LIVE_URL, timeoutMs = 15_000): Promise<CheckResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    let done = false;
    const finish = (r: CheckResult, ws?: WebSocket) => {
      if (done) return;
      done = true;
      try { ws?.close(); } catch { /* 閉じられなくても結果は返す */ }
      resolve(r);
    };
    let ws: WebSocket;
    try {
      ws = new WebSocket(`${url}?key=${encodeURIComponent(apiKey)}`);
    } catch (err) {
      finish({ ok: false, ms: 0, error: err instanceof Error ? err.message : String(err) });
      return;
    }
    const timer = setTimeout(() => finish({ ok: false, ms: Date.now() - started, error: '時間内に応答がありませんでした' }, ws), timeoutMs);
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({ setup: { model: model.startsWith('models/') ? model : `models/${model}`, generationConfig: { responseModalities: ['AUDIO'] } } }));
    });
    ws.addEventListener('message', async (ev) => {
      const text = typeof ev.data === 'string' ? ev.data : await new Blob([ev.data as ArrayBuffer]).text();
      if (text.includes('setupComplete')) {
        clearTimeout(timer);
        finish({ ok: true, ms: Date.now() - started }, ws);
      }
    });
    ws.addEventListener('close', (ev) => {
      clearTimeout(timer);
      finish({ ok: false, ms: Date.now() - started, error: ev.reason ? refusalText(ev.reason) : `接続が閉じられました（${ev.code}）` });
    });
    ws.addEventListener('error', () => {
      clearTimeout(timer);
      finish({ ok: false, ms: Date.now() - started, error: '接続できませんでした' }, ws);
    });
  });
}
