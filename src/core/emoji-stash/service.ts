import type {Env} from '../../types/env.js';
import {FileUploader} from '../../utils/file-uploader.js';
import {normalizeEmojiStashCategory, resolveEmojiStashCategoryToken} from './categories.js';
import {
    desiredEmojiName,
    emojiPrefixKey,
    fallbackEmojiName,
    fallbackEmojiTags,
    isPlaceholderEmojiName,
    normalizeTags,
} from './names.js';
import {describeEmoji} from './tag-zh.js';
import {
    claimUniqueEmojiName,
    countPlaceholderEmojis,
    holdEmojiName,
    getEmojiById,
    getEmojiByMd5,
    getEmojiByName,
    insertEmojiIfNew,
    listDisabledEmojis,
    listEmojis,
    listEmojisByPrefix,
    listPlaceholderEmojis,
    normalizeEmojiStatus,
    pickRandomEmoji,
    searchEmojis,
    upsertEmoji,
} from './repository.js';
import {inspectEmojiFromImage} from './label.js';
import type {EmojiPublicItem, EmojiRecord} from './types.js';
import {pickDurableImageUrl} from './urls.js';

function requireDb(env: Env): D1Database {
    if (!env.XBOT_DB) throw new Error('XBOT_DB 未绑定');
    return env.XBOT_DB;
}

function toPublic(item: EmojiRecord): EmojiPublicItem {
    return {
        id: item.id,
        name: item.name,
        description: item.description,
        md5: item.md5,
        imgUrl: pickDurableImageUrl(item.imgUrl),
        mime: item.mime,
        category: item.category,
        tags: item.tags,
        status: item.status,
    };
}

function normalizeMd5(value: string | undefined): string | null {
    const trimmed = value?.trim().toLowerCase() ?? '';
    if (!trimmed) return null;
    if (!/^[0-9a-f]{32}$/.test(trimmed)) throw new Error('md5 须为 32 位十六进制');
    return trimmed;
}

async function tryRehost(
    imgUrl: string,
): Promise<{imgUrl: string; mime: string | null}> {
    const source = imgUrl.trim();
    if (!source) return {imgUrl: '', mime: null};
    try {
        const response = await fetch(source);
        if (!response.ok) return {imgUrl: '', mime: null};
        const mime = response.headers.get('content-type')?.split(';')[0]?.trim() || 'image/jpeg';
        const uploaded = await FileUploader.upload(await response.arrayBuffer(), {
            fileName: 'emoji',
            contentType: mime,
        });
        return {imgUrl: pickDurableImageUrl(uploaded), mime};
    } catch {
        return {imgUrl: '', mime: null};
    }
}

export async function emojiSearch(
    env: Env,
    options: {query: string; category?: string; includeInactive?: boolean; limit?: number},
): Promise<{total: number; items: EmojiPublicItem[]}> {
    const result = await searchEmojis(requireDb(env), options);
    return {total: result.total, items: result.items.map(toPublic)};
}

export async function emojiGet(
    env: Env,
    options: {md5?: string; name?: string},
): Promise<EmojiPublicItem | null> {
    const db = requireDb(env);
    const md5 = options.md5?.trim();
    const name = options.name?.trim();
    if (!md5 && !name) throw new Error('请提供 md5 或 name');
    const row = md5 ? await getEmojiByMd5(db, md5) : await getEmojiByName(db, name ?? '');
    return row ? toPublic(row) : null;
}

export async function emojiCollectInbound(
    env: Env,
    options: {md5?: string; imgUrl?: string; source?: string},
): Promise<boolean> {
    if (!env.XBOT_DB) return false;
    let md5: string;
    try {
        const normalized = normalizeMd5(options.md5);
        if (!normalized) return false;
        md5 = normalized;
    } catch {
        return false;
    }
    if (await getEmojiByMd5(env.XBOT_DB, md5)) return false;

    const storeUrl = pickDurableImageUrl(options.imgUrl);
    const seeUrl = storeUrl || options.imgUrl?.trim() || '';
    const inspected = seeUrl ? await inspectEmojiFromImage(env, seeUrl) : {labeled: null, meta: null};
    const labeled = inspected.labeled;
    const name = await claimUniqueEmojiName(env.XBOT_DB, desiredEmojiName(labeled), md5);
    return insertEmojiIfNew(env.XBOT_DB, {
        name,
        description: labeled?.description || '收到的表情',
        md5,
        imgUrl: storeUrl,
        category: labeled?.category ?? 'misc',
        tags: labeled?.tags.length ? labeled.tags : ['表情'],
        source: options.source?.trim() || 'inbound',
        mime: inspected.meta?.mime ?? labeled?.mime,
        size: inspected.meta?.size ?? labeled?.size,
        width: inspected.meta?.width ?? labeled?.width,
        height: inspected.meta?.height ?? labeled?.height,
    });
}

const RELABEL_LOOKS = 5;

async function relabelFromImage(env: Env, db: D1Database, row: EmojiRecord): Promise<string | null> {
    const seeUrl = pickDurableImageUrl(row.imgUrl);
    if (!seeUrl) return null;
    const seen = await inspectEmojiFromImage(env, seeUrl);
    if (!seen.labeled) return null;
    return writeRelabel(db, row, seen.labeled, {
        mime: seen.meta?.mime ?? row.mime,
        size: seen.meta?.size ?? row.size,
        width: seen.meta?.width ?? row.width,
        height: seen.meta?.height ?? row.height,
    });
}

export async function emojiRelabelPlaceholders(
    env: Env,
    options?: {limit?: number},
): Promise<{updated: number; skipped: number; remaining: number; names: string[]; message: string}> {
    if (!env.XBOT_DB) {
        return {updated: 0, skipped: 0, remaining: 0, names: [], message: '库还没接上'};
    }
    const db = env.XBOT_DB;
    const limit = Math.min(Math.max(options?.limit ?? RELABEL_LOOKS, 1), 8);
    const candidates = await listPlaceholderEmojis(db, Math.min(limit + 8, 50));
    let updated = 0;
    let skipped = 0;
    let looks = 0;
    const names: string[] = [];

    for (const row of candidates) {
        if (looks >= limit) break;
        if (!isPlaceholderEmojiName(row.name)) {
            skipped += 1;
            continue;
        }
        const seeUrl = pickDurableImageUrl(row.imgUrl);
        if (!seeUrl) {
            skipped += 1;
            continue;
        }
        looks += 1;
        const nextName = await relabelFromImage(env, db, row);
        if (!nextName) {
            skipped += 1;
            continue;
        }
        names.push(nextName);
        updated += 1;
    }

    const remaining = await countPlaceholderEmojis(db);
    let message = '没有要重标的';
    if (updated) {
        const shown = names.slice(0, 8).join('、');
        const extra = remaining ? `，还剩 ${remaining} 个` : '';
        message = shown ? `好，标了 ${updated} 个：${shown}${extra}` : `好，标了 ${updated} 个${extra}`;
    } else if (remaining) {
        message = skipped ? `这批没标上，还剩 ${remaining} 个` : `还剩 ${remaining} 个`;
    }
    return {updated, skipped, remaining, names, message};
}

async function writeRelabel(
    db: D1Database,
    row: EmojiRecord,
    labeled: {name?: string; description?: string; tags: string[]; category?: EmojiRecord['category']},
    meta: {mime: string | null; size: number | null; width: number | null; height: number | null},
): Promise<string> {
    const nextName = await claimUniqueEmojiName(
        db,
        desiredEmojiName(labeled),
        row.md5 ?? String(row.id),
        row.name,
    );
    await upsertEmoji(db, {
        existingId: row.id,
        name: nextName,
        description: labeled.description?.trim() || row.description,
        md5: row.md5,
        imgUrl: row.imgUrl,
        mime: meta.mime,
        category: labeled.category ?? row.category,
        tags: labeled.tags.length ? labeled.tags : row.tags,
        status: row.status,
        size: meta.size,
        width: meta.width,
        height: meta.height,
        source: row.source,
    });
    return nextName;
}

/** 指定一张重看。引用来的用 md5，不然用名字。 */
export async function emojiRelabelOne(
    env: Env,
    options: {md5?: string; name?: string},
): Promise<{message: string}> {
    if (!env.XBOT_DB) return {message: '库还没接上'};
    const db = env.XBOT_DB;
    let md5: string | null = null;
    try {
        md5 = options.md5 ? normalizeMd5(options.md5) : null;
    } catch {
        md5 = null;
    }
    const name = options.name?.trim();
    let row = md5 ? await getEmojiByMd5(db, md5) : null;
    if (!row && name) row = await getEmojiByName(db, name);
    if (!row) return {message: '没找着这张'};

    const nextName = await relabelFromImage(env, db, row);
    if (!nextName) return {message: '这张没标上'};
    return {message: nextName === row.name ? `还是${nextName}` : `好，改成${nextName}了`};
}

/** `#表情重标 摊手%`：这个开头的重新看图，一次 5 张。 */
export async function emojiRelabelPrefix(
    env: Env,
    prefix: string,
): Promise<{message: string}> {
    if (!env.XBOT_DB) return {message: '库还没接上'};
    const key = emojiPrefixKey(prefix);
    if (!key) return {message: '名字写在 % 前面，比如 #表情重标 摊手%'};
    const db = env.XBOT_DB;
    const rows = await listEmojisByPrefix(db, key);
    if (!rows.length) return {message: `没有${key}打头的`};

    const names: string[] = [];
    let looks = 0;
    for (const row of rows) {
        if (looks >= RELABEL_LOOKS) break;
        const seeUrl = pickDurableImageUrl(row.imgUrl);
        if (!seeUrl) continue;
        looks += 1;
        const nextName = await relabelFromImage(env, db, row);
        if (!nextName) continue;
        names.push(nextName);
    }

    const remaining = (await listEmojisByPrefix(db, key)).length;
    if (names.length) {
        const shown = names.slice(0, 8).join('、');
        const extra = remaining ? `，还剩 ${remaining} 个` : '';
        return {message: `好，标了 ${names.length} 个：${shown}${extra}`};
    }
    return {message: remaining ? `这批没标上，还剩 ${remaining} 个` : '这批没标上'};
}

export async function emojiSave(
    env: Env,
    options: {
        md5?: string;
        imgUrl?: string;
        name?: string;
        description?: string;
        tags?: string[];
        category?: string;
        status?: string;
        mime?: string;
        source?: string;
        width?: number;
        height?: number;
        size?: number;
    },
): Promise<EmojiPublicItem> {
    const db = requireDb(env);
    const md5 = normalizeMd5(options.md5);
    const inputImgUrl = options.imgUrl?.trim() ?? '';
    if (!md5 && !inputImgUrl) throw new Error('至少提供 md5 或 imgUrl 之一');

    const seed = md5 ?? inputImgUrl;
    const existing = md5
        ? await getEmojiByMd5(db, md5)
        : options.name?.trim()
            ? await getEmojiByName(db, options.name)
            : null;

    const desiredName = options.name?.trim() || existing?.name || fallbackEmojiName(seed);
    const name = await claimUniqueEmojiName(db, desiredName, seed, existing?.name);
    const category = normalizeEmojiStashCategory(options.category ?? existing?.category ?? 'misc');
    const fromOptions = normalizeTags(options.tags);
    const tags = fromOptions.length
        ? fromOptions
        : existing?.tags.length
            ? existing.tags
            : fallbackEmojiTags(category);
    const rehosted = inputImgUrl ? await tryRehost(inputImgUrl) : {imgUrl: '', mime: null};

    const record = await upsertEmoji(db, {
        existingId: existing?.id,
        name,
        description: options.description?.trim()
            || (existing?.description && /[\u4e00-\u9fff]/u.test(existing.description)
                ? existing.description
                : describeEmoji(name, tags, category)),
        md5: md5 ?? existing?.md5 ?? null,
        imgUrl: pickDurableImageUrl(rehosted.imgUrl, inputImgUrl, existing?.imgUrl),
        mime: options.mime?.trim() || rehosted.mime || existing?.mime || null,
        category,
        tags,
        status: options.status
            ? normalizeEmojiStatus(options.status)
            : existing?.status === 'disabled'
                ? 'disabled'
                : (existing?.status ?? 'active'),
        size: options.size ?? existing?.size ?? null,
        width: options.width ?? existing?.width ?? null,
        height: options.height ?? existing?.height ?? null,
        source: options.source?.trim() || existing?.source || 'agent',
    });
    return toPublic(record);
}

export async function emojiUpdate(
    env: Env,
    options: {
        md5?: string;
        name?: string;
        id?: number;
        newName?: string;
        description?: string;
        tags?: string[];
        category?: string;
        status?: string;
        mime?: string;
        imgUrl?: string;
        md5Value?: string;
        rejectNameClash?: boolean;
    },
): Promise<EmojiPublicItem> {
    const db = requireDb(env);
    const locatorMd5 = options.md5?.trim();
    const locatorName = options.name?.trim();
    const locatorId = options.id;
    if (!locatorMd5 && !locatorName && locatorId == null) {
        throw new Error('请用 md5、name 或 id 指定要改的条目');
    }

    let existing = locatorId != null ? await getEmojiById(db, locatorId) : null;
    if (!existing && locatorMd5) existing = await getEmojiByMd5(db, locatorMd5);
    if (!existing && locatorName) existing = await getEmojiByName(db, locatorName);
    if (!existing) throw new Error('未找到要修改的条目');

    const patchKeys = [
        options.newName,
        options.description,
        options.tags,
        options.category,
        options.status,
        options.mime,
        options.imgUrl,
        options.md5Value,
    ];
    if (patchKeys.every((value) => value === undefined)) {
        throw new Error('请至少提供一个要改的字段');
    }

    let nextName = existing.name;
    if (options.newName?.trim()) {
        if (options.rejectNameClash) {
            const held = await holdEmojiName(db, options.newName, existing.name);
            if (!held) throw new Error('这个名字有了');
            nextName = held;
        } else {
            nextName = await claimUniqueEmojiName(
                db,
                options.newName,
                existing.md5 ?? String(existing.id),
                existing.name,
            );
        }
    }

    let nextImgUrl = pickDurableImageUrl(existing.imgUrl);
    let nextMime = existing.mime;
    if (options.imgUrl?.trim()) {
        const source = options.imgUrl.trim();
        const rehosted = await tryRehost(source);
        nextImgUrl = pickDurableImageUrl(rehosted.imgUrl, source, existing.imgUrl);
        nextMime = options.mime?.trim() || rehosted.mime || existing.mime;
    } else if (options.mime?.trim()) {
        nextMime = options.mime.trim();
    }

    let nextMd5 = existing.md5;
    if (options.md5Value !== undefined) {
        nextMd5 = options.md5Value.trim() ? normalizeMd5(options.md5Value) : null;
    }

    const record = await upsertEmoji(db, {
        existingId: existing.id,
        name: nextName,
        description: options.description !== undefined
            ? options.description.trim()
            : options.tags !== undefined
                ? describeEmoji(nextName, options.tags !== undefined ? normalizeTags(options.tags) : existing.tags, options.category !== undefined ? options.category : existing.category)
                : existing.description,
        md5: nextMd5,
        imgUrl: nextImgUrl,
        mime: nextMime,
        category: options.category !== undefined
            ? normalizeEmojiStashCategory(options.category)
            : existing.category,
        tags: options.tags !== undefined ? normalizeTags(options.tags) : existing.tags,
        status: options.status !== undefined ? normalizeEmojiStatus(options.status) : existing.status,
        size: existing.size,
        width: existing.width,
        height: existing.height,
        source: existing.source,
    });
    return toPublic(record);
}

export type EmojiPickResult =
    | {ok: true; item: EmojiPublicItem}
    | {ok: false; reason: 'missing' | 'banned' | 'bad-category'};

export async function emojiPickByName(env: Env, name: string): Promise<EmojiPickResult> {
    const row = await getEmojiByName(requireDb(env), name);
    if (!row) return {ok: false, reason: 'missing'};
    if (row.status === 'disabled' || !row.md5) {
        return {ok: false, reason: row.status === 'disabled' ? 'banned' : 'missing'};
    }
    return {ok: true, item: toPublic(row)};
}

export async function emojiPickRandom(
    env: Env,
    options?: {category?: string; tag?: string},
): Promise<EmojiPickResult> {
    let category: string | undefined;
    if (options?.category) {
        const resolved = resolveEmojiStashCategoryToken(options.category);
        if (!resolved) return {ok: false, reason: 'bad-category'};
        category = resolved;
    }
    const row = await pickRandomEmoji(requireDb(env), {
        category,
        tag: options?.tag?.trim(),
    });
    if (!row?.md5) return {ok: false, reason: 'missing'};
    return {ok: true, item: toPublic(row)};
}

/** 能发的表情。禁用的留在库里，但不出现在列表里。 */
export async function emojiListActive(env: Env): Promise<EmojiRecord[]> {
    return listEmojis(requireDb(env));
}

/** 被禁用的表情，库里都还在。 */
export async function emojiListBanned(env: Env): Promise<EmojiRecord[]> {
    return listDisabledEmojis(requireDb(env));
}

/** 把禁用的表情恢复成可用。找不到返回 null。 */
export async function emojiRestore(
    env: Env,
    options: {md5?: string; name?: string},
): Promise<{name: string; already: boolean} | null> {
    const db = requireDb(env);
    let md5: string | null = null;
    try {
        md5 = options.md5 ? normalizeMd5(options.md5) : null;
    } catch {
        md5 = null;
    }
    const name = options.name?.trim();
    let existing = md5 ? await getEmojiByMd5(db, md5) : null;
    if (!existing && name) existing = await getEmojiByName(db, name);
    if (!existing) return null;
    if (existing.status === 'active') return {name: existing.name, already: true};
    await upsertEmoji(db, {
        existingId: existing.id,
        name: existing.name,
        description: existing.description,
        md5: existing.md5,
        imgUrl: pickDurableImageUrl(existing.imgUrl),
        mime: existing.mime,
        category: existing.category,
        tags: existing.tags,
        status: 'active',
        size: existing.size,
        width: existing.width,
        height: existing.height,
        source: existing.source,
    });
    return {name: existing.name, already: false};
}

export async function emojiBan(
    env: Env,
    options: {md5?: string; name?: string; imgUrl?: string},
): Promise<{name: string; already: boolean} | null> {
    const db = requireDb(env);
    let md5: string | null = null;
    try {
        md5 = options.md5 ? normalizeMd5(options.md5) : null;
    } catch {
        md5 = null;
    }
    const name = options.name?.trim();
    let existing = md5 ? await getEmojiByMd5(db, md5) : null;
    if (!existing && name) existing = await getEmojiByName(db, name);
    if (!existing) return null;
    if (existing.status === 'disabled') return {name: existing.name, already: true};
    await upsertEmoji(db, {
        existingId: existing.id,
        name: existing.name,
        description: existing.description,
        md5: existing.md5 ?? md5,
        imgUrl: pickDurableImageUrl(options.imgUrl, existing.imgUrl),
        mime: existing.mime,
        category: existing.category,
        tags: existing.tags,
        status: 'disabled',
        size: existing.size,
        width: existing.width,
        height: existing.height,
        source: existing.source,
    });
    return {name: existing.name, already: false};
}
