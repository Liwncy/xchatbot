import type {Env} from '../../types/env.js';
import type {IncomingMessage} from '../../core/message.js';
import type {ReplyMessage} from '../../core/reply.js';
import {recordOutboundChatMessage} from '../../core/chat-log/index.js';
import {logger} from '../../utils/logger.js';
import type {SendReceipt} from '../types.js';
import {resolveDouyinChatId} from './chat.js';
import type {DouyinInbound, DouyinReferenceInfo} from './parse.js';
import {signBody} from './sign.js';

type SendExtras = {referenceInfo?: DouyinReferenceInfo};

type SendPayload =
    | ({chatId: string; type: 'text'; text: string} & SendExtras)
    | ({chatId: string; type: 'image'; url: string} & SendExtras)
    | ({chatId: string; type: 'video'; url: string} & SendExtras)
    | ({chatId: string; type: 'file'; url: string; name?: string} & SendExtras)
    | ({chatId: string; type: 'voice'; url: string; name?: string} & SendExtras)
    | ({chatId: string; type: 'emoji'; emoji: string} & SendExtras)
    | ({chatId: string; type: 'link'; url: string; title?: string; desc?: string; thumbUrl?: string} & SendExtras);

function sidecarBase(env: Env): string {
    return env.DOUYIN_API_BASE_URL?.trim().replace(/\/+$/, '') ?? '';
}

function referenceOf(message: IncomingMessage): DouyinReferenceInfo | undefined {
    if (message.platform !== 'douyin' || !message.raw || typeof message.raw !== 'object' || Array.isArray(message.raw)) return undefined;
    const reference = (message.raw as DouyinInbound).referenceInfo;
    return reference?.referencedMessageId?.trim() && reference.hint?.trim() ? reference : undefined;
}

function toPayload(reply: ReplyMessage, chatId: string, referenceInfo?: DouyinReferenceInfo): SendPayload | null {
    const directed = reply.to?.trim() ?? '';
    const target = directed.includes(':') ? directed : chatId;
    const extras: SendExtras = referenceInfo && !directed ? {referenceInfo} : {};
    switch (reply.type) {
        case 'text': {
            const text = reply.content.trim();
            return text ? {chatId: target, type: 'text', text, ...extras} : null;
        }
        case 'image':
            return {chatId: target, type: 'image', url: reply.url, ...extras};
        case 'video':
            return {chatId: target, type: 'video', url: reply.url, ...extras};
        case 'file':
            return {
                chatId: target,
                type: 'file',
                url: reply.url,
                ...(reply.name?.trim() ? {name: reply.name.trim()} : {}),
                ...extras,
            };
        case 'voice':
            return {
                chatId: target,
                type: 'voice',
                url: reply.url,
                name: `voice.${reply.format?.trim().replace(/[^a-z0-9]/giu, '') || 'm4a'}`,
                ...extras,
            };
        case 'link':
            return {
                chatId: target,
                type: 'link',
                url: reply.url,
                title: reply.title,
                ...(reply.desc?.trim() ? {desc: reply.desc.trim()} : {}),
                ...(reply.thumbUrl?.trim() ? {thumbUrl: reply.thumbUrl.trim()} : {}),
                ...extras,
            };
        case 'emoji':
            if (reply.url?.trim()) return {chatId: target, type: 'emoji', emoji: reply.url.trim(), ...extras};
            return {chatId: target, type: 'text', text: '表情发不了', ...extras};
        default:
            return {chatId: target, type: 'text', text: '这条发不了', ...extras};
    }
}

async function postSidecar(env: Env, path: string, payload: unknown): Promise<{
    ok: boolean;
    outboundId?: string;
    reason?: string;
    statusCode?: number;
    checkCode?: number;
}> {
    const base = sidecarBase(env);
    const token = env.DOUYIN_TOKEN?.trim() ?? '';
    if (!base || !token) return {ok: false};
    const body = JSON.stringify(payload);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = await signBody(token, timestamp, body);
    const type = payload && typeof payload === 'object' && !Array.isArray(payload)
        ? (payload as {type?: unknown}).type
        : undefined;
    const timeoutMs = typeof type === 'string' ? 60_000 : 20_000;
    const response = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            'x-timestamp': timestamp,
            'x-signature': signature,
        },
        body,
        signal: AbortSignal.timeout(timeoutMs),
    });
    let outboundId: string | undefined;
    let reason: string | undefined;
    let statusCode: number | undefined;
    let checkCode: number | undefined;
    try {
        const data = await response.json() as {
            outboundId?: unknown;
            reason?: unknown;
            statusCode?: unknown;
            checkCode?: unknown;
        };
        if (typeof data.outboundId === 'string' && data.outboundId.trim()) outboundId = data.outboundId.trim();
        if (typeof data.reason === 'string' && data.reason.trim()) reason = data.reason.trim();
        if (typeof data.statusCode === 'number' && Number.isSafeInteger(data.statusCode)) statusCode = data.statusCode;
        if (typeof data.checkCode === 'number' && Number.isSafeInteger(data.checkCode)) checkCode = data.checkCode;
    } catch {
        outboundId = undefined;
    }
    return {ok: response.ok, outboundId, reason, statusCode, checkCode};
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
    const referenceInfo = referenceOf(message);
    let replyIndex = 0;
    for (const reply of replies) {
        const payload = toPayload(reply, outbound.chatId, referenceInfo);
        if (!payload) continue;
        let receipt: SendReceipt;
        try {
            const result = await postSidecar(env, '/send', payload);
            if (!result.ok) {
                logger.warn('抖音发送未确认', {
                    messageId: message.messageId,
                    type: payload.type,
                    reason: result.reason,
                    statusCode: result.statusCode,
                    checkCode: result.checkCode,
                });
            }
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
