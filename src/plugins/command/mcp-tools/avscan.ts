import {getChatMessagesById, resolveChatSession} from '../../../core/chat-log/index.js';
import {emojiGet} from '../../../core/emoji-stash/index.js';
import {readImageMeta} from '../../../core/emoji-stash/image-meta.js';
import {prepareEmojiBytes} from '../../../core/emoji-stash/label.js';
import type {InboundMedia} from '../../../core/message.js';
import type {CallCtx} from './catalog.js';

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

async function prepareSticker(source: string): Promise<string | null> {
    const signal = AbortSignal.timeout(8_000);
    let url = new URL(source);
    for (let hop = 0; hop <= 4; hop++) {
        const host = url.hostname.toLowerCase().replace(/\.$/u, '');
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
            || !host.includes('.') || /^[\d.]+$/u.test(host) || /\.(local|localhost|internal)$/u.test(host)) return null;
        const headers = /\.(qq\.com|qpic\.cn)$/u.test(host) ? {Referer: 'https://wx.qq.com/'} : undefined;
        const response = await fetch(url, {redirect: 'manual', signal, headers});
        const location = response.headers.get('location');
        if (response.status >= 300 && response.status < 400 && location) {
            await response.body?.cancel();
            url = new URL(location, url);
            continue;
        }
        if (!response.ok || !response.body || Number(response.headers.get('content-length')) > MAX_IMAGE_BYTES) {
            await response.body?.cancel();
            return null;
        }
        const chunks: Uint8Array[] = [];
        let size = 0;
        for await (const chunk of response.body) {
            size += chunk.byteLength;
            if (size > MAX_IMAGE_BYTES) return null;
            chunks.push(chunk);
        }
        const buffer = await new Blob(chunks).arrayBuffer();
        // 过期或加密的微信地址也可能返回 200，先检查图片内容再转存。
        const meta = readImageMeta(buffer);
        if (!meta.mime || (meta.mime === 'image/webp' && !meta.width)) return null;
        return (await prepareEmojiBytes(source, buffer, meta)).url;
    }
    return null;
}

async function originalSticker({message, env}: CallCtx): Promise<InboundMedia | undefined> {
    const ref = message.quote?.referMessageId;
    if (!ref || !env.XBOT_DB) return;
    const id = ref.newIdText || String(ref.newId);
    const {sessionId} = resolveChatSession(message);
    const rows = await getChatMessagesById(env, id);
    const row = rows.find(item => item.platform === message.platform && item.sessionId === sessionId && item.msgType === 'emoji');
    if (!row) return;
    const payload = JSON.parse(row.payloadJson) as {media?: InboundMedia; emoji_url?: string; md5?: string};
    return payload.media ?? {url: payload.emoji_url, md5: payload.md5};
}

export async function resolveAvscanEmoji(ctx: CallCtx): Promise<string | null> {
    const {env, message, adapter} = ctx;
    const tried = new Set<string>();
    async function fromMedia(media?: InboundMedia): Promise<string | null> {
        if (!media) return null;
        let publicUrl = media.publicUrl;
        if (!publicUrl && !media.url && media.fileId && media.aesKey && adapter?.prepareForDistribution) {
            // 适配器优先选直链，先单独传文件凭据取原图，失败后再试缩略图。
            const source = {fileId: media.fileId, aesKey: media.aesKey};
            const prepared = await adapter.prepareForDistribution({...message, type: 'image', media: source}, env).catch(() => null);
            publicUrl = prepared?.media?.publicUrl;
        }
        for (const url of [publicUrl, media.url, media.thumbUrl]) {
            if (!url || tried.has(url)) continue;
            tried.add(url);
            const image = await prepareSticker(url).catch(() => null);
            if (image) return image;
        }
        return null;
    }

    const quoted = {...message.media, ...message.quote?.media};
    const direct = await fromMedia(quoted);
    if (direct) return direct;
    const original = await originalSticker(ctx).catch(() => undefined);
    const recovered = await fromMedia(original);
    if (recovered) return recovered;
    // 不从整段 XML 猜指纹，避免把 32 位的 CDN 密钥当作 MD5。
    const fingerprint = quoted.md5 || original?.md5 || message.quote?.referContent?.trim();
    if (!env.XBOT_DB || !fingerprint || !/^[0-9a-f]{32}$/iu.test(fingerprint)) return null;
    const stored = await emojiGet(env, {md5: fingerprint}).catch(() => null);
    if (stored?.status !== 'active') return null;
    return fromMedia({url: stored.imgUrl});
}
