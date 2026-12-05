import type {Env} from '../../types/env.js';
import type {IncomingMessage} from '../../core/message.js';
import type {ReplyMessage} from '../../core/reply.js';
import {recordOutboundChatMessage} from '../../core/chat-log/index.js';
import {logger} from '../../utils/logger.js';
import type {SendReceipt} from '../types.js';
import {resolveDouyinChatId} from './chat.js';
import {signBody} from './sign.js';

type SendPayload =
    | {chatId: string; type: 'text'; text: string}
    | {chatId: string; type: 'image'; url: string}
    | {chatId: string; type: 'video'; url: string}
    | {chatId: string; type: 'file'; url: string; name?: string}
    | {chatId: string; type: 'emoji'; emoji: string}
    | {chatId: string; type: 'link'; url: string; title?: string; desc?: string; thumbUrl?: string};

function sidecarBase(env: Env): string {
    return env.DOUYIN_API_BASE_URL?.trim().replace(/\/+$/, '') ?? '';
}

function toPayload(reply: ReplyMessage, chatId: string): SendPayload | null {
    const directed = reply.to?.trim() ?? '';
    const target = directed.includes(':') ? directed : chatId;
    switch (reply.type) {
        case 'text': {
            const text = reply.content.trim();
            return text ? {chatId: target, type: 'text', text} : null;
        }
        case 'image':
            return {chatId: target, type: 'image', url: reply.url};
        case 'video':
            return {chatId: target, type: 'video', url: reply.url};
        case 'file':
            return {
                chatId: target,
                type: 'file',
                url: reply.url,
                ...(reply.name?.trim() ? {name: reply.name.trim()} : {}),
            };
        case 'link':
            return {
                chatId: target,
                type: 'link',
                url: reply.url,
                title: reply.title,
                ...(reply.desc?.trim() ? {desc: reply.desc.trim()} : {}),
                ...(reply.thumbUrl?.trim() ? {thumbUrl: reply.thumbUrl.trim()} : {}),
            };
        case 'emoji':
            if (reply.url?.trim()) return {chatId: target, type: 'image', url: reply.url.trim()};
            return {chatId: target, type: 'text', text: '表情发不了'};
        default:
            return {chatId: target, type: 'text', text: '这条发不了'};
    }
}

async function postSidecar(env: Env, path: string, payload: unknown): Promise<{ok: boolean; outboundId?: string}> {
    const base = sidecarBase(env);
    const token = env.DOUYIN_TOKEN?.trim() ?? '';
    if (!base || !token) return {ok: false};
    const body = JSON.stringify(payload);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = await signBody(token, timestamp, body);
    const response = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            'x-timestamp': timestamp,
            'x-signature': signature,
        },
        body,
        signal: AbortSignal.timeout(20_000),
    });
    let outboundId: string | undefined;
    try {
        const data = await response.json() as {outboundId?: unknown};
        if (typeof data.outboundId === 'string' && data.outboundId.trim()) outboundId = data.outboundId.trim();
    } catch {
        outboundId = undefined;
    }
    return {ok: response.ok, outboundId};
}

export async function sendDouyinReplies(
    message: IncomingMessage,
    replies: ReplyMessage[],
    env: Env,
): Promise<SendReceipt[]> {
    if (!sidecarBase(env) || !env.DOUYIN_TOKEN?.trim()) {
        logger.warn('抖音边车地址或 token 没配');
        return [];
    }

    const chatId = await resolveDouyinChatId(env, {
        chatId: message.chatId,
        messageId: message.messageId,
        senderId: message.senderId,
    });
    const outbound = chatId === message.chatId ? message : {...message, chatId};

    const receipts: SendReceipt[] = [];
    let replyIndex = 0;
    for (const reply of replies) {
        const payload = toPayload(reply, outbound.chatId);
        if (!payload) continue;
        let receipt: SendReceipt;
        try {
            const result = await postSidecar(env, '/send', payload);
            receipt = {ok: result.ok, ...(result.outboundId ? {outboundId: result.outboundId} : {})};
        } catch (error) {
            logger.error('抖音发送失败', {
                messageId: message.messageId,
                error: error instanceof Error ? error.message : String(error),
            });
            receipt = {ok: false};
        }
        receipts.push(receipt);
        await recordOutboundChatMessage(env, outbound, reply, {
            causedByMessageId: message.messageId,
            replyIndex,
            replyStatus: receipt.ok ? 'sent' : 'failed',
            outboundMessageId: receipt.outboundId,
        });
        replyIndex += 1;
    }
    return receipts;
}

export async function recallDouyinMessage(
    chatId: string,
    serverMessageId: string,
    env: Env,
): Promise<boolean> {
    const result = await postSidecar(env, '/recall', {chatId, serverMessageId});
    return result.ok;
}
