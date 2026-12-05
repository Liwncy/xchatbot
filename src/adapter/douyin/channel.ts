import type {ChannelAdapter, RevokeResult} from '../types.js';
import {DOUYIN_PLATFORM} from './parse.js';
import {recallDouyinMessage, sendDouyinReplies} from './send.js';

export const douyinAdapter: ChannelAdapter = {
    platform: DOUYIN_PLATFORM,
    supportsProactiveSend: true,

    send(message, replies, env) {
        return sendDouyinReplies(message, replies, env);
    },

    async revoke(message, env): Promise<RevokeResult> {
        const serverMessageId = message.quote?.referMessageId?.newIdText?.trim() ?? '';
        if (!serverMessageId) return {ok: false, reason: 'incomplete'};
        if (!env.DOUYIN_API_BASE_URL?.trim() || !env.DOUYIN_TOKEN?.trim()) {
            return {ok: false, reason: 'unavailable'};
        }
        try {
            const ok = await recallDouyinMessage(message.chatId, serverMessageId, env);
            return ok ? {ok: true} : {ok: false, reason: 'failed'};
        } catch {
            return {ok: false, reason: 'failed'};
        }
    },
};
