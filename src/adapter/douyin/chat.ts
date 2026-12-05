import type {Env} from '../../types/env.js';

const TTL_SECONDS = 7 * 24 * 60 * 60;

function messageKey(messageId: string): string {
    return `douyin:chat:msg:${messageId}`;
}

function peerKey(senderId: string): string {
    return `douyin:chat:peer:${senderId}`;
}

/** 记下这条消息属于哪个会话，回复时脑子不会把会话 id 带回来。 */
export async function rememberDouyinChat(
    env: Env,
    input: { messageId: string; senderId: string; chatId: string; source: string },
): Promise<void> {
    const chatId = input.chatId.trim();
    if (!chatId.includes(':')) return;
    const writes: Promise<unknown>[] = [];
    const messageId = input.messageId.trim();
    const senderId = input.senderId.trim();
    if (messageId) {
        writes.push(env.XBOT_KV.put(messageKey(messageId), chatId, { expirationTtl: TTL_SECONDS }));
    }
    if (input.source === 'private' && senderId) {
        writes.push(env.XBOT_KV.put(peerKey(senderId), chatId, { expirationTtl: TTL_SECONDS }));
    }
    await Promise.all(writes);
}

/** 抖音会话 id 一定带冒号。脑子回的是对方用户号时，换成记下来的会话。 */
export async function resolveDouyinChatId(
    env: Env,
    input: { chatId: string; messageId: string; senderId: string },
): Promise<string> {
    if (input.chatId.includes(':')) return input.chatId;
    const messageId = input.messageId.trim();
    if (messageId) {
        const byMessage = (await env.XBOT_KV.get(messageKey(messageId)))?.trim();
        if (byMessage) return byMessage;
    }
    const senderId = input.senderId.trim();
    if (senderId) {
        const byPeer = (await env.XBOT_KV.get(peerKey(senderId)))?.trim();
        if (byPeer) return byPeer;
    }
    return input.chatId;
}
