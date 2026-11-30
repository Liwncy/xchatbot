import {EMOJI_STASH_CATEGORY_LABELS, type EmojiStashCategory} from './categories.js';
import {translateTags} from './tag-zh.js';

const HAS_CJK = /[\u4e00-\u9fff]/u;

export function normalizeChineseTags(tags: string[] | undefined): string[] {
    if (!tags?.length) return [];
    const out: string[] = [];
    for (const raw of tags) {
        const tag = String(raw).trim().replace(/[#[\]【】]/gu, '').slice(0, 12);
        if (!tag || !HAS_CJK.test(tag)) continue;
        if (!out.includes(tag)) out.push(tag);
        if (out.length >= 5) break;
    }
    return out;
}

/** 中文优先：英文标签翻过去，翻不了的丢掉。 */
export function normalizeTags(tags: string[] | undefined): string[] {
    return translateTags(tags);
}

export function slugifyToken(value: string, maxLength = 24): string {
    return value
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .replace(/_+/g, '_')
        .slice(0, maxLength);
}

export function fallbackEmojiName(seed: string): string {
    const slug = slugifyToken(seed) || `emoji_${Date.now().toString(36)}`;
    return slug.startsWith('emoji_') ? slug : `emoji_${slug.slice(0, 12)}`;
}

/** 还没起上具体名字的，可以重标。中文占位是「表情」或「表情_」加数字、时间戳。 */
export function isPlaceholderEmojiName(name: string): boolean {
    const normalized = name.trim().toLowerCase();
    return /^e[0-9a-f]{32}$/u.test(normalized)
        || /^emoji_[a-f0-9_]+$/u.test(normalized)
        || /^表情(?:_[0-9a-z]+)?$/u.test(normalized);
}

export function desiredEmojiName(
    labeled: {name?: string; description?: string; tags?: string[]} | null,
): string {
    return labeled?.name?.trim()
        || labeled?.description?.trim()
        || labeled?.tags?.slice(0, 2).join('')
        || '表情';
}

export function nameFromEmojiLabel(
    labeled: {name?: string; description?: string; tags?: string[]} | null,
    existingNames: string[],
    seed: string,
): string {
    return resolveUniqueEmojiName(desiredEmojiName(labeled), existingNames, seed);
}

export function emojiNameBase(desiredName: string, seed: string): string {
    const trimmed = desiredName.trim();
    return HAS_CJK.test(trimmed)
        ? trimmed.replace(/\s+/g, '').slice(0, 16)
        : slugifyToken(trimmed)
            || `emoji_${slugifyToken(seed).slice(0, 8) || Date.now().toString(36)}`;
}

export function fallbackEmojiTags(category: EmojiStashCategory): string[] {
    return [EMOJI_STASH_CATEGORY_LABELS[category]];
}

/** 重名时直接加时间戳，不再从 _2 挨个试。 */
export function timestampEmojiName(base: string, now = Date.now()): string {
    return `${base}_${now.toString(36)}`;
}

export function resolveUniqueEmojiName(
    desiredName: string,
    existingNames: string[],
    seed: string,
): string {
    const base = emojiNameBase(desiredName, seed);
    if (!existingNames.includes(base)) return base;
    return timestampEmojiName(base);
}
