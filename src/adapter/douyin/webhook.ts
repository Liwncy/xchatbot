import type {Env} from '../../types/env.js';
import type {IncomingMessage} from '../../core/message.js';
import type {ReplyMessage} from '../../core/reply.js';
import {toReplyArray} from '../../core/reply.js';
import {runPipeline} from '../../core/pipeline.js';
import {runWithLogContext} from '../../core/app-log/context.js';
import {logger} from '../../utils/logger.js';
import {ensurePluginsRegistered} from '../../plugins/register.js';
import {resolveBotId, resolveOwnerId} from '../../core/bot.js';
import {recordInboundChatMessage} from '../../core/chat-log/index.js';
import {getAdapter} from '../index.js';
import {DOUYIN_PLATFORM, isFreshDouyinMessage, parseDouyinInbound, type DouyinInbound} from './parse.js';
import {verifySignedBody} from './sign.js';

function json(data: unknown, status = 200): Response {
    return new Response(JSON.stringify(data), {
        status,
        headers: {'Content-Type': 'application/json'},
    });
}

export async function handleDouyinWebhook(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
): Promise<Response> {
    ensurePluginsRegistered();
    if (request.method !== 'POST') return new Response('Method Not Allowed', {status: 405});

    const token = env.DOUYIN_TOKEN?.trim() ?? '';
    if (!token) return json({ok: false, reason: 'token missing'}, 503);

    const body = await request.text();
    const signature = request.headers.get('x-signature') ?? '';
    const timestamp = request.headers.get('x-timestamp') ?? '';
    if (!await verifySignedBody(token, timestamp, signature, body)) {
        logger.warn('抖音签名验证失败');
        return new Response('Invalid signature', {status: 403});
    }

    let payload: DouyinInbound;
    try {
        payload = JSON.parse(body) as DouyinInbound;
    } catch {
        return new Response('Invalid JSON', {status: 400});
    }

    const message = parseDouyinInbound(payload);
    if (!message || !isFreshDouyinMessage(message)) {
        return json({success: true, skipped: true});
    }

    ctx.waitUntil(runWithLogContext(
        {env, waitUntil: (promise) => ctx.waitUntil(promise)},
        () => processDouyinInbound(message, env, ctx),
    ));
    return json({success: true, accepted: 1});
}

async function processDouyinInbound(
    message: IncomingMessage,
    env: Env,
    ctx: ExecutionContext,
): Promise<void> {
    const adapter = getAdapter(DOUYIN_PLATFORM);
    const botId = resolveBotId(env, DOUYIN_PLATFORM);
    const fromBot = Boolean(botId && message.senderId.trim() === botId);
    if (fromBot && !/^[#＃]/u.test(message.content?.trim() ?? '')) return;

    if (message.source === 'private') {
        const ownerId = resolveOwnerId(env, DOUYIN_PLATFORM);
        if (!ownerId || message.senderId.trim() !== ownerId) {
            logger.info('入站已跳过', {
                reason: 'dm-allowlist',
                senderId: message.senderId,
                messageId: message.messageId,
            });
            return;
        }
    }

    let replies: ReplyMessage[] = [];
    try {
        await recordInboundChatMessage(env, message);
        const response = await runPipeline(message, {
            env,
            requestId: message.messageId,
            waitUntil: (promise) => ctx.waitUntil(promise),
            adapter,
            resolveAdapter: getAdapter,
        });
        replies = toReplyArray(response);
    } catch (error) {
        logger.error('入站处理失败', {
            messageId: message.messageId,
            error: error instanceof Error ? error.message : String(error),
        });
        return;
    }

    if (replies.length === 0 || !adapter) return;
    try {
        await adapter.send(message, replies, env);
    } catch (error) {
        logger.error('抖音发送失败', {
            messageId: message.messageId,
            error: error instanceof Error ? error.message : String(error),
        });
    }
}
