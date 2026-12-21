import type {IncomingMessage, MentionRef, MessageType} from '../../core/message.js';

export const DOUYIN_PLATFORM = 'douyin';
const MESSAGE_EXPIRE_SECONDS = 3 * 60;

const MESSAGE_TYPES = new Set<MessageType>(['text', 'image', 'emoji', 'voice', 'video', 'link', 'unknown']);

export interface DouyinReferenceInfo {
    referencedMessageId: string;
    hint: string;
    referencedUid?: string;
    referencedText?: string;
    referencedNickname?: string;
    referencedSecUid?: string;
    platformMessageType?: number;
    mediaUrl?: string;
    link?: {
        url: string;
        title?: string;
        desc?: string;
        thumbUrl?: string;
    };
    mentions?: Array<{id: string; name?: string}>;
}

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
    referenceInfo?: DouyinReferenceInfo;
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

function quoteMessageId(value: string): {newId: number; newIdText: string} {
    const number = /^\d+$/u.test(value) ? Number(value) : 0;
    return {
        newId: Number.isSafeInteger(number) ? number : 0,
        newIdText: value,
    };
}

function validReference(value: DouyinReferenceInfo | undefined): DouyinReferenceInfo | undefined {
    if (!value || !text(value.referencedMessageId) || !text(value.hint)) return undefined;
    const mediaUrl = text(value.mediaUrl);
    return {
        referencedMessageId: text(value.referencedMessageId),
        hint: text(value.hint),
        ...(text(value.referencedUid) ? {referencedUid: text(value.referencedUid)} : {}),
        ...(text(value.referencedText) ? {referencedText: text(value.referencedText)} : {}),
        ...(text(value.referencedNickname) ? {referencedNickname: text(value.referencedNickname)} : {}),
        ...(text(value.referencedSecUid) ? {referencedSecUid: text(value.referencedSecUid)} : {}),
        ...(typeof value.platformMessageType === 'number' && Number.isSafeInteger(value.platformMessageType)
            ? {platformMessageType: value.platformMessageType} : {}),
        ...(mediaUrl.startsWith('http://') || mediaUrl.startsWith('https://') ? {mediaUrl} : {}),
        ...(value.link && (value.link.url.startsWith('http://') || value.link.url.startsWith('https://'))
            ? {
                link: {
                    url: value.link.url,
                    ...(text(value.link.title) ? {title: text(value.link.title)} : {}),
                    ...(text(value.link.desc) ? {desc: text(value.link.desc)} : {}),
                    ...(text(value.link.thumbUrl) ? {thumbUrl: text(value.link.thumbUrl)} : {}),
                },
            } : {}),
        ...(Array.isArray(value.mentions) ? {
            mentions: value.mentions.flatMap((mention) => {
                const id = text(mention?.id);
                return id ? [{id, ...(text(mention?.name) ? {name: text(mention.name)} : {})}] : [];
            }),
        } : {}),
    };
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

    const reference = validReference(payload.referenceInfo);
    if (reference) {
        const title = reference.referencedText || (reference.platformMessageType === 27
            ? '[图片]' : reference.platformMessageType === 30
                ? '[视频]' : reference.platformMessageType === 17
                    ? '[语音]' : reference.platformMessageType === 6 || reference.platformMessageType === 150
                        ? '[文件]' : reference.platformMessageType === 8 || reference.platformMessageType === 26 || reference.platformMessageType === 77
                            ? '[链接]' : '[引用消息]');
        message.quote = {
            title,
            referType: reference.platformMessageType ?? 0,
            ...(reference.referencedText ? {referContent: reference.referencedText} : {}),
            ...(reference.referencedUid ? {referFrom: reference.referencedUid} : {}),
            ...(reference.referencedNickname ? {referSenderName: reference.referencedNickname} : {}),
            referMessageId: quoteMessageId(reference.referencedMessageId),
            ...(reference.mediaUrl ? {media: {url: reference.mediaUrl}} : {}),
        };
    }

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
