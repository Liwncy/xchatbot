import {normalizeEmojiStashCategory, type EmojiStashCategory} from './categories.js';
import {BLANK_EMOJI_BASES, emojiNameBase, isPlaceholderEmojiName, timestampEmojiName} from './names.js';
import {EMOJI_STATUSES, type EmojiRecord, type EmojiStatus} from './types.js';

interface EmojiRow {
    id: number;
    name: string;
    description: string | null;
    md5: string | null;
    img_url: string | null;
    mime: string | null;
    category: string | null;
    tags_json: string | null;
    status: string | null;
    size: number | null;
    width: number | null;
    height: number | null;
    source: string | null;
    created_at: number;
    updated_at: number;
}

let schemaReady: Promise<void> | undefined;

export async function ensureEmojiSchema(db: D1Database): Promise<void> {
    if (!schemaReady) {
        schemaReady = (async () => {
            await db.prepare(
                `CREATE TABLE IF NOT EXISTS emoji_stash (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL UNIQUE,
                    description TEXT NOT NULL DEFAULT '',
                    md5 TEXT UNIQUE,
                    img_url TEXT NOT NULL DEFAULT '',
                    mime TEXT,
                    category TEXT NOT NULL DEFAULT 'misc',
                    tags_json TEXT NOT NULL DEFAULT '[]',
                    status TEXT NOT NULL DEFAULT 'active',
                    size INTEGER,
                    width INTEGER,
                    height INTEGER,
                    source TEXT,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                )`,
            ).run();
            await db.prepare(
                'CREATE INDEX IF NOT EXISTS idx_emoji_stash_status_category ON emoji_stash(status, category)',
            ).run();
            await db.prepare(
                'CREATE INDEX IF NOT EXISTS idx_emoji_stash_created_at ON emoji_stash(created_at DESC)',
            ).run();
            await db.prepare(
                'CREATE INDEX IF NOT EXISTS idx_emoji_stash_updated_at ON emoji_stash(updated_at DESC)',
            ).run();
        })();
    }
    await schemaReady;
}

export function normalizeEmojiStatus(value: string | null | undefined): EmojiStatus {
    const normalized = (value ?? '').trim().toLowerCase();
    if (!normalized || normalized === 'ok') return 'active';
    if ((EMOJI_STATUSES as readonly string[]).includes(normalized)) {
        return normalized as EmojiStatus;
    }
    return 'active';
}

function parseTags(raw: string | null | undefined): string[] {
    if (!raw?.trim()) return [];
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (!Array.isArray(parsed)) return [];
        return parsed
            .map((tag) => String(tag).trim())
            .filter((tag) => tag.length > 0)
            .slice(0, 12);
    } catch {
        return [];
    }
}

function mapRow(row: EmojiRow): EmojiRecord {
    const name = row.name.trim().toLowerCase();
    return {
        id: row.id,
        name,
        description: (row.description ?? '').trim() || name,
        md5: row.md5?.trim().toLowerCase() || null,
        imgUrl: (row.img_url ?? '').trim(),
        mime: row.mime?.trim() || null,
        category: normalizeEmojiStashCategory(row.category ?? 'misc'),
        tags: parseTags(row.tags_json),
        status: normalizeEmojiStatus(row.status),
        size: typeof row.size === 'number' ? row.size : null,
        width: typeof row.width === 'number' ? row.width : null,
        height: typeof row.height === 'number' ? row.height : null,
        source: row.source?.trim() || null,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

async function emojiNameTaken(db: D1Database, name: string): Promise<boolean> {
    const row = await db.prepare('SELECT 1 AS ok FROM emoji_stash WHERE name = ? LIMIT 1')
        .bind(name)
        .first<{ok: number}>();
    return row != null;
}

/** 主人点名要这个名字。别人占用了就返回 null，不加时间戳。 */
export async function holdEmojiName(
    db: D1Database,
    desiredName: string,
    exceptName?: string,
): Promise<string | null> {
    await ensureEmojiSchema(db);
    const base = emojiNameBase(desiredName, exceptName || desiredName).toLowerCase();
    const except = exceptName?.trim().toLowerCase() || '';
    if (!base || base === except || !(await emojiNameTaken(db, base))) return base || null;
    return null;
}

/** 底座空着就用底座（正在改的那条不算占用）。占用了直接加时间戳，只查一次。 */
export async function claimUniqueEmojiName(
    db: D1Database,
    desiredName: string,
    seed: string,
    exceptName?: string,
): Promise<string> {
    await ensureEmojiSchema(db);
    const base = emojiNameBase(desiredName, seed);
    const except = exceptName?.trim().toLowerCase() || '';
    if (base === except || !(await emojiNameTaken(db, base))) return base;
    return timestampEmojiName(base);
}

async function placeholderNames(db: D1Database): Promise<string[]> {
    const names: string[] = [];
    const take = async (sql: string, ...binds: string[]): Promise<void> => {
        const rows = await db.prepare(sql).bind(...binds).all<{name: string}>();
        for (const row of rows.results ?? []) names.push(row.name);
    };
    await take('SELECT name FROM emoji_stash WHERE name = ?', '表情');
    await take("SELECT name FROM emoji_stash WHERE name LIKE ? ESCAPE '\\'", '表情\\_%');
    await take("SELECT name FROM emoji_stash WHERE name LIKE ? ESCAPE '\\'", 'emoji\\_%');
    await take("SELECT name FROM emoji_stash WHERE name >= 'e' AND name < 'f' AND length(name) = 33");
    for (const base of BLANK_EMOJI_BASES) {
        await take('SELECT name FROM emoji_stash WHERE name = ?', base);
        await take("SELECT name FROM emoji_stash WHERE name LIKE ? ESCAPE '\\'", `${base}\\_%`);
    }
    return names.filter((name) => isPlaceholderEmojiName(name));
}

export async function listPlaceholderEmojis(db: D1Database, limit: number): Promise<EmojiRecord[]> {
    await ensureEmojiSchema(db);
    const take = Math.min(Math.max(limit, 1), 80);
    const names = (await placeholderNames(db)).slice(0, take);
    const items: EmojiRecord[] = [];
    for (const name of names) {
        const row = await getEmojiByName(db, name);
        if (row) items.push(row);
    }
    return items;
}

function likeLiteral(value: string): string {
    return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** 名字以这个开头的，含它本身。`摊手%` 能匹配摊手、摊手猫、摊手_77。走名字索引。 */
export async function listEmojisByPrefix(db: D1Database, prefix: string): Promise<EmojiRecord[]> {
    await ensureEmojiSchema(db);
    const key = prefix.trim().toLowerCase();
    if (!key) return [];
    const matched = await db.prepare("SELECT name FROM emoji_stash WHERE name LIKE ? ESCAPE '\\' ORDER BY name")
        .bind(`${likeLiteral(key)}%`)
        .all<{name: string}>();
    const items: EmojiRecord[] = [];
    for (const name of (matched.results ?? []).map((row) => row.name)) {
        const row = await getEmojiByName(db, name);
        if (row?.name.startsWith(key)) items.push(row);
    }
    return items;
}

export async function countPlaceholderEmojis(db: D1Database): Promise<number> {
    await ensureEmojiSchema(db);
    return (await placeholderNames(db)).length;
}

export async function getEmojiByMd5(db: D1Database, md5: string): Promise<EmojiRecord | null> {
    await ensureEmojiSchema(db);
    const normalized = md5.trim().toLowerCase();
    if (!normalized) return null;
    const row = await db.prepare('SELECT * FROM emoji_stash WHERE md5 = ? LIMIT 1')
        .bind(normalized)
        .first<EmojiRow>();
    return row ? mapRow(row) : null;
}

export async function getEmojiByName(db: D1Database, name: string): Promise<EmojiRecord | null> {
    await ensureEmojiSchema(db);
    const normalized = name.trim().toLowerCase();
    if (!normalized) return null;
    const row = await db.prepare('SELECT * FROM emoji_stash WHERE name = ? LIMIT 1')
        .bind(normalized)
        .first<EmojiRow>();
    return row ? mapRow(row) : null;
}

export async function getEmojiById(db: D1Database, id: number): Promise<EmojiRecord | null> {
    await ensureEmojiSchema(db);
    const row = await db.prepare('SELECT * FROM emoji_stash WHERE id = ? LIMIT 1')
        .bind(id)
        .first<EmojiRow>();
    return row ? mapRow(row) : null;
}

export interface SearchEmojiOptions {
    query: string;
    category?: string;
    includeInactive?: boolean;
    limit?: number;
}

export async function searchEmojis(
    db: D1Database,
    options: SearchEmojiOptions,
): Promise<{total: number; items: EmojiRecord[]}> {
    await ensureEmojiSchema(db);
    const query = options.query.trim();
    const limit = Math.min(Math.max(options.limit ?? 5, 1), 30);
    const category = options.category ? normalizeEmojiStashCategory(options.category) : null;
    const includeInactive = Boolean(options.includeInactive);

    const where: string[] = [];
    const binds: unknown[] = [];
    if (!includeInactive) where.push("status = 'active'");
    if (category) {
        where.push('category = ?');
        binds.push(category);
    }
    if (query) {
        const like = `%${query.replace(/[%_]/g, '')}%`;
        where.push("(description LIKE ? OR name LIKE ? OR tags_json LIKE ? OR IFNULL(md5,'') LIKE ?)");
        binds.push(like, like, like, like);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const countRow = await db.prepare(`SELECT COUNT(*) AS cnt FROM emoji_stash ${whereSql}`)
        .bind(...binds)
        .first<{cnt: number}>();
    const result = await db.prepare(
        `SELECT * FROM emoji_stash ${whereSql} ORDER BY updated_at DESC, id DESC LIMIT ?`,
    ).bind(...binds, limit).all<EmojiRow>();

    return {
        total: Number(countRow?.cnt ?? 0),
        items: (result.results ?? []).map(mapRow),
    };
}

export async function listEmojis(
    db: D1Database,
    options?: {includeDisabled?: boolean; limit?: number},
): Promise<EmojiRecord[]> {
    await ensureEmojiSchema(db);
    const where = options?.includeDisabled ? '' : "WHERE status = 'active'";
    const order = 'ORDER BY category ASC, name ASC';
    if (options?.limit == null) {
        const result = await db.prepare(`SELECT * FROM emoji_stash ${where} ${order}`).all<EmojiRow>();
        return (result.results ?? []).map(mapRow);
    }
    const limit = Math.max(Math.floor(options.limit), 1);
    const result = await db.prepare(`SELECT * FROM emoji_stash ${where} ${order} LIMIT ?`)
        .bind(limit)
        .all<EmojiRow>();
    return (result.results ?? []).map(mapRow);
}

/** 被禁用的表情，走 (status, category) 索引。 */
export async function listDisabledEmojis(db: D1Database, limit = 200): Promise<EmojiRecord[]> {
    await ensureEmojiSchema(db);
    const result = await db.prepare(
        "SELECT * FROM emoji_stash WHERE status = 'disabled' ORDER BY category ASC, name ASC LIMIT ?",
    ).bind(Math.max(Math.floor(limit), 1)).all<EmojiRow>();
    return (result.results ?? []).map(mapRow);
}

export async function pickRandomEmoji(
    db: D1Database,
    options?: {category?: string; tag?: string},
): Promise<EmojiRecord | null> {
    await ensureEmojiSchema(db);
    const where = ["status = 'active'"];
    const binds: unknown[] = [];
    if (options?.category) {
        where.push('category = ?');
        binds.push(options.category);
    }
    if (options?.tag) {
        where.push('tags_json LIKE ?');
        binds.push(`%${options.tag.replace(/[%_]/g, '')}%`);
    }
    const row = await db.prepare(
        `SELECT * FROM emoji_stash WHERE ${where.join(' AND ')} ORDER BY RANDOM() LIMIT 1`,
    ).bind(...binds).first<EmojiRow>();
    return row ? mapRow(row) : null;
}

export interface UpsertEmojiInput {
    name: string;
    description: string;
    md5?: string | null;
    imgUrl?: string;
    mime?: string | null;
    category: EmojiStashCategory;
    tags: string[];
    status: EmojiStatus;
    size?: number | null;
    width?: number | null;
    height?: number | null;
    source?: string | null;
    existingId?: number;
}

export async function upsertEmoji(db: D1Database, input: UpsertEmojiInput): Promise<EmojiRecord> {
    await ensureEmojiSchema(db);
    const now = Date.now();
    const name = input.name.trim().toLowerCase();
    const md5 = input.md5?.trim().toLowerCase() || null;
    const description = input.description.trim();
    const imgUrl = (input.imgUrl ?? '').trim();
    const mime = input.mime?.trim() || null;
    const tagsJson = JSON.stringify(input.tags);
    const source = input.source?.trim() || null;

    let existing: EmojiRecord | null = null;
    if (input.existingId != null) existing = await getEmojiById(db, input.existingId);
    if (!existing && md5) existing = await getEmojiByMd5(db, md5);
    if (!existing && name) existing = await getEmojiByName(db, name);

    if (existing) {
        await db.prepare(
            `UPDATE emoji_stash SET
              name = ?, description = ?, md5 = ?, img_url = ?,
              mime = ?, category = ?, tags_json = ?, status = ?,
              size = ?, width = ?, height = ?, source = ?, updated_at = ?
             WHERE id = ?`,
        ).bind(
            name,
            description,
            md5,
            imgUrl,
            mime ?? existing.mime,
            input.category,
            tagsJson,
            input.status,
            input.size ?? existing.size,
            input.width ?? existing.width,
            input.height ?? existing.height,
            source ?? existing.source,
            now,
            existing.id,
        ).run();
        const updated = await getEmojiById(db, existing.id);
        if (!updated) throw new Error('emoji upsert 后读取失败');
        return updated;
    }

    const result = await db.prepare(
        `INSERT INTO emoji_stash (
            name, description, md5, img_url, mime, category, tags_json,
            status, size, width, height, source, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
        name,
        description,
        md5,
        imgUrl,
        mime,
        input.category,
        tagsJson,
        input.status,
        input.size ?? null,
        input.width ?? null,
        input.height ?? null,
        source,
        now,
        now,
    ).run();

    const id = Number(result.meta.last_row_id);
    const created = await getEmojiById(db, id);
    if (!created) throw new Error('emoji insert 后读取失败');
    return created;
}

/** 群内自动收：已有同 md5 / 同名就跳过，不读整表。 */
export async function insertEmojiIfNew(
    db: D1Database,
    input: {
        name: string;
        description: string;
        md5: string;
        imgUrl: string;
        category: EmojiStashCategory;
        tags: string[];
        source: string;
        mime?: string | null;
        size?: number | null;
        width?: number | null;
        height?: number | null;
    },
): Promise<boolean> {
    await ensureEmojiSchema(db);
    const now = Date.now();
    const result = await db.prepare(
        `INSERT OR IGNORE INTO emoji_stash (
            name, description, md5, img_url, mime, category, tags_json,
            status, size, width, height, source, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)`,
    ).bind(
        input.name.trim().toLowerCase(),
        input.description.trim(),
        input.md5.trim().toLowerCase(),
        (input.imgUrl ?? '').trim(),
        input.mime?.trim() || null,
        input.category,
        JSON.stringify(input.tags),
        input.size ?? null,
        input.width ?? null,
        input.height ?? null,
        input.source.trim(),
        now,
        now,
    ).run();
    return (result.meta.changes ?? 0) > 0;
}
