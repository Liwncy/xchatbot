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

/** 看图没看清时会落下的名字，下次重标还要再看。 */
export const BLANK_EMOJI_BASES = ['一片空白', '空白', '纯白', '白屏', '空图', '全白', '看不清'] as const;

const SUBJECT = /人|猫|狗|熊|兔|鸟|鸭|手|脸|头|眼|嘴|字|笑|哭|怒|呆|晕|汗/u;

/** 描述几乎只在说「什么都没有」。带了角色就不算。 */
export function isBlankCaption(text: string): boolean {
    const value = text.replace(/\s+/gu, '');
    if (!value || SUBJECT.test(value)) return false;
    return /空白|纯白|白屏|空图|什么都没有|没有画面|全白|一片白|看不清/u.test(value);
}

function isBlankEmojiName(name: string): boolean {
    return BLANK_EMOJI_BASES.some((base) => {
        if (name === base) return true;
        const prefix = `${base}_`;
        return name.startsWith(prefix) && /^[0-9a-z]+$/u.test(name.slice(prefix.length));
    });
}

/** 还没起上具体名字的，可以重标。中文占位是「表情」，或看图看成了空白。 */
export function isPlaceholderEmojiName(name: string): boolean {
    const normalized = name.trim().toLowerCase();
    return /^e[0-9a-f]{32}$/u.test(normalized)
        || /^emoji_[a-f0-9_]+$/u.test(normalized)
        || /^表情(?:_[0-9a-z]+)?$/u.test(normalized)
        || isBlankEmojiName(normalized);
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

/** `#表情重标 摊手%` 里的「摊手」。去掉空白，和库里的小写名字对齐。 */
export function emojiPrefixKey(raw: string): string {
    return raw.trim().replace(/\s+/gu, '').toLowerCase();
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
