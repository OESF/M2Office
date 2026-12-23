/**
 * @file Chat の MCP 版の接続口（仕様書 第14.3.6.5節、ADR-0199）。
 *
 * 投稿先の見つけ方は REST 版と同じ（`chat.ts`）。違うのは、**社外の人が入れるスペースかを Google が返さない**こと。
 * 分からないものは社外とみなす（仕様書 第9.4.0節）ため、AI からの投稿はいつも M2Office の承認を通る。
 */

import { GoogleMcpToolError, type GoogleMcpClient } from '../../google/agent/client.js';
import type { ChatConnector, ChatSpaceMembers, ConnectorPrincipal } from '../types.js';
import { cutChatText, pickSpace, spaceIdOf } from './chat.js';

/** スペースの一覧の続きを読む頁の上限（1 頁 1,000 件）。 */
const SPACE_PAGES = 5;
/** メンバーの続きを読む頁の上限（1 頁 50 人。Google の決まり）。超えるスペースは、数えられないものとして扱う。 */
const MEMBER_PAGES = 20;

interface McpConversation { conversationId?: string; displayName?: string }
interface McpMembership { member?: { email?: string; userType?: string } }

/**
 * 本文を、道具が求める Markdown にする。見出しは太字にする（Chat は見出しを持たない）。
 *
 * @remarks 道具は `<chat-user …>` などの印を、人への呼びかけとして扱う。本文にまぎれた印で知らせが飛ばないよう、印にならない形にする（不変則 I-6）
 */
export function toChatMarkdown(text: string): string {
  const lines = text.replaceAll('\r\n', '\n').split('\n').map((line) => {
    const mark = /^#{1,6}[ \t]/.exec(line);
    if (!mark) return line;
    const title = line.slice(mark[0].length).replaceAll('**', '').trim();
    return title ? `**${title}**` : '';
  });
  return cutChatText(lines.join('\n').replace(/<(?=\/?chat-)/gi, '＜').trim());
}

/**
 * Chat の接続口。
 *
 * @param domainOf 会社の Google Workspace のドメイン。分からなければ `null`（社外の人の数は「分からない」になる）
 */
export function mcpChat(client: GoogleMcpClient, domainOf: (tenantId: string) => Promise<string | null>): Omit<ChatConnector, 'setupAppDm'> {
  const named = async (p: ConnectorPrincipal) => {
    const out: { name: string; displayName: string }[] = [];
    let pageToken = '';
    for (let i = 0; i < SPACE_PAGES; i++) {
      // 名前も人も渡さなければ、本人が入っている名前つきのスペースだけが返る
      const res = await client.call(p, 'chat', 'search_conversations', { pageSize: 1000, ...(pageToken ? { pageToken } : {}) });
      for (const c of (res['conversations'] ?? []) as McpConversation[]) if (c.conversationId && c.displayName) out.push({ name: c.conversationId, displayName: c.displayName });
      pageToken = String(res['nextPageToken'] ?? '');
      if (!pageToken) break;
    }
    return out;
  };
  const memberships = async (p: ConnectorPrincipal, space: string, pageToken = '') => {
    const res = await client.call(p, 'chat', 'list_memberships', { conversationId: space, pageSize: 50, membershipFilter: 'JOINED_ONLY', ...(pageToken ? { pageToken } : {}) });
    return { items: (res['memberships'] ?? []) as McpMembership[], next: String(res['nextPageToken'] ?? '') };
  };
  const findSpace: ChatConnector['findSpace'] = async (p, input) => {
    const direct = spaceIdOf(input);
    if (!direct && !input.trim()) return { reason: '投稿先のチャットのスペースが指定されていません' };
    const spaces = await named(p);
    if (!direct) {
      const hit = pickSpace(input, spaces);
      return 'reason' in hit ? hit : { ...hit, external: null };
    }
    const hit = spaces.find((s) => s.name === direct);
    if (hit) return { space: direct, displayName: hit.displayName, external: null };
    try {
      // 1 対 1 などの名前の無い会話。本人が見られるかだけを確かめる
      await memberships(p, direct);
      return { space: direct, displayName: null, external: null };
    } catch (err) {
      if (!(err instanceof GoogleMcpToolError)) throw err;
      return { reason: 'リンクのチャットのスペースを見られません。リンクと、あなたがそのスペースに入っているかを確かめてください' };
    }
  };

  return {
    findSpace,
    listSpaces: async (p) => (await named(p)).map((s) => ({ space: s.name, displayName: s.displayName, external: null })),
    members: async (p, space, emails): Promise<ChatSpaceMembers | null> => {
      const humans: (string | null)[] = [];
      let pageToken = '';
      try {
        for (let i = 0; i < MEMBER_PAGES; i++) {
          const { items, next } = await memberships(p, space, pageToken);
          for (const m of items) if (m.member && m.member.userType !== 'APP') humans.push(m.member.email?.trim().toLowerCase() || null);
          pageToken = next;
          if (!pageToken) break;
        }
      } catch (err) {
        if (err instanceof GoogleMcpToolError) return null;
        throw err;
      }
      // 数え切れなければ、途中までの数を全員の数のように見せない
      if (pageToken) return null;
      const asked = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))].slice(0, 50);
      const inside = new Set(humans);
      const missing = asked.filter((e) => !inside.has(e));
      // アドレスの分からないメンバーがいれば、いない人とは言い切れない
      const sure = !inside.has(null);
      const domain = (await domainOf(p.tenantId))?.toLowerCase() ?? null;
      return {
        humans: humans.length, googleGroups: null,
        external: domain ? humans.filter((e) => !e?.endsWith(`@${domain}`)).length : null,
        present: asked.filter((e) => inside.has(e)), absent: sure ? missing : [], unknown: sure ? [] : missing,
      };
    },
    post: async (p, msg) => {
      let space = spaceIdOf(msg.space);
      if (!space) {
        const found = await findSpace(p, msg.space);
        if ('reason' in found) throw new Error(found.reason);
        space = found.space;
      }
      const res = await client.call(p, 'chat', 'send_message', { conversationId: space, messageText: toChatMarkdown(msg.text) });
      return { messageId: String((res['message'] as { messageId?: string } | undefined)?.messageId ?? '') };
    },
  };
}
