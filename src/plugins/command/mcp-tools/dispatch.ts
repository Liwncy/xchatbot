/**
 * 把 `#` 口令对上目录、调 MCP、收成框架回复。
 *
 * 加工具改 catalog.ts。这里只负责走流程：
 * 匹配 → 主人校验 → 填参 → 按 server 调 MCP → 收成 HandlerResponse。
 * 适配器再按通道发出去，这里不碰微信发送细节。
 *
 * 规则库对不上时 map 会返回 null，交给后面的 unknown 插件：`#` 后 10 个字及以内解释，超过 10 个字不回。
 */
import {callMcpTool, type McpToolResult} from '../../../mcp/client.js';
import {mapMcpResult} from '../../../mcp/map-result.js';
import {parseRepliesFromText} from '../../../core/outbound.js';
import {emojiLinkReply, isHandledReply, textReply, chatRecordReply, type ChatRecordItem, type HandlerResponse, type ReplyMessage} from '../../../core/reply.js';
import type {IncomingMessage} from '../../../core/message.js';
import type {Env} from '../../../types/env.js';
import type {ChannelAdapter} from '../../../adapter/types.js';
import {
    FALLBACK,
    isOwner,
    KEYWORDS,
    LOCAL,
    MCP_SERVERS,
    MENUS,
    PREFIX,
    SINGLES,
    VERBS,
    isMenuCommand,
    menuText,
    type CallCtx,
    type MapperName,
    type MatchedRoute,
    type RouteServer,
} from './catalog.js';
import {emojiGet, emojiRelabelOne, emojiRelabelPlaceholders, emojiRelabelPrefix, emojiSave, emojiSearch, emojiUpdate} from '../../../core/emoji-stash/index.js';
import {formatPeerList, peerBan, peerMatch, peerSave, peerSearch} from '../../../core/peer-roster/index.js';
import {runLlmConfig} from '../../../core/llm/index.js';
import {buildMemberCard} from '../../../core/member-card/index.js';
import {commandPoster} from './poster.js';

type MapFn = (result: McpToolResult, ctx: CallCtx, fallback: string) => HandlerResponse;

// ── 匹配 ──────────────────────────────────────────────

/** 更长的动词优先。`#修仙选1` 这种数字可紧贴动词。 */
export function matchVerb(command: string, verbs: string[]): {verb: string; tail: string} | null {
    const text = command.trim();
    if (!text) return null;
    const ranked = [...verbs].sort((left, right) => right.length - left.length || left.localeCompare(right, 'zh'));
    for (const verb of ranked) {
        if (text === verb) return {verb, tail: ''};
        if (!text.startsWith(verb)) continue;
        const rest = text.slice(verb.length);
        if (!rest || /^\s/u.test(rest) || /^[0-9]/u.test(rest)) {
            return {verb, tail: rest.trim()};
        }
        return {verb, tail: rest.trim()};
    }
    return null;
}

function resolveRoute(command: string): MatchedRoute | null {
    const text = command.trim();
    if (!text) return null;

    const localHit = matchVerb(text, LOCAL.flatMap((item) => item.verbs));
    if (localHit) {
        const route = LOCAL.find((item) => item.verbs.includes(localHit.verb));
        if (route) return {kind: 'local', route, ...localHit};
    }

    const verbHit = matchVerb(text, VERBS.flatMap((item) => item.verbs));
    if (verbHit) {
        const route = VERBS.find((item) => item.verbs.includes(verbHit.verb));
        if (route) return {kind: 'verb', route, ...verbHit};
    }

    const prefix = [...PREFIX]
        .sort((left, right) => right.prefix.length - left.prefix.length)
        .find((item) => text === item.prefix || text.startsWith(item.prefix));
    if (prefix) {
        return {kind: 'prefix', route: prefix, verb: prefix.prefix, tail: text.slice(prefix.prefix.length).trim()};
    }

    const keyword = KEYWORDS.find((item) => item.match(text));
    if (keyword) return {kind: 'keyword', route: keyword, verb: text, tail: ''};

    return {kind: 'fallback', route: FALLBACK, verb: text, tail: ''};
}

// ── 调 MCP ────────────────────────────────────────────

function envBinding(env: Env, key: string): string {
    const value = (env as unknown as Record<string, unknown>)[key];
    return typeof value === 'string' ? value.trim() : '';
}

function resolveMcpEndpoint(env: Env, server: RouteServer): {url: string; token?: string} | null {
    if (server === 'local') return {url: 'local'};
    const def = MCP_SERVERS[server];
    if (!def) return null;
    const url = envBinding(env, def.urlEnv) || def.fallbackUrl || '';
    if (!url) return null;
    const token = def.tokenEnv ? envBinding(env, def.tokenEnv) : '';
    return token ? {url, token} : {url};
}

function asLocalResult(value: unknown): McpToolResult {
    return {ok: true, raw: value, text: JSON.stringify(value)};
}

async function callLocalTool(env: Env, name: string, args: Record<string, unknown>): Promise<McpToolResult> {
    if (name === 'emoji_search') {
        return asLocalResult(await emojiSearch(env, {
            query: String(args.query ?? ''),
            category: typeof args.category === 'string' ? args.category : undefined,
            includeInactive: Boolean(args.includeInactive),
            limit: typeof args.limit === 'number' ? args.limit : undefined,
        }));
    }
    if (name === 'emoji_save') {
        return asLocalResult(await emojiSave(env, {
            md5: typeof args.md5 === 'string' ? args.md5 : undefined,
            imgUrl: typeof args.imgUrl === 'string' ? args.imgUrl : undefined,
            name: typeof args.name === 'string' ? args.name : undefined,
            description: typeof args.description === 'string' ? args.description : undefined,
            tags: Array.isArray(args.tags) ? args.tags.map((tag) => String(tag)) : undefined,
            category: typeof args.category === 'string' ? args.category : undefined,
            status: typeof args.status === 'string' ? args.status : undefined,
            mime: typeof args.mime === 'string' ? args.mime : undefined,
            source: typeof args.source === 'string' ? args.source : undefined,
            width: typeof args.width === 'number' ? args.width : undefined,
            height: typeof args.height === 'number' ? args.height : undefined,
            size: typeof args.size === 'number' ? args.size : undefined,
        }));
    }
    if (name === 'emoji_get') {
        const item = await emojiGet(env, {
            md5: typeof args.md5 === 'string' ? args.md5 : undefined,
            name: typeof args.name === 'string' ? args.name : undefined,
        });
        return asLocalResult(item ?? {found: false});
    }
    if (name === 'llm_config') {
        return asLocalResult(await runLlmConfig(env, String(args.tail ?? '')));
    }
    if (name === 'peer_search') {
        const items = await peerSearch(env, {
            scope: String(args.scope ?? ''),
            query: String(args.query ?? ''),
            includeInactive: Boolean(args.includeInactive),
        });
        return asLocalResult({items, reply: formatPeerList(items)});
    }
    if (name === 'peer_save') {
        const item = await peerSave(env, {
            scope: String(args.scope ?? ''),
            wxid: typeof args.wxid === 'string' ? args.wxid : undefined,
            name: String(args.name ?? ''),
            title: String(args.title ?? ''),
            about: typeof args.about === 'string' ? args.about : undefined,
            template: typeof args.template === 'string' ? args.template : undefined,
            mention: typeof args.mention === 'boolean' ? args.mention : undefined,
            platform: typeof args.platform === 'string' ? args.platform : undefined,
        });
        return asLocalResult({...item, reply: `记下了，下次${item.title}找${item.memberName}`});
    }
    if (name === 'peer_match') {
        return asLocalResult(await peerMatch(env, {
            scope: String(args.scope ?? ''),
            query: String(args.query ?? ''),
            id: typeof args.id === 'number' ? args.id : undefined,
            title: typeof args.title === 'string' ? args.title : undefined,
            name: typeof args.name === 'string' ? args.name : undefined,
            wxid: typeof args.wxid === 'string' ? args.wxid : undefined,
            platform: typeof args.platform === 'string' ? args.platform : undefined,
        }));
    }
    if (name === 'peer_ban') {
        const item = await peerBan(env, {
            scope: String(args.scope ?? ''),
            id: typeof args.id === 'number' ? args.id : undefined,
            wxid: typeof args.wxid === 'string' ? args.wxid : undefined,
            title: typeof args.title === 'string' ? args.title : undefined,
        });
        return asLocalResult(item ? {...item, reply: '好，不喊了'} : {found: false});
    }
    if (name === 'peer_profile') {
        const card = await buildMemberCard(env, {
            scope: String(args.scope ?? ''),
            wxid: String(args.wxid ?? ''),
            name: typeof args.name === 'string' ? args.name : undefined,
            platform: String(args.platform ?? ''),
        });
        return asLocalResult({reply: card.reply});
    }
    if (name === 'emoji_relabel') {
        const prefix = typeof args.prefix === 'string' ? args.prefix : '';
        if (prefix) return asLocalResult(await emojiRelabelPrefix(env, prefix));
        const md5 = typeof args.md5 === 'string' ? args.md5 : '';
        const emojiName = typeof args.name === 'string' ? args.name : '';
        if (md5 || emojiName) return asLocalResult(await emojiRelabelOne(env, {md5, name: emojiName}));
        return asLocalResult(await emojiRelabelPlaceholders(env, {limit: 5}));
    }
    if (name === 'emoji_update') {
        try {
            const item = await emojiUpdate(env, {
                md5: typeof args.md5 === 'string' ? args.md5 : undefined,
                name: typeof args.name === 'string' ? args.name : undefined,
                id: typeof args.id === 'number' ? args.id : undefined,
                newName: typeof args.newName === 'string' ? args.newName : undefined,
                description: typeof args.description === 'string' ? args.description : undefined,
                tags: Array.isArray(args.tags) ? args.tags.map((tag) => String(tag)) : undefined,
                category: typeof args.category === 'string' ? args.category : undefined,
                status: typeof args.status === 'string' ? args.status : undefined,
                mime: typeof args.mime === 'string' ? args.mime : undefined,
                imgUrl: typeof args.imgUrl === 'string' ? args.imgUrl : undefined,
                md5Value: typeof args.md5Value === 'string' ? args.md5Value : undefined,
                rejectNameClash: args.rejectNameClash === true,
            });
            const renamed = typeof args.newName === 'string' && item.name !== args.name;
            return asLocalResult({message: renamed ? `好，改成${item.name}了` : '好，改了'});
        } catch (error) {
            const text = error instanceof Error ? error.message : '';
            if (text === '这个名字有了') return asLocalResult({message: text});
            if (text === '未找到要修改的条目') return asLocalResult({message: '没找着这张'});
            throw error;
        }
    }
    throw new Error(`local tool missing: ${name}`);
}

async function callServerMcp(
    env: Env,
    server: RouteServer,
    name: string,
    args: Record<string, unknown>,
): Promise<McpToolResult> {
    if (server === 'local') return callLocalTool(env, name, args);
    const endpoint = resolveMcpEndpoint(env, server);
    if (!endpoint) throw new Error(`MCP server not configured: ${server}`);
    return callMcpTool(endpoint.url, {
        name,
        arguments: args,
    }, {token: endpoint.token});
}

// ── 收成 HandlerResponse ──────────────────────────────

function asRecord(raw: unknown): Record<string, unknown> | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    return raw as Record<string, unknown>;
}

function str(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}

function clip(text: string, max = 1800): string {
    const raw = text.trim();
    if (raw.length <= max) return raw;
    return `${raw.slice(0, max)}\n……后面略了`;
}

function pickUrl(raw: Record<string, unknown> | null, keys: string[]): string {
    if (!raw) return '';
    for (const key of keys) {
        const value = str(raw[key]);
        if (/^https?:\/\//iu.test(value)) return value;
    }
    return '';
}

function listNames(items: unknown, nameKeys: string[], limit = 8): string[] {
    if (!Array.isArray(items)) return [];
    const lines: string[] = [];
    for (const item of items.slice(0, limit)) {
        const row = asRecord(item);
        if (!row) continue;
        const name = nameKeys.map((key) => str(row[key])).find(Boolean);
        if (name) lines.push(name);
    }
    return lines;
}

function rewriteHelpHash(response: HandlerResponse, from: string, to: string): HandlerResponse {
    if (!response || isHandledReply(response)) return response;
    const rewrite = (item: ReplyMessage): ReplyMessage => {
        if (item.type !== 'text') return item;
        return textReply(item.content.replaceAll(from, to));
    };
    if (Array.isArray(response)) return response.map(rewrite);
    return rewrite(response);
}

const voice: MapFn = (result) => {
    const raw = asRecord(result.raw);
    const url = pickUrl(raw, ['url', 'audioUrl', 'audio_url']);
    if (!url) return mapMcpResult(result, '没念出来，再试下');
    const duration = typeof raw?.duration === 'number' && raw.duration > 0
        ? String(Math.round(raw.duration))
        : '';
    const format = str(raw?.format) || 'wav';
    return parseRepliesFromText(duration ? `audio:${url}|${duration}|${format}` : `audio:${url}||${format}`);
};

const image: MapFn = (result) => {
    const raw = asRecord(result.raw);
    const url = pickUrl(raw, ['url', 'imgUrl', 'imageUrl', 'img_url', 'image_url']);
    if (url) return parseRepliesFromText(`image:${url}`);
    return mapMcpResult(result, '没画成，再试下');
};

const video: MapFn = (result) => {
    const raw = asRecord(result.raw);
    const status = str(raw?.status);
    if (status && status !== 'completed') return textReply('还没做好，过会再 #查视频');
    const url = pickUrl(raw, ['videoUrl', 'url', 'playUrl']);
    const cover = pickUrl(raw, ['coverUrl', 'cover', 'picUrl', 'thumbUrl']);
    if (url) return parseRepliesFromText(cover ? `video:${url}|${cover}` : `video:${url}`);
    const imageUrl = pickUrl(raw, ['imageUrl']);
    if (imageUrl) return parseRepliesFromText(`image:${imageUrl}`);
    return mapMcpResult(result, '没弄成，再试下');
};

const parseVideo: MapFn = (result) => {
    const raw = asRecord(result.raw);
    const url = pickUrl(raw, ['videoUrl', 'url', 'playUrl']);
    const cover = pickUrl(raw, ['coverUrl', 'cover', 'picUrl']);
    const title = str(raw?.title);
    if (!url) return mapMcpResult(result, '这条解析不了');
    const replies = parseRepliesFromText(cover ? `video:${url}|${cover}` : `video:${url}`);
    return title ? [textReply(title), ...(Array.isArray(replies) ? replies : [replies])] : replies;
};

const videoJob: MapFn = (result) => {
    const raw = asRecord(result.raw);
    const id = str(raw?.videoId) || str(raw?.id);
    if (id) return textReply(`交出去了，过会 #查视频 ${id}`);
    return mapMcpResult(result, '没交出去，再试下');
};

const reply: MapFn = (result) => {
    const raw = asRecord(result.raw);
    const text = str(raw?.reply) || result.replyText || result.text;
    if (text) return parseRepliesFromText(text);
    return textReply('这次没查到');
};

const search: MapFn = (result) => {
    const raw = asRecord(result.raw);
    const results = raw?.results ?? raw?.items;
    const lines = listNames(results, ['title'], 5).map((title, index) => {
        const row = asRecord(Array.isArray(results) ? results[index] : null);
        const url = pickUrl(row, ['url']);
        return url ? `${index + 1}. ${title}\n${url}` : `${index + 1}. ${title}`;
    });
    if (lines.length) return textReply(lines.join('\n\n'));
    return mapMcpResult(result, '没搜到');
};

const poem: MapFn = (result) => {
    const raw = asRecord(result.raw);
    const poems = Array.isArray(raw?.poems) ? raw.poems : raw ? [raw] : [];
    const first = asRecord(poems[0]);
    if (!first) return mapMcpResult(result, '没找着诗');
    const title = str(first.title) || str(first.name);
    const author = str(first.author);
    const content = str(first.content) || str(first.paragraphs);
    const head = [title, author].filter(Boolean).join(' · ');
    return textReply(clip([head, content].filter(Boolean).join('\n')));
};

const ticket: MapFn = (result) => {
    const raw = asRecord(result.raw);
    const trains = raw?.trains;
    if (!Array.isArray(trains) || trains.length === 0) return textReply('没查到符合条件的车次');
    const lines = trains.slice(0, 8).map((item) => {
        const row = asRecord(item);
        if (!row) return '';
        return [str(row.trainNumber) || str(row.number), str(row.from) || str(row.start), str(row.to) || str(row.end), str(row.startTime), str(row.duration)]
            .filter(Boolean)
            .join(' ');
    }).filter(Boolean);
    return textReply(lines.join('\n') || '没查到符合条件的车次');
};

const humanStart: MapFn = (result) => {
    const raw = asRecord(result.raw);
    if (str(raw?.status) === 'error') return textReply('没弄成，再试下');
    const url = pickUrl(raw, ['url']);
    if (!url) return textReply('没弄成，再试下');
    const name = str(raw?.targetName);
    const title = str(raw?.title) || '你是人类吗？';
    const description = str(raw?.description) || '三分钟内点开，证明下自己是人';
    const pic = pickUrl(raw, ['picUrl']);
    const hello = name ? `${name}，来证明下自己是人，三分钟哈` : '来证明下自己是人，三分钟哈';
    return [textReply(hello), ...parseRepliesFromText(`link:${title}|${description}|${url}|${pic}`)];
};

const humanStatus: MapFn = (result) => {
    const raw = asRecord(result.raw);
    const status = str(raw?.status);
    if (status === 'human') return textReply('是人');
    if (status === 'bot' || status === 'expired') return textReply('不是人类');
    if (status === 'pending') return textReply('还在等他点');
    if (status === 'empty') return textReply('还没做过');
    return textReply('这会儿还没结果');
};

const time: MapFn = (result) => {
    const iso = result.text?.trim() || '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return textReply('这会儿对不上点');
    const text = new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
    }).format(date).replace(/\//gu, '-');
    return textReply(`现在 ${text}`);
};

const adventure: MapFn = (result) => {
    const raw = asRecord(result.raw);
    const spoken = str(raw?.replyText) || result.replyText || str(raw?.message) || str(raw?.text);
    if (spoken) return textReply(spoken);
    const status = str(raw?.status);
    if (status === 'none') return textReply('这会儿没有在探的剧情');
    const step = raw?.currentStep;
    const total = raw?.totalSteps;
    if (step && total) return textReply(`探到 ${step}/${total} 了`);
    return mapMcpResult(result, '这会儿没有在探的剧情');
};

const report: MapFn = (result) => {
    const raw = asRecord(result.raw);
    const spoken = str(raw?.report);
    if (result.ok && spoken) {
        const rawLines = Array.isArray(raw?.lines) ? raw.lines : [];
        const lines = rawLines.map((line) => str(line)).filter((line) => line.length > 0);
        if (spoken.length <= REPORT_TEXT_LIMIT) return textReply(spoken);
        return matchCard(spoken, lines.length > 0 ? lines : spoken.split('\n'));
    }
    const message = result.text?.trim() ?? '';
    if (message && !message.startsWith('{') && !message.startsWith('[')) return textReply(clip(message));
    return textReply('没查到，再试下');
};

/** 超过这个字数就不适合塞进一条微信文本，改用聊天记录卡片。 */
const REPORT_TEXT_LIMIT = 1500;
const CARD_NICKNAME = '赛事';

function matchCard(report: string, lines: string[]): HandlerResponse {
    const items: ChatRecordItem[] = [];
    let stamp = Date.now() - lines.length * 1000;
    let buffer: string[] = [];
    const flush = () => {
        if (buffer.length === 0) return;
        const content = buffer.join('\n').trim();
        buffer = [];
        if (!content) return;
        items.push({type: 'text', nickname: CARD_NICKNAME, content, timestampMs: stamp});
        stamp += 1000;
    };
    for (const line of lines) {
        // 长列表按 20 行一段，避免一条聊天气泡过长。
        if (buffer.length >= 20) flush();
        buffer.push(line);
    }
    flush();
    const title = report.split('\n')[0]?.trim() || '赛事';
    return [textReply(title), chatRecordReply(items, {title})];
}

const emojiUrl: MapFn = (result) => {
    const raw = asRecord(result.raw);
    const first = asRecord(Array.isArray(raw?.items) ? raw.items[0] : null);
    const url = pickUrl(first, ['url']);
    if (!url) return textReply('没找着');
    const name = str(first?.name);
    const emotion = str(first?.emotion);
    const tags = [emotion, '肥鱼'].filter((item, index, list) => item && list.indexOf(item) === index);
    return emojiLinkReply(url, {stashName: name || undefined, stashTags: tags});
};

const emoji: MapFn = (result) => {
    const raw = asRecord(result.raw);
    const items = raw?.items ?? raw?.results ?? (raw?.found === false ? [] : raw ? [raw] : []);
    const first = asRecord(Array.isArray(items) ? items[0] : items);
    if (!first) return textReply('没找着');
    if (str(first.status) === 'disabled') return textReply('这张禁了');
    const md5 = str(first.md5);
    const url = pickUrl(first, ['imgUrl', 'imageUrl', 'url']);
    if (md5) return parseRepliesFromText(url ? `emoji:${md5}|${url}` : `emoji:${md5}`);
    if (url) return parseRepliesFromText(`image:${url}`);
    return textReply(str(first.name) || '好了');
};

const json: MapFn = (result) => {
    const raw = asRecord(result.raw);
    if (!raw) return mapMcpResult(result, '这次没弄成，再试下');
    if (raw.found === false) return textReply('没找着这条');
    if (raw.deleted === false) return textReply('没删掉');
    if (raw.updated === false) return textReply('没改成');
    if (raw.saved === false) return textReply('没存上');
    const outbound = str(raw.outbound);
    if (outbound) {
        const spoken = str(raw.reply);
        return parseRepliesFromText(spoken ? `${spoken}\n${outbound}` : outbound);
    }
    const spoken = str(raw.result) || str(raw.reply) || str(raw.message);
    if (spoken && raw.total == null && raw.rules == null) return textReply(clip(spoken));
    for (const key of ['items', 'topics', 'list', 'candidates', 'hits', 'results', 'platforms']) {
        const names = listNames(raw[key], ['title', 'name', 'query', 'word', 'text']);
        if (names.length) return textReply(names.join('\n'));
    }
    const total = raw.total;
    if (typeof total === 'number') {
        const names = listNames(raw.rules, ['name', 'id'], 8);
        if (!names.length) return textReply('没搜到');
        return textReply(`找到 ${total} 条：\n${names.join('\n')}`);
    }
    const id = str(raw.ruleId) || str(asRecord(raw.rule)?.id);
    if (raw.saved === true) return textReply(id ? `记下了，还是测试中：${id}` : '记下了，还是测试中');
    if (raw.updated === true) return textReply(id ? `改好了：${id}` : '改好了');
    if (raw.deleted === true) return textReply(id ? `删了：${id}` : '删了');
    if (raw.found === true) return textReply(id ? `在，id 是 ${id}` : '在');
    if (raw.valid === false) return textReply('这份规则过不了');
    if (raw.valid === true) return textReply('这份能过');
    return textReply(clip(JSON.stringify(raw)));
};

/** 规则库：对不上返回 null，让 unknown 插件接手。 */
function mapRuleExecute(result: McpToolResult): HandlerResponse {
    type RuleParam = {name?: string; description?: string};
    type RuleMeta = {
        title?: string;
        description?: string;
        picUrl?: string;
        voiceFormat?: number;
        voiceDurationMs?: number;
        appType?: number;
    };
    type RuleRaw = {
        matched?: boolean;
        missingParams?: RuleParam[];
        kind?: string;
        value?: string;
        error?: string;
        meta?: RuleMeta;
    };

    const raw = asRecord(result.raw) as RuleRaw | null;
    if (!raw || raw.matched === false) return null;
    if (raw.missingParams?.length) {
        const need = raw.missingParams
            .map((item) => item.description?.trim() || item.name?.trim())
            .filter(Boolean)
            .join('、');
        return textReply(need ? `还差${need}，补上再发一遍` : '还缺点东西，补上再发一遍');
    }
    if (raw.error) return textReply('这次没弄成，再试下');

    const kind = raw.kind;
    const value = (raw.value ?? '').trim();
    const meta = raw.meta;
    if (/^(image|video|audio|voice|link|music|emoji|app):/iu.test(value)) {
        return parseRepliesFromText(value);
    }
    if (!value && kind !== 'app') return textReply('这次没弄成，再试下');
    if (kind === 'image') return parseRepliesFromText(`image:${value}`);
    if (kind === 'video') return parseRepliesFromText(`video:${value}`);
    if (kind === 'voice') {
        const seconds = meta?.voiceDurationMs == null ? '' : String(Math.round(meta.voiceDurationMs / 1000));
        const format = meta?.voiceFormat == null ? '' : String(meta.voiceFormat);
        return parseRepliesFromText(`audio:${value}|${seconds}|${format}`);
    }
    if (kind === 'link') {
        const title = meta?.title?.trim() || '看看这个';
        const desc = meta?.description?.trim() || '';
        const pic = meta?.picUrl?.trim() || '';
        return parseRepliesFromText(`link:${title}|${desc}|${value}|${pic}`);
    }
    if (kind === 'app') {
        if (/^app:\d+\s+</iu.test(value)) return parseRepliesFromText(value);
        const appType = meta?.appType ?? 19;
        return parseRepliesFromText(`app:${appType} ${value}`);
    }
    if (kind === 'raw') {
        const looksJson = value.startsWith('{') || value.startsWith('[');
        return textReply(looksJson ? '好了 👌' : value);
    }
    return parseRepliesFromText(value);
}

const MAPPERS: Record<MapperName, MapFn> = {
    text: (result) => mapMcpResult(result, '这次没弄成，再试下'),
    image,
    video,
    reply,
    'plain-reply': (result, _ctx, fallback) => textReply((result.ok && str(asRecord(result.raw)?.reply)) || fallback),
    search,
    poem,
    ticket,
    'human-start': humanStart,
    'human-status': humanStatus,
    rule: (result) => mapRuleExecute(result),
    time,
    json,
    adventure,
    'video-job': videoJob,
    'parse-video': parseVideo,
    emoji,
    'emoji-url': emojiUrl,
    voice,
    report,
};

// ── 入口 ──────────────────────────────────────────────

function catalogReply(): HandlerResponse {
    const groups = Object.keys(MENUS).map((prefix) => `#${prefix}`);
    const singles = SINGLES.map((item) => `#${item.verb}`);
    return textReply([
        '分组看：',
        groups.join('  '),
        '',
        '单个的：',
        singles.join('  '),
        '',
        '发 #前缀 看这一组。玩法照旧：#修仙状态 #庄园浇水 #猫娘 #八字测算',
    ].join('\n'));
}

export async function dispatchMcpCommand(
    command: string,
    message: IncomingMessage,
    env: Env,
    adapter?: ChannelAdapter,
): Promise<HandlerResponse> {
    const menu = isMenuCommand(command);
    if (menu) {
        if (menu === '规则' && !isOwner(message, env)) return textReply('这事只有主人能定');
        return textReply(menuText(menu));
    }
    const matched = resolveRoute(command);
    if (!matched) return null;
    const ctx: CallCtx = {
        command,
        verb: matched.verb,
        tail: matched.tail,
        message,
        env,
        adapter,
    };
    if (matched.kind === 'local') {
        if (matched.route.local === 'poster') {
            if (matched.tail) return null;
            return commandPoster(env);
        }
        return catalogReply();
    }

    const route = matched.route;
    if ('ownerOnly' in route && route.ownerOnly && !isOwner(message, env)) {
        return textReply('这事只有主人能定');
    }

    if ('gate' in route && route.gate) {
        const verdict = await route.gate(ctx);
        if (verdict !== true) return verdict;
    }

    const prepared = await route.args(ctx);
    if (!prepared.ok) return textReply(prepared.hint);

    const server = route.server ?? 'cf';
    if (!resolveMcpEndpoint(env, server)) {
        return textReply('这路还没接通');
    }

    let args = prepared.args;
    try {
        const result = await callServerMcp(env, server, route.tool, args);
        if ('onResult' in route && route.onResult) {
            await route.onResult(ctx, result).catch(() => undefined);
        }
        const mapped = MAPPERS[route.map](result, ctx, route.fail);
        if (matched.kind === 'prefix' && matched.route.helpRewrite) {
            const [from, to] = matched.route.helpRewrite;
            return rewriteHelpHash(mapped, from, to);
        }
        return mapped;
    } catch {
        return textReply(route.fail);
    }
}
