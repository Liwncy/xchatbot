/**
 * `#` 快捷口令目录。加工具主要改这一个文件。
 *
 * 匹配顺序：
 * 1. 本地口令（#工具）
 * 2. 动词（#图像画图、#搜索网页…，四个字，更长的优先）
 * 3. 前缀玩法（#修仙*、#庄园*、#猫娘*）
 * 4. 关键词表（#八字测算…，词在 keywords.ts）
 * 5. 其余交给规则库；对不上的，`#` 后 10 个字及以内解释，超过 10 个字不回
 *
 * 每条口令：verbs/prefix → 哪台 MCP → 工具名 → 怎么填参 → 哪种出口。
 * 不写 server 就打 `cf`（自家 cf-mcp-tools）。加别人的服务：
 * 1. 下面 MCP_SERVERS 登记 url/token 的 env 键
 * 2. wrangler 配上这对绑定（token 用 secret）
 * 3. 口令上写 `server: '那个键'`
 * 返回形状和现有工具差太多时，再在 dispatch.ts 加 mapper。
 */
import type {ChannelAdapter} from '../../../adapter/types.js';
import {resolveBotId, resolveOwnerId} from '../../../core/bot.js';
import type {IncomingMessage} from '../../../core/message.js';
import type {HandlerResponse} from '../../../core/reply.js';
import type {Env} from '../../../types/env.js';
import {parseEmojiRevise} from '../../../core/emoji-stash/revise.js';
import {matchXuanxueCommand, xuanxueText} from './keywords.js';
import type {McpToolResult} from '../../../mcp/client.js';
import {nekoGate, syncNekoOwnerFromResult} from './neko-gate.js';
import {boardPick, openBoardItem, openMatchQuery, rememberMatchBoard} from './match-board.js';
import {resolveAvscanEmoji} from './avscan.js';

export type CallCtx = {
    command: string;
    verb: string;
    tail: string;
    message: IncomingMessage;
    env: Env;
    /** 当前通道的适配器。口令要用平台能力（比如查群主）时从这里问，没有就当做不到。 */
    adapter?: ChannelAdapter;
};

export type ArgsResult =
    | {ok: true; args: Record<string, unknown>}
    | {ok: false; hint: string};

/** MCP 入口。地址和 token 只放 env，不要写进口令表。 */
export type McpServerDef = {
    urlEnv: string;
    tokenEnv?: string;
    fallbackUrl?: string;
};

export const MCP_SERVERS = {
    cf: {
        urlEnv: 'MCP_TOOLS_URL',
        tokenEnv: 'MCP_TOOLS_TOKEN',
        fallbackUrl: 'https://mcp.lwcfworker.dpdns.org/mcp',
    },
} as const satisfies Record<string, McpServerDef>;

export type McpServerId = keyof typeof MCP_SERVERS;
export type RouteServer = McpServerId | 'local';

/** 把 MCP 返回收成哪类框架回复，实现见 dispatch.ts。 */
export type MapperName =
    | 'text'
    | 'image'
    | 'video'
    | 'reply'
    | 'plain-reply'
    | 'search'
    | 'poem'
    | 'ticket'
    | 'human-start'
    | 'human-status'
    | 'rule'
    | 'time'
    | 'json'
    | 'adventure'
    | 'video-job'
    | 'parse-video'
    | 'emoji'
    | 'emoji-url'
    | 'voice'
    | 'report';

type RouteBase = {
    /** 不写则打 `cf`。`local` 走本 Worker，不经过公共 MCP。 */
    server?: RouteServer;
    tool: string;
    ownerOnly?: boolean;
    /**
     * 调工具前的前置关卡。返回 true 放行；返回回复就直接发这个；返回 null 当没这个口令。
     * 用来做按群开关这类需要查 KV 的判断。
     */
    gate?: (ctx: CallCtx) => Promise<true | HandlerResponse>;
    /**
     * 调用成功后、收成回复前的副作用，比如把回包里的状态记进缓存。
     * 它出错不影响回复。
     */
    onResult?: (ctx: CallCtx, result: McpToolResult) => Promise<void>;
    fail: string;
    args: (ctx: CallCtx) => ArgsResult | Promise<ArgsResult>;
    map: MapperName;
};

export type VerbRoute = RouteBase & {verbs: string[]};
export type LocalRoute = {verbs: string[]; local: 'catalog' | 'poster'; ownerOnly?: boolean};
export type PrefixRoute = RouteBase & {prefix: string; helpRewrite?: [string, string]};
export type KeywordRoute = RouteBase & {match: (command: string) => boolean};
export type FallbackRoute = RouteBase;

export type MatchedRoute =
    | {kind: 'verb'; route: VerbRoute; verb: string; tail: string}
    | {kind: 'local'; route: LocalRoute; verb: string; tail: string}
    | {kind: 'prefix'; route: PrefixRoute; verb: string; tail: string}
    | {kind: 'keyword'; route: KeywordRoute; verb: string; tail: string}
    | {kind: 'fallback'; route: FallbackRoute; verb: string; tail: string};

function need(hint: string): ArgsResult {
    return {ok: false, hint};
}

function ok(args: Record<string, unknown>): ArgsResult {
    return {ok: true, args};
}

export function isOwner(message: IncomingMessage, env: Env): boolean {
    const ownerId = resolveOwnerId(env, message.platform);
    return Boolean(ownerId && message.senderId.trim() === ownerId);
}

export function identityArgs(ctx: CallCtx): Record<string, string> {
    return {
        platform: ctx.message.platform,
        userId: ctx.message.senderId,
        userName: ctx.message.senderName ?? '',
        requestId: `${ctx.message.platform}:${ctx.message.messageId}`,
    };
}

/** 通道上的人。规则维护走这里，platform 用这条消息的通道。 */
function channelCaller(ctx: CallCtx): {platform: string; userId: string} {
    return {platform: ctx.message.platform, userId: ctx.message.senderId.trim()};
}

function firstHttpUrl(text: string): string {
    const match = /https?:\/\/\S+/iu.exec(text);
    return match?.[0]?.replace(/[)\]}>，。！？,.]+$/u, '') ?? '';
}

function xmlTagText(xml: string, tag: string): string {
    const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i').exec(xml);
    return match?.[1]?.replace(/<[^>]+>/gu, '').trim() ?? '';
}

function stripQuotedSenderPrefix(text: string): string {
    const separatorIndex = text.indexOf(':\n');
    if (separatorIndex <= 0 || separatorIndex > 80) return text;
    return text.slice(separatorIndex + 2).trim() || text;
}

/** 引用消息里能当口令参数的正文。不要用 quote.title，那是自己刚打的字。 */
export function quotedArgText(message: IncomingMessage): string {
    const raw = message.quote?.referContent?.trim() ?? '';
    if (!raw) return '';
    if (!raw.includes('<')) return stripQuotedSenderPrefix(raw);
    return xmlTagText(raw, 'title') || xmlTagText(raw, 'des') || xmlTagText(raw, 'desc');
}

function argText(ctx: CallCtx): string {
    return ctx.tail.trim() || quotedArgText(ctx.message);
}

function mediaUrl(message: IncomingMessage, tail: string): string {
    return firstHttpUrl(tail)
        || message.media?.publicUrl?.trim()
        || message.media?.url?.trim()
        || message.quote?.media?.publicUrl?.trim()
        || message.quote?.media?.url?.trim()
        || firstHttpUrl(message.quote?.title ?? '')
        || firstHttpUrl(message.quote?.referContent ?? '');
}

function md5Of(text: string): string {
    const match = /\b([0-9a-f]{32})\b/iu.exec(text.trim());
    return match?.[1]?.toLowerCase() ?? '';
}

function mediaMd5(message: IncomingMessage, tail: string): string {
    const fromMedia = message.media?.md5?.trim().toLowerCase()
        || message.quote?.media?.md5?.trim().toLowerCase()
        || '';
    if (/^[0-9a-f]{32}$/u.test(fromMedia)) return fromMedia;
    return md5Of(tail)
        || md5Of(message.quote?.referContent ?? '')
        || md5Of(message.rawXml ?? '');
}

function verifyTarget(message: IncomingMessage, env: Env): {id: string; name: string} {
    const botId = resolveBotId(env, message.platform);
    const other = (message.mentions ?? []).find((item) => item.id.trim() && item.id.trim() !== botId);
    if (other) return {id: other.id.trim(), name: other.name?.trim() || other.id.trim()};
    return {id: message.senderId.trim(), name: message.senderName?.trim() || message.senderId.trim()};
}

function ruleContext(message: IncomingMessage): Record<string, string> {
    return {
        from: message.senderId,
        senderName: message.senderName ?? '',
        messageId: message.messageId,
        roomId: message.source === 'group' ? message.chatId : '',
    };
}

function parseJsonObject(raw: string): Record<string, unknown> | null {
    const text = raw.trim();
    if (!text.startsWith('{')) return null;
    try {
        const parsed = JSON.parse(text) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
        return parsed as Record<string, unknown>;
    } catch {
        return null;
    }
}

function parsePairs(raw: string): Record<string, string> {
    const params: Record<string, string> = {};
    for (const part of raw.trim().split(/\s+/u).filter(Boolean)) {
        const split = part.indexOf('=');
        if (split <= 0) continue;
        const key = part.slice(0, split).trim();
        const value = part.slice(split + 1).trim();
        if (key && value) params[key] = value;
    }
    return params;
}

function promptArg(field: string, hint: string) {
    return (ctx: CallCtx): ArgsResult => {
        const text = argText(ctx);
        return text ? ok({[field]: text}) : need(hint);
    };
}

function drawArgs(ctx: CallCtx): ArgsResult {
    return promptArg('prompt', `画什么写后面，也可以先引用那条再发 #${ctx.verb}`)(ctx);
}

function voiceListArgs(ctx: CallCtx): ArgsResult {
    const parts = ctx.tail.split(/\s+/u).filter(Boolean);
    const last = parts.at(-1) ?? '';
    let page = 1;
    let query = ctx.tail.trim();
    if (parts.length && /^\d+$/u.test(last)) {
        page = Math.max(1, Number(last));
        query = parts.slice(0, -1).join(' ');
    }
    return ok({
        ...(query ? {query} : {}),
        ...(page > 1 ? {page} : {}),
    });
}

function speechArgs(ctx: CallCtx): ArgsResult {
    const quoted = quotedArgText(ctx.message);
    const tail = ctx.tail.trim();
    const parts = tail.split(/\s+/u).filter(Boolean);
    const voice = parts[0] ?? '';

    if (quoted && parts.length <= 1) {
        return voice
            ? ok({text: quoted, voice, fallbackText: quoted})
            : ok({text: quoted});
    }
    if (parts.length >= 2) {
        return ok({text: parts.slice(1).join(' '), voice, fallbackText: tail});
    }
    if (tail) return ok({text: tail});
    return need(`要念的字写后面，也可以先引用那条再发 #${ctx.verb}`);
}

function judgeArgs(ctx: CallCtx): ArgsResult {
    const quoted = quotedArgText(ctx.message);
    const tail = ctx.tail.trim();
    if (quoted) {
        return tail ? ok({sentence: quoted, ask: tail}) : need('问题写后面');
    }
    const bar = tail.search(/[|｜]/u);
    if (bar <= 0) return need('把要判断的那句放最前面，用 | 隔开');
    const sentence = tail.slice(0, bar).trim();
    const ask = tail.slice(bar + 1).trim();
    if (!sentence || !ask) return need('把要判断的那句放最前面，用 | 隔开');
    return ok({sentence, ask});
}

function searchArgs(ctx: CallCtx): ArgsResult {
    return promptArg('query', `搜什么写后面，也可以先引用那条再发 #${ctx.verb}`)(ctx);
}

function imageUrlArgs(ctx: CallCtx): ArgsResult {
    const imageUrl = mediaUrl(ctx.message, ctx.tail);
    if (!imageUrl) return need('引用那张图，或把图链写在后面');
    return ok({imageUrl});
}

async function avscanImageArgs(ctx: CallCtx): Promise<ArgsResult> {
    const {message, adapter} = ctx;
    const explicitUrl = firstHttpUrl(ctx.tail);
    if (explicitUrl) return ok({imageUrl: explicitUrl});
    if (message.quote?.referType === 47 || message.type === 'emoji') {
        const imageUrl = await resolveAvscanEmoji(ctx);
        return imageUrl ? ok({imageUrl}) : need('这张表情没取到画面，截个图再引用它发 #艾薇识片');
    }
    const media = message.quote?.media ?? message.media;
    // 微信的引用截图可能只有 CDN 文件标识，需要适配器先取回图片。
    if ((message.quote?.referType === 3 || message.type === 'image') && media?.fileId
        && !media.publicUrl && !media.url) {
        const prepared = await adapter?.prepareForDistribution?.({...message, type: 'image', media}, ctx.env);
        const imageUrl = prepared?.media?.publicUrl || media.thumbUrl;
        return imageUrl ? ok({imageUrl}) : need('这张引用图没取到，换张截图或把图链写在 #艾薇识片 后面');
    }
    const imageUrl = mediaUrl(message, '');
    return imageUrl ? ok({imageUrl}) : need('引用截图或表情发 #艾薇识片，也可以在口令后附图链');
}

function videoPromptArgs(ctx: CallCtx): ArgsResult {
    const prompt = argText(ctx);
    if (!prompt) return need('镜头怎么走写后面，也可以先引用那条再发 #视频制作');
    const imageUrl = mediaUrl(ctx.message, '');
    return ok(imageUrl ? {prompt, imageUrl} : {prompt});
}

function ticketArgs(ctx: CallCtx): ArgsResult {
    const parts = ctx.tail.split(/\s+/u).filter(Boolean);
    if (parts.length < 2) return need('出发和到达写后面，比如 #车票查询 上海 北京 明天');
    const [from, to, ...rest] = parts;
    const args: Record<string, unknown> = {from, to};
    for (const token of rest) {
        if (/^(今天|明天|后天|\d{4}-\d{2}-\d{2})$/u.test(token)) args.date = token;
        else if (/^(高铁|动车|普通)$/u.test(token)) args.trainType = token;
        else if (/^[GDCZTK]\d+/iu.test(token)) args.trainNumber = token.toUpperCase();
        else if (/^\d+$/u.test(token)) args.page = Number(token);
    }
    return ok(args);
}

function humanStartArgs(ctx: CallCtx): ArgsResult {
    const target = verifyTarget(ctx.message, ctx.env);
    const groupId = ctx.message.source === 'group' ? ctx.message.chatId.trim() : '';
    const vars: Record<string, string> = {
        name: target.name,
        receiver: groupId || target.id,
        clientKey: target.id,
    };
    if (groupId) vars.remind = target.id;
    return ok({action: 'start', replyId: 'golem-text', clientKey: target.id, vars});
}

function parseVideoArgs(ctx: CallCtx): ArgsResult {
    const text = argText(ctx);
    if (!text) return need('把分享口令或链接写后面，也可以先引用那条再发 #视频解析');
    return ok({text});
}

function emojiSaveArgs(ctx: CallCtx): ArgsResult {
    const imageUrl = mediaUrl(ctx.message, ctx.tail);
    const md5 = mediaMd5(ctx.message, ctx.tail);
    if (!imageUrl && !md5) return need('引用表情或把图链 / md5 写后面');
    return ok({
        ...(md5 ? {md5} : {}),
        ...(imageUrl ? {imgUrl: imageUrl} : {}),
        description: ctx.tail.replace(imageUrl, '').replace(md5, '').trim() || undefined,
    });
}

function ruleJsonArgs(field: 'rule' | 'both') {
    return (ctx: CallCtx): ArgsResult => {
        const parsed = parseJsonObject(ctx.tail);
        if (!parsed) return need('规则 JSON 贴在后面');
        if (field === 'both') {
            const rule = (parsed.rule as Record<string, unknown> | undefined) ?? parsed;
            const testParams = parsed.testParams as Record<string, string> | undefined;
            return ok({rule, testParams, context: ruleContext(ctx.message), ...channelCaller(ctx)});
        }
        return ok({rule: parsed, ...channelCaller(ctx)});
    };
}

function ruleStatusArgs(status: 'active' | 'disabled' | 'testing') {
    return (ctx: CallCtx): ArgsResult => {
        if (!ctx.tail) return need('规则 id 写后面');
        return ok({ruleId: ctx.tail.split(/\s+/u)[0], status, ...channelCaller(ctx)});
    };
}

function xiuxianActionArgs(ctx: CallCtx): ArgsResult {
    const text = ctx.command.trim();
    return ok({
        ...identityArgs(ctx),
        text,
        listHelp: text === '修仙' || text === '修仙帮助' || text === '修仙指令' || text === '修仙菜单',
    });
}

function manorActionArgs(ctx: CallCtx): ArgsResult {
    const text = ctx.command.trim();
    return ok({
        ...identityArgs(ctx),
        text,
        listHelp: text === '庄园' || text === '庄园帮助',
    });
}

/** 猫娘按群存档：带上群 ID、被 @ 的人（不含机器人自己），以及发言人是不是主人。 */
function nekoActionArgs(ctx: CallCtx): ArgsResult {
    const {message, env} = ctx;
    if (message.source !== 'group') return need('这个得在群里玩');
    const botId = resolveBotId(env, message.platform);
    const mention = message.mentions?.find((item) => item.id && item.id !== botId);
    const text = ctx.command.trim();
    return ok({
        ...identityArgs(ctx),
        text,
        chatId: message.chatId,
        isAdmin: isOwner(message, env),
        mentionId: mention?.id,
        mentionName: mention?.name,
        listHelp: text === '猫娘' || text === '猫娘帮助',
    });
}

function xuanxueArgs(ctx: CallCtx): ArgsResult {
    const command = ctx.command.trim();
    const text = xuanxueText(command);
    return ok({
        text,
        listHelp: command === '玄学' || command === '玄学帮助' || command === '玄学指令',
    });
}

function peerScopeOf(message: IncomingMessage): string {
    return message.source === 'group'
        ? `group:${message.chatId}`
        : `user:${message.chatId}`;
}

function peerPersonOf(ctx: CallCtx): {wxid: string; name: string} | null {
    const botId = resolveBotId(ctx.env, ctx.message.platform);
    const other = (ctx.message.mentions ?? []).find((item) => item.id.trim() && item.id.trim() !== botId);
    if (other) return {wxid: other.id.trim(), name: other.name?.trim() || other.id.trim()};
    const quote = ctx.message.quote;
    const from = quote?.referFrom?.trim() ?? '';
    if (from && from !== botId) {
        return {wxid: from, name: quote?.referSenderName?.trim() || from};
    }
    return null;
}

function peerTalkArgs(ctx: CallCtx): ArgsResult {
    const person = peerPersonOf(ctx);
    if (!person) return need('先点名或引用他');
    const title = ctx.tail.replace(/^会/u, '').trim();
    if (!title) return need('他会啥写后面，比如 #群友记录 点歌');
    return ok({
        scope: peerScopeOf(ctx.message),
        wxid: person.wxid,
        name: person.name,
        title,
        platform: ctx.message.platform,
    });
}

function peerShoutArgs(ctx: CallCtx): ArgsResult {
    const person = peerPersonOf(ctx);
    if (!person) return need('先点名或引用他');
    const tail = ctx.tail.trim();
    if (!tail) return need('口令写后面，比如 #群友口令 点歌 music {问}');
    const parts = tail.split(/\s+/u).filter(Boolean);
    const title = (parts[0] ?? '').replace(/^会/u, '');
    const template = parts.slice(1).join(' ') || title;
    if (!title) return need('会啥和口令写后面');
    return ok({
        scope: peerScopeOf(ctx.message),
        wxid: person.wxid,
        name: person.name,
        title,
        template,
        platform: ctx.message.platform,
    });
}

function peerSearchArgs(ctx: CallCtx): ArgsResult {
    return ok({
        scope: peerScopeOf(ctx.message),
        query: ctx.tail.trim(),
    });
}

function peerMatchArgs(ctx: CallCtx): ArgsResult {
    const query = argText(ctx);
    if (!query) return need('要甩的事写后面');
    return ok({
        scope: peerScopeOf(ctx.message),
        query,
        platform: ctx.message.platform,
    });
}

function peerBanArgs(ctx: CallCtx): ArgsResult {
    const person = peerPersonOf(ctx);
    const title = ctx.tail.replace(/^会/u, '').trim();
    if (!person && !title) return need('点名他，或把会啥写后面');
    return ok({
        scope: peerScopeOf(ctx.message),
        wxid: person?.wxid,
        title: title || undefined,
    });
}

/** 点名或引用谁就画谁，都没有画自己。 */
function peerProfileArgs(ctx: CallCtx): ArgsResult {
    const person = peerPersonOf(ctx);
    const self = ctx.message.senderId.trim();
    if (!person && !self) return need('点名他，或引用他一句');
    return ok({
        scope: peerScopeOf(ctx.message),
        wxid: person?.wxid ?? self,
        name: person?.name ?? (ctx.message.senderName?.trim() || undefined),
        platform: ctx.message.platform,
    });
}

const MATCH_SPORTS = ['足球', '篮球', '电竞', '网球', '乒乓球', '羽毛球', '斯诺克', '排球'];

function matchLeagueArgs(ctx: CallCtx): ArgsResult {
    const sport = ctx.tail.trim();
    if (!sport) return ok({});
    if (/\s/u.test(sport)) return need('一次看一类，比如 #赛事联赛 电竞');
    return ok({sport});
}

async function matchScheduleArgs(ctx: CallCtx): Promise<ArgsResult> {
    const only = ctx.tail.trim();
    if (/^\d+$/u.test(only)) {
        const picked = await boardPick(ctx, Number(only));
        if (picked?.league) return ok({league: picked.league});
        if (picked?.match) return ok({match: picked.match});
        return need('先发 #赛事联赛 看有哪些');
    }
    if (!only) return need('带上联赛，比如 #赛事赛程 s16');
    return ok({league: only});
}

async function matchRankArgs(ctx: CallCtx): Promise<ArgsResult> {
    const only = ctx.tail.trim();
    if (/^\d+$/u.test(only)) {
        const picked = await boardPick(ctx, Number(only));
        if (picked?.league) return ok({league: picked.league});
        return need('先发 #赛事联赛 看有哪些');
    }
    return only ? ok({league: only}) : need('带上联赛，比如 #赛事排名 s16');
}

async function matchBoardArgs(ctx: CallCtx): Promise<ArgsResult> {
    const tokens = ctx.tail.trim().split(/\s+/u).filter(Boolean);
    const [first, ...rest] = tokens;
    if (first && /^\d+$/u.test(first) && rest.length === 0) {
        return need('榜单要带上页签名，比如 #赛事榜单 s16 战队榜');
    }
    if (!first) return need('带上联赛和页签，比如 #赛事榜单 s16 战队榜');
    if (rest.length === 0) return need('后面还要写页签名，比如 #赛事榜单 s16 战队榜');
    return ok({league: first, tab: rest.join(' ')});
}

async function matchNewsArgs(ctx: CallCtx): Promise<ArgsResult> {
    const tokens = ctx.tail.trim().split(/\s+/u).filter(Boolean);
    const [first, second] = tokens;
    if (!first) return need('带上联赛，比如 #赛事新闻 s16');
    if (/^\d+$/u.test(first)) {
        const picked = await boardPick(ctx, Number(first));
        if (!picked?.league) return need('先发 #赛事联赛 看有哪些');
        const page = second && /^\d+$/u.test(second) ? Number(second) : 1;
        return ok({league: picked.league, ...(page > 1 ? {page} : {})});
    }
    const page = second && /^\d+$/u.test(second) ? Number(second) : 0;
    return ok({league: first, ...(page > 1 ? {page} : {})});
}

async function matchLiveArgs(ctx: CallCtx): Promise<ArgsResult> {
    const text = argText(ctx);
    if (!text) return need('对阵写后面，比如 #赛事赛况 BLG T1');
    if (/^\d+$/u.test(text)) {
        const picked = await boardPick(ctx, Number(text));
        if (picked?.match) return ok({match: picked.match});
        if (picked?.league) return need(`这是联赛，发 #赛事赛程 ${picked.league}`);
        return need('先发 #赛事赛程 看某一天的比赛');
    }
    return ok({match: text});
}

async function matchHubGate(ctx: CallCtx): Promise<true | HandlerResponse> {
    const tail = ctx.tail.trim();
    if (/^\d+$/u.test(tail)) return openBoardItem(ctx, Number(tail));
    if (looksLikeDirectMatch(tail)) return openMatchQuery(ctx, tail);
    return true;
}

const SCHEDULE_WORDS = new Set([...MATCH_SPORTS, '全部', '热门', '上一天', '下一天', '之前', '之后', '今天']);

/** 只看队名对不上联赛时提示用。 */
function looksLikeDirectMatch(tail: string): boolean {
    if (/^https?:\/\//iu.test(tail)) return true;
    if (/[^\s#]+#\d{4}-\d{2}-\d{2}#[^\s]+/u.test(tail)) return true;
    const words = tail.split(/\s+/u).filter((token) => !SCHEDULE_WORDS.has(token));
    return words.length >= 2;
}

/**
 * 口令菜单，按组列。发 `#前缀` 或 `#前缀帮助` 时列这一组。
 * 每行是「四个字指令 + 参数形态」，方括号表示可省。
 * 前缀只给真正成组的用；单独的能力各自一个指令，不硬归组。
 */
export const MENUS: Record<string, string[]> = {
    图像: [
        '#图像画图 提示词',
        '#图像快画 提示词',
        '#图像识图 [引用图] 或 图链',
        '#图像好看 [关键词]',
        '#图像随机 [原图]',
    ],
    视频: [
        '#视频制作 提示词 [参考图]',
        '#视频查询 视频id',
        '#视频解析 分享链接',
        '#视频好看 [关键词]',
    ],
    艾薇: [
        '#艾薇识片 引用截图、表情或附图链，最多 5 条',
        '#艾薇热榜 查看前 10 名',
    ],
    语音: [
        '#语音朗读 [音色] 文字',
        '#语音音色 [关键词] [页码]',
        '#语音判断 句子 | 问题',
    ],
    搜索: [
        '#搜索网页 关键词',
        '#搜索热搜',
        '#搜索热点 关键词',
        '#搜索话题 [上下文]',
    ],
    诗词: [
        '#诗词随机 [作者]',
        '#诗词飞花 字',
        '#诗词搜索 诗题 或 诗句 或 作者',
    ],
    赛事: [
        '#赛事联赛 [分类]',
        '#赛事赛程 联赛',
        '#赛事排名 联赛',
        '#赛事榜单 联赛 页签',
        '#赛事新闻 联赛 [页码]',
        '#赛事赛况 队名1 队名2',
    ],
    表情: [
        '#表情肥鱼 [关键词]',
        '#表情搜索 关键词',
        '#表情取用 名字 或 md5',
        '#表情列表',
        '#表情收藏 [引用图] [说明]',
        '#表情修改 现名 [名字=新名] [说明=说明] [标签=标签|标签] [分类=分类]',
        '#表情重标 [引用图] 或 名字 或 名字%',
        '#表情禁用 [引用图] 或 名字 或 md5',
        '#表情已禁',
        '#表情恢复 名字 或 md5',
        '#表情配图 [平台|全部] [开|关] [概率]',
        '#表情开放 人格名 [标签或分类 | 清空]',
    ],
    群友: [
        '#群友花名',
        '#群友转交 要做的事',
        '#群友记录 他会啥',
        '#群友口令 他会啥 口令模板',
        '#群友禁言 [点名] [他会啥]',
        '#群友画像 [点名]',
    ],
    规则: [
        '#规则搜索 [关键词]',
        '#规则运行 规则id 城市=北京',
        '#规则查询 规则id',
        '#规则校验 规则JSON',
        '#规则测试 规则JSON',
        '#规则入库 规则JSON',
        '#规则保存 规则JSON',
        '#规则启用 规则id',
        '#规则停用 规则id',
        '#规则删除 规则id',
    ],
};

/** 单独的能力：一个指令一件事，没有同类前缀。 */
export const SINGLES: Array<{verb: string; what: string}> = [
    {verb: '灯神许愿', what: '愿望'},
    {verb: '梗词查询', what: '梗名'},
    {verb: '车票查询', what: '出发 到达 [日期] [车型] [页码]'},
    {verb: '人机验证', what: '[点名]，不给就是自己'},
    {verb: '验证结果', what: '查刚才那次'},
    {verb: '现在几点', what: ''},
    {verb: '回声复读', what: '要回的字'},
    {verb: '模型设置', what: '改什么'},
    {verb: '免费目录', what: '[需求]'},
    {verb: '指令大全', what: ''},
    {verb: '指令海报', what: ''},
];

export function menuText(prefix: string): string {
    const items = MENUS[prefix];
    if (!items) return `没有「${prefix}」这类口令`;
    const intro = MENU_INTRO[prefix];
    return intro ? [intro, '', ...items].join('\n') : items.join('\n');
}

/** 每组一句话说明，裸前缀和「前缀帮助」都从这来。 */
const MENU_INTRO: Record<string, string> = {
    赛事: [
        '先看联赛，再进某个联赛看赛程、排名、榜单、新闻',
        '联赛：今天有赛的联赛',
        '赛程：该联赛最近三天的对阵，每场带明文 key',
        '排名：积分表或淘汰树',
        '榜单：战队榜、选手榜、球队榜、伤停、日榜这些',
        '新闻：该联赛新闻，每页 10 条',
        '赛况：单场比分和详情，队名或明文都能查',
        '',
        '榜单有哪些页签，看赛程末尾的提示',
    ].join('\n'),
};

export function isMenuCommand(command: string): string | null {
    const text = command.trim();
    for (const prefix of Object.keys(MENUS)) {
        if (text === prefix || text === `${prefix}帮助`) return prefix;
    }
    return null;
}

/** 动词口令。全部四个字；同组的前两字相同，单独的就是一个自然词组。更长的优先。 */
export const VERBS: VerbRoute[] = [
    // 图像
    {verbs: ['图像画图'], tool: 'draw_image', fail: '没画成，再试下', args: drawArgs, map: 'image'},
    {verbs: ['图像快画'], tool: 'draw_image_fast', fail: '没画成，再试下', args: drawArgs, map: 'image'},
    {verbs: ['图像识图'], tool: 'recognize_image', fail: '没认出来，再试下', args: imageUrlArgs, map: 'json'},
    {verbs: ['图像好看'], tool: 'fetch_haokan_image', fail: '图没取到', args: (ctx) => ctx.tail ? ok({query: ctx.tail}) : ok({listCategories: true}), map: 'image'},
    {verbs: ['图像随机'], tool: 'fetch_yinguo_image', fail: '图没取到', args: (ctx) => ok({allowRaw: ctx.tail === '原图'}), map: 'image'},
    // 视频
    {verbs: ['视频制作'], tool: 'submit_agnes_video', fail: '没交出去，再试下', args: videoPromptArgs, map: 'video-job'},
    {verbs: ['视频查询'], tool: 'query_agnes_video', fail: '还没做好', args: (ctx) => ctx.tail ? ok({videoId: ctx.tail.split(/\s+/u)[0]}) : need('把视频 id 写后面，比如 #视频查询 abcd'), map: 'video'},
    {verbs: ['视频解析'], tool: 'parse_short_video', fail: '这条解析不了', args: parseVideoArgs, map: 'parse-video'},
    {verbs: ['视频好看'], tool: 'fetch_haokan_video', fail: '视频没取到', args: (ctx) => ctx.tail ? ok({query: ctx.tail}) : ok({listCategories: true}), map: 'video'},

    {verbs: ['艾薇识片'], tool: 'avscan_search', fail: '识片失败，换张截图或表情再试', args: avscanImageArgs, map: 'plain-reply'},
    {verbs: ['艾薇热榜'], tool: 'avscan_hot', fail: '热榜暂时没取到，等会儿再试', args: () => ok({}), map: 'plain-reply'},
    // 语音
    {verbs: ['语音朗读'], tool: 'synthesize_speech', fail: '没念出来，再试下', args: speechArgs, map: 'voice'},
    {verbs: ['语音音色'], tool: 'list_speech_voices', fail: '音色没查到', args: voiceListArgs, map: 'reply'},
    {verbs: ['语音判断'], tool: 'judge_speech', fail: '没判成，再试下', args: judgeArgs, map: 'reply'},
    // 搜索
    {verbs: ['搜索网页'], tool: 'web_search', fail: '没搜到', args: searchArgs, map: 'search'},
    {verbs: ['搜索热搜'], tool: 'trend_digest', fail: '热搜没查到', args: () => ok({}), map: 'json'},
    {verbs: ['搜索热点'], tool: 'trend_search', fail: '热点里没找着', args: searchArgs, map: 'json'},
    {verbs: ['搜索话题'], tool: 'trend_chat_candidates', fail: '这会儿没合适话题', args: (ctx) => ok(ctx.tail ? {context: ctx.tail} : {}), map: 'json'},
    // 诗词
    {verbs: ['诗词随机'], tool: 'poetry_random', fail: '没抽到诗', args: (ctx) => ok(ctx.tail ? {author: ctx.tail} : {}), map: 'poem'},
    {verbs: ['诗词飞花'], tool: 'poetry_random', fail: '没抽到诗', args: (ctx) => {
        const text = argText(ctx);
        return text ? ok({char: [...text][0] ?? text}) : need('字写后面，也可以先引用那条再发 #诗词飞花');
    }, map: 'poem'},
    {verbs: ['诗词搜索'], tool: 'poetry_search', fail: '没找着诗', args: promptArg('q', '诗题、诗句或作者写后面，也可以先引用那条再发 #诗词搜索'), map: 'poem'},
    {verbs: ['灯神许愿'], tool: 'wish_make', fail: '刚才走神了，再许一次？', args: (ctx) => {
        const wish = argText(ctx);
        if (!wish) return need('把愿望写在 #灯神许愿 后面');
        if ([...wish].length > 80) return need('愿望短一点，最多写80个字');
        return ok({wish});
    }, map: 'plain-reply'},
    // 车票
    {verbs: ['车票查询'], tool: 'train_ticket_query', fail: '票没查成', args: ticketArgs, map: 'ticket'},
    {verbs: ['梗词查询'], tool: 'geng_lookup', fail: '没查着，再试下', args: promptArg('query', '梗名写后面，比如 #梗词查询 去码头整点薯条'), map: 'reply'},
    // 赛事
    {verbs: ['赛事联赛'], tool: 'match_leagues', fail: '联赛没查到', onResult: rememberMatchBoard, args: matchLeagueArgs, map: 'report'},
    {verbs: ['赛事赛程'], tool: 'match_league_schedule', fail: '赛程没查到', gate: matchHubGate, onResult: rememberMatchBoard, args: matchScheduleArgs, map: 'report'},
    {verbs: ['赛事排名'], tool: 'match_league_rank', fail: '排名没查到', onResult: rememberMatchBoard, args: matchRankArgs, map: 'report'},
    {verbs: ['赛事榜单'], tool: 'match_league_board', fail: '榜单没查到', args: matchBoardArgs, map: 'report'},
    {verbs: ['赛事新闻'], tool: 'match_league_news', fail: '新闻没查到', args: matchNewsArgs, map: 'report'},
    {verbs: ['赛事赛况'], tool: 'match_live_report', fail: '这场没查到', args: matchLiveArgs, map: 'report'},
    // 验证
    {verbs: ['人机验证'], tool: 'human_verify', fail: '没弄成，再试下', args: humanStartArgs, map: 'human-start'},
    {verbs: ['验证结果'], tool: 'human_verify', fail: '还没结果', args: (ctx) => ok({action: 'status', clientKey: verifyTarget(ctx.message, ctx.env).id}), map: 'human-status'},
    // 表情。肥鱼只打外部库；表情搜索只打自己的库。掺在一起只发生在自动配图。
    {verbs: ['表情肥鱼'], tool: 'search_whale_sticker', fail: '没找着', args: (ctx) => ok({query: ctx.tail, limit: 1}), map: 'emoji-url'},
    {verbs: ['表情搜索'], server: 'local', tool: 'emoji_search', fail: '没找着', args: promptArg('query', '搜什么表情写后面，也可以先引用那条再发 #表情搜索'), map: 'emoji'},
    {verbs: ['表情取用'], server: 'local', tool: 'emoji_get', fail: '没找着', args: (ctx) => {
        if (!ctx.tail) return need('名字或 md5 写后面');
        const md5 = md5Of(ctx.tail);
        return ok(md5 ? {md5} : {name: ctx.tail});
    }, map: 'emoji'},
    {verbs: ['表情收藏'], server: 'local', tool: 'emoji_save', ownerOnly: true, fail: '没存上', args: emojiSaveArgs, map: 'emoji'},
    {verbs: ['表情修改'], server: 'local', tool: 'emoji_update', ownerOnly: true, fail: '没改成', args: (ctx) => {
        const parsed = parseEmojiRevise(ctx.tail);
        if (!parsed.ok) return need(parsed.hint);
        return ok({...parsed.patch, rejectNameClash: true});
    }, map: 'json'},
    {verbs: ['表情重标'], server: 'local', tool: 'emoji_relabel', ownerOnly: true, fail: '没标成', args: (ctx) => {
        const tail = ctx.tail.trim();
        if (tail.endsWith('%')) {
            const name = tail.slice(0, -1).trim();
            return name ? ok({prefix: name}) : need('名字写在 % 前面，比如 #表情重标 摊手%');
        }
        const md5 = mediaMd5(ctx.message, ctx.tail);
        if (md5) return ok({md5});
        const name = ctx.tail.trim();
        return name ? ok({name}) : ok({});
    }, map: 'json'},
    // 群友
    {verbs: ['群友花名'], server: 'local', tool: 'peer_search', fail: '这群还没记谁', args: peerSearchArgs, map: 'json'},
    {verbs: ['群友转交'], server: 'local', tool: 'peer_match', fail: '不会', args: peerMatchArgs, map: 'json'},
    {verbs: ['群友记录'], server: 'local', tool: 'peer_save', ownerOnly: true, fail: '没记下', args: peerTalkArgs, map: 'json'},
    {verbs: ['群友口令'], server: 'local', tool: 'peer_save', ownerOnly: true, fail: '没记下', args: peerShoutArgs, map: 'json'},
    {verbs: ['群友禁言'], server: 'local', tool: 'peer_ban', ownerOnly: true, fail: '没禁成', args: peerBanArgs, map: 'json'},
    {verbs: ['群友画像'], server: 'local', tool: 'peer_profile', fail: '画失败了，再试下', args: peerProfileArgs, map: 'json'},
    // 系统
    {verbs: ['现在几点'], tool: 'get_current_time', fail: '这会儿对不上点', args: () => ok({}), map: 'time'},
    {verbs: ['回声复读'], tool: 'echo', ownerOnly: true, fail: '没回出来', args: (ctx) => {
        const text = argText(ctx);
        return text ? ok({message: text}) : need('要原样回去的字写后面，也可以先引用那条再发 #回声复读');
    }, map: 'text'},
    {verbs: ['模型设置'], server: 'local', tool: 'llm_config', ownerOnly: true, fail: '没配成', args: (ctx) => ok({tail: ctx.tail}), map: 'json'},
    {verbs: ['免费目录'], tool: 'free_ai_lookup', fail: '目录没查到', args: (ctx) => ok({query: ctx.tail || '免费 API'}), map: 'reply'},
    // 修仙游历（须排在前缀「修仙」之前。修仙探索留给前缀，走一次性结算）
    {verbs: ['修仙生剧'], tool: 'xiuxian_adventure', ownerOnly: true, fail: '这回没写成，再试下', args: (ctx) => ok({action: 'generate', hint: ctx.tail || undefined, ...identityArgs(ctx)}), map: 'adventure'},
    {verbs: ['修仙游历', '继续游历'], tool: 'xiuxian_adventure', fail: '这会儿没游成，再试下', args: (ctx) => ok({action: 'play', ...identityArgs(ctx)}), map: 'adventure'},
    {verbs: ['修仙选项'], tool: 'xiuxian_adventure', fail: '这会儿选不了', args: (ctx) => {
        const index = Number.parseInt(ctx.tail.replace(/^[选]/u, ''), 10);
        if (index < 1 || index > 4) return need('选项写成 #修仙选项1 到 #修仙选项4');
        return ok({action: 'choose', optionIndex: index, ...identityArgs(ctx)});
    }, map: 'adventure'},
    // 规则库维护（主人）
    {verbs: ['规则搜索'], tool: 'rule_search', fail: '没搜到', args: (ctx) => ok({query: ctx.tail || undefined, includeInactive: ctx.tail.includes('含停用')}), map: 'json'},
    {verbs: ['规则运行'], tool: 'rule_run', fail: '没跑成', args: (ctx) => {
        const [ruleId, ...rest] = ctx.tail.split(/\s+/u).filter(Boolean);
        if (!ruleId) return need('规则 id 写后面，参数用 城市=北京');
        return ok({ruleId, params: parsePairs(rest.join(' ')), context: ruleContext(ctx.message)});
    }, map: 'rule'},
    {verbs: ['规则查询'], tool: 'rule_get', ownerOnly: true, fail: '没查到', args: (ctx) => ctx.tail ? ok({ruleId: ctx.tail.split(/\s+/u)[0], ...channelCaller(ctx)}) : need('规则 id 写后面'), map: 'json'},
    {verbs: ['规则校验'], tool: 'rule_validate', ownerOnly: true, fail: '没校完', args: ruleJsonArgs('rule'), map: 'json'},
    {verbs: ['规则测试'], tool: 'rule_test', ownerOnly: true, fail: '没测成', args: ruleJsonArgs('both'), map: 'json'},
    {verbs: ['规则入库'], tool: 'rule_auto_add', ownerOnly: true, fail: '没加上', args: ruleJsonArgs('both'), map: 'json'},
    {verbs: ['规则保存'], tool: 'rule_upsert', ownerOnly: true, fail: '没存上', args: ruleJsonArgs('rule'), map: 'json'},
    {verbs: ['规则启用'], tool: 'rule_set_status', ownerOnly: true, fail: '没改成', args: ruleStatusArgs('active'), map: 'json'},
    {verbs: ['规则停用'], tool: 'rule_set_status', ownerOnly: true, fail: '没改成', args: ruleStatusArgs('disabled'), map: 'json'},
    {verbs: ['规则删除'], tool: 'rule_delete', ownerOnly: true, fail: '没删掉', args: (ctx) => ctx.tail ? ok({ruleId: ctx.tail.split(/\s+/u)[0], ...channelCaller(ctx)}) : need('规则 id 写后面'), map: 'json'},
];

/** 不调 MCP，只列出能敲的动词。 */
export const LOCAL: LocalRoute[] = [
    {verbs: ['指令大全'], local: 'catalog'},
    {verbs: ['指令海报'], local: 'poster'},
];

/** 整段玩法前缀。helpRewrite 只改帮助文案里的口令提示。 */
export const PREFIX: PrefixRoute[] = [
    {prefix: '修仙', tool: 'xiuxian_action', fail: '这招没使出来，等下再试', args: xiuxianActionArgs, map: 'text'},
    {
        prefix: '庄园',
        tool: 'manor_action',
        fail: '庄园这边卡了一下，等下再试',
        args: manorActionArgs,
        map: 'text',
        helpRewrite: ['「庄园帮助」', '「#庄园帮助」'],
    },
    {
        prefix: '猫娘',
        tool: 'neko_action',
        gate: nekoGate,
        onResult: syncNekoOwnerFromResult,
        fail: '猫娘这边卡了一下，等下再试',
        args: nekoActionArgs,
        map: 'text',
    },
];

/** 关键词玩法：词表在 keywords.ts，按条挂到对应 MCP。 */
export const KEYWORDS: KeywordRoute[] = [
    {
        tool: 'xuanxue_query',
        fail: '这次没算出，再试下',
        match: matchXuanxueCommand,
        args: xuanxueArgs,
        map: 'text',
    },
];

/** 其余 `#` 交给规则库。对不上的，`#` 后 10 个字及以内解释，超过 10 个字不回。 */
export const FALLBACK: FallbackRoute = {
    tool: 'rule_execute',
    fail: '这次没弄成，再试下',
    args: (ctx) => ok({content: ctx.command, context: ruleContext(ctx.message)}),
    map: 'rule',
};
