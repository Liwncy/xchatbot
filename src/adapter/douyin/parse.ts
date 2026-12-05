import type {IncomingMessage, MentionRef, MessageType} from '../../core/message.js';

export const DOUYIN_PLATFORM = 'douyin';
const MESSAGE_EXPIRE_SECONDS = 3 * 60;

const MESSAGE_TYPES = new Set<MessageType>(['text', 'image', 'emoji', 'voice', 'video', 'link', 'unknown']);

export interface DouyinInbound {
    chatId?: string;
    senderId?: string;
    senderName?: string;
    messageId?: string;
    timestamp?: number;
    source?: string;
    type?: string;
    text?: string;
    mediaUrl?: string;
    link?: {
        url?: string;
        title?: string;
        desc?: string;
        thumbUrl?: string;
    };
    mentions?: Array<{id?: string; name?: string}>;
}

function text(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}

function unixSeconds(value: number | undefined): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        return Math.floor(Date.now() / 1000);
    }
    if (value > 1e15) return Math.floor(value / 1e6);
    if (value > 1e12) return Math.floor(value / 1000);
    return Math.floor(value);
}

function messageType(value: string): MessageType {
    return MESSAGE_TYPES.has(value as MessageType) ? value as MessageType : 'unknown';
}

export function parseDouyinInbound(payload: DouyinInbound): IncomingMessage | null {
    const chatId = text(payload.chatId);
    const senderId = text(payload.senderId);
    const messageId = text(payload.messageId);
    if (!chatId || !senderId || !messageId) return null;

    const type = messageType(text(payload.type));
    const content = text(payload.text);
    const message: IncomingMessage = {
        platform: DOUYIN_PLATFORM,
        type,
        source: payload.source === 'private' ? 'private' : 'group',
        chatId,
        senderId,
        to: chatId,
        timestamp: unixSeconds(payload.timestamp),
        messageId,
        raw: payload,
    };
    const senderName = text(payload.senderName);
    if (senderName) message.senderName = senderName;
    if (content) message.content = content;

    const mediaUrl = text(payload.mediaUrl);
    if (mediaUrl.startsWith('http://') || mediaUrl.startsWith('https://')) {
        message.media = {url: mediaUrl};
    }

    const linkUrl = text(payload.link?.url);
    if (type === 'link' && linkUrl) {
        message.app = {
            url: linkUrl,
            title: text(payload.link?.title) || content || undefined,
            desc: text(payload.link?.desc) || undefined,
            thumbUrl: text(payload.link?.thumbUrl) || undefined,
        };
    }

    const mentions: MentionRef[] = [];
    for (const mention of payload.mentions ?? []) {
        const id = text(mention.id);
        if (!id) continue;
        const name = text(mention.name);
        mentions.push(name ? {id, name} : {id});
    }
    if (mentions.length) message.mentions = mentions;
    return message;
}

export function isFreshDouyinMessage(
    message: IncomingMessage,
    nowUnixSeconds = Math.floor(Date.now() / 1000),
): boolean {
    return nowUnixSeconds - message.timestamp <= MESSAGE_EXPIRE_SECONDS;
}
