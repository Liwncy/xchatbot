import {resolveEmojiStashCategoryToken} from './categories.js';

const FIELDS = ['名字', '说明', '标签', '分类'] as const;
type FieldKey = (typeof FIELDS)[number];

export type EmojiRevisePatch = {
    name: string;
    newName?: string;
    description?: string;
    tags?: string[];
    category?: string;
};

export type EmojiReviseParse =
    | {ok: true; patch: EmojiRevisePatch}
    | {ok: false; hint: string};

const FIELD_RE = /^(名字|说明|标签|分类)=(.*)$/u;

function isFieldKey(value: string): value is FieldKey {
    return (FIELDS as readonly string[]).includes(value);
}

/** `#表情修改 摊手 名字=猫无奈 标签=猫|无奈`。没写到的列不改。 */
export function parseEmojiRevise(tail: string): EmojiReviseParse {
    const tokens = tail.trim().split(/\s+/u).filter(Boolean);
    if (tokens.length < 2 || tokens[0].includes('=')) {
        return {ok: false, hint: '改哪张、改哪列写后面，比如 #表情修改 摊手 名字=猫无奈'};
    }
    const patch: EmojiRevisePatch = {name: tokens[0]};
    const seen = new Set<FieldKey>();
    let current: {key: FieldKey; value: string} | null = null;
    const fields: {key: FieldKey; value: string}[] = [];

    for (const token of tokens.slice(1)) {
        const matched = FIELD_RE.exec(token);
        if (matched && isFieldKey(matched[1])) {
            if (current) fields.push(current);
            current = {key: matched[1], value: matched[2]};
            continue;
        }
        if (token.includes('=')) return {ok: false, hint: '只能改名字、说明、标签、分类'};
        if (!current) return {ok: false, hint: '改哪列写后面，比如 #表情修改 摊手 名字=猫无奈'};
        current.value = current.value ? `${current.value} ${token}` : token;
    }
    if (current) fields.push(current);
    if (!fields.length) return {ok: false, hint: '改哪列写后面，比如 #表情修改 摊手 名字=猫无奈'};

    for (const field of fields) {
        if (seen.has(field.key)) return {ok: false, hint: `${field.key}写了两次`};
        seen.add(field.key);
        const value = field.value.trim();
        if (field.key === '名字') {
            if (!value) return {ok: false, hint: '新名字写在等号后面'};
            patch.newName = value;
        } else if (field.key === '说明') {
            patch.description = value;
        } else if (field.key === '标签') {
            const tags = value.split('|').map((tag) => tag.trim()).filter(Boolean);
            if (!tags.length) return {ok: false, hint: '标签写在等号后面，多个用 | 分开'};
            patch.tags = tags;
        } else {
            const category = resolveEmojiStashCategoryToken(value);
            if (!category) return {ok: false, hint: '没这个类'};
            patch.category = category;
        }
    }
    return {ok: true, patch};
}
