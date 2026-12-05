import {getAdapter} from '../../../adapter/index.js';
import type {IncomingMessage, MessageSource} from '../../../core/message.js';
import {planEmojiAuto} from '../../../core/emoji-stash/index.js';
import {pickWhaleSticker} from '../../command/mcp-tools/whale.js';
import {parseRepliesFromText} from '../../../core/outbound.js';
import type {ReplyMessage} from '../../../core/reply.js';
import {logger} from '../../../utils/logger.js';
import type {Env} from '../../../types/env.js';
import {authorizeOpenClawRequest} from './auth.js';
import {claimOutbound, finishOutbound, releaseOutbound} from './outbound-dedupe.js';

function json(data: unknown, status = 200): Response {
    return new Response(JSON.stringify(data), {
        status,
        headers: {'Content-Type': 'application/json'},
    });
}

function asString(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}

function parseSource(raw: unknown, roomId: string): MessageSource {
    const value = asString(raw).toLowerCase();
    if (value === 'group' || roomId) return 'group';
    if (value === 'official') return 'official';
    return 'private';
}

function parseReplies(raw: unknown): ReplyMessage[] {
    if (!Array.isArray(raw)) return [];
    const replies: ReplyMessage[] = [];
    for (const item of raw) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const row = item as Record<string, unknown>;
        const type = asString(row.type).toLowerCase();
        if (type === 'text') {
            const content = asString(row.content || row.text);
            if (content) replies.push(...parseRepliesFromText(content));
            continue;
        }
        if (type === 'emoji') {
            const md5 = asString(row.md5).toLowerCase();
            const url = asString(row.url || row.emojiUrl);
            if (/^[0-9a-f]{32}$/u.test(md5)) {
                replies.push(url ? {type: 'emoji', md5, url} : {type: 'emoji', md5});
            } else if (/^https?:\/\//iu.test(url)) {
                replies.push({type: 'emoji', url});
            }
            continue;
        }
        if (type === 'image') {
            const url = asString(row.url || row.mediaUrl);
            if (url) replies.push({type: 'image', url});
            continue;
        }
        if (type === 'voice' || type === 'audio') {
            const url = asString(row.url || row.mediaUrl);
            if (url) {
                replies.push({
                    type: 'voice',
                    url,
                    duration: typeof row.duration === 'number' ? row.duration : undefined,
                    format: asString(row.format) || undefined,
                });
            }
            continue;
        }
        if (type === 'video') {
            const url = asString(row.url || row.mediaUrl);
            if (url) {
                replies.push({
                    type: 'video',
                    url,
                    thumbUrl: asString(row.thumbUrl) || undefined,
                    duration: typeof row.duration === 'number' ? row.duration : undefined,
                });
            }
            continue;
        }
        if (type === 'link' || type === 'news') {
            const url = asString(row.url);
            if (url) {
                replies.push({
                    type: 'link',
                    url,
                    title: asString(row.title) || '链接',
                    desc: asString(row.desc || row.description) || undefined,
                    thumbUrl: asString(row.thumbUrl || row.picUrl) || undefined,
                });
            }
        }
    }
    return replies;
}

function buildInboundStub(body: Record<string, unknown>): IncomingMessage {
    const platform = asString(body.platform);
    const from = asString(body.from || body.userId);
    const roomId = asString(body.roomId || body.groupId);
    const conversationId = asString(body.conversationId);
    const source = parseSource(body.source, roomId);
    if (!platform) throw new Error('platform is required');
    if (!from) throw new Error('from is required');
    if (source === 'group' && !roomId) throw new Error('roomId is required for group');

    return {
        platform,
        type: 'text',
        source,
        chatId: roomId || conversationId || from,
        senderId: from,
        senderName: asString(body.senderName) || undefined,
        to: from,
        timestamp: Date.now(),
        messageId: asString(body.messageId) || `openclaw:${crypto.randomUUID()}`,
        raw: body,
    };
}

export async function handleOpenclawOutbound(
    request: Request,
    env: Env,
): Promise<Response> {
    if (request.method !== 'POST') {
        return new Response('Method Not Allowed', {status: 405});
    }
    if (!authorizeOpenClawRequest(request, env)) {
        return json({ok: false, error: 'unauthorized'}, 401);
    }

    let body: Record<string, unknown>;
    try {
        const parsed = await request.json();
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return json({ok: false, error: 'invalid json'}, 400);
        }
        body = parsed as Record<string, unknown>;
    } catch {
        return json({ok: false, error: 'invalid json'}, 400);
    }

    let message: IncomingMessage;
    try {
        message = buildInboundStub(body);
    } catch (error) {
        return json({ok: false, error: error instanceof Error ? error.message : String(error)}, 400);
    }

    const parsedReplies = parseReplies(body.replies);
    if (parsedReplies.length === 0) {
        return json({ok: false, error: 'replies is required'}, 400);
    }

    const adapter = getAdapter(message.platform);
    if (!adapter) {
        return json({ok: false, error: `unknown platform: ${message.platform}`}, 400);
    }

    const replies = parsedReplies;

    // 对端会重试：同一个 outboundId 只真正发一次，发送中回 409 让它稍后再来。
    const outboundId = asString(body.outboundId);
    const claim = await claimOutbound(outboundId);
    if (claim.kind === 'busy') return json({ok: false, error: 'sending'}, 409);
    if (claim.kind === 'duplicate') return json({ok: true, sentCount: claim.sentCount, duplicate: true});

    try {
        const receipts = await adapter.send(message, replies, env);
        const sentCount = receipts.filter((item) => item.ok).length;
        if (sentCount === 0) {
            await releaseOutbound(outboundId);
            return json({ok: false, error: 'send failed', sentCount}, 502);
        }
        await finishOutbound(outboundId, sentCount);
        // 文字已经发出去了，再补一张配图；配图失败不影响这次结果
        try {
            const extra = await planEmojiAuto(env, message, replies, {
                pickExternal: async (tag) => {
                    const hit = await pickWhaleSticker(env, tag);
                    if (!hit) return null;
                    return {url: hit.url, name: hit.name, tags: ['肥鱼', ...(hit.emotion ? [hit.emotion] : [])]};
                },
            });
            if (extra) await adapter.send(message, [extra], env);
        } catch (error) {
            logger.warn('配图补发失败', {
                platform: message.platform,
                error: error instanceof Error ? error.message : String(error),
            });
        }
        return json({ok: true, sentCount});
    } catch (error) {
        await releaseOutbound(outboundId);
        logger.warn('OpenClaw 出站失败', {
            platform: message.platform,
            error: error instanceof Error ? error.message : String(error),
        });
        return json({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
        }, 502);
    }
}
