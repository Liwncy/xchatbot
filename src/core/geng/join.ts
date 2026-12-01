import {callMcpTool} from '../../mcp/client.js';
import type {Env} from '../../types/env.js';
import {logger} from '../../utils/logger.js';
import {resolveBotId, resolveBotName, stripBotPrefix} from '../bot.js';
import {markedCommand} from '../command-mark.js';
import type {IncomingMessage} from '../message.js';
import {gengAsk, type GengAsk} from './ask.js';
import {recentGeng} from './recent.js';

const FALLBACK_URL = 'https://mcp.lwcfworker.dpdns.org/mcp';
const LOOKUP_MS = 6_000;

interface GengPayload {
    found?: boolean;
    title?: string;
    usage?: string;
    meaning?: string;
}

function clip(value: string, max: number): string {
    const text = value.replace(/\s+/g, ' ').trim();
    if (text.length <= max) return text;
    return `${text.slice(0, max)}…`;
}

function block(ask: GengAsk, row: {title: string; usage: string; meaning: string}): string {
    const lines = ['## 梗', '', `「${row.title}」`];
    if (row.usage) lines.push(`怎么接：${clip(row.usage, 400)}`);
    if (ask.kind === 'ask') {
        if (row.meaning) lines.push(`出处：${clip(row.meaning, 200)}`);
        lines.push('对方在问这个梗。用一两句说意思，别念词条，别编。');
    } else if (!row.usage && row.meaning) {
        lines.push(`就这词：${clip(row.meaning, 200)}`);
        lines.push('这轮要回就接一句，像本来就会，别展开。不该开口就别开口。');
    } else {
        lines.push('这轮要回就接一句，像本来就会，别解释。不该开口就别开口。');
    }
    return lines.join('\n');
}

function payloadOf(raw: unknown): GengPayload | null {
    if (!raw || typeof raw !== 'object') return null;
    return raw as GengPayload;
}

async function lookup(env: Env, query: string): Promise<GengPayload | null> {
    const url = env.MCP_TOOLS_URL?.trim() || FALLBACK_URL;
    const token = env.MCP_TOOLS_TOKEN?.trim();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const result = await Promise.race([
            callMcpTool(url, {name: 'geng_lookup', arguments: {query, loose: true}}, token ? {token} : {}),
            new Promise<null>((resolve) => {
                timer = setTimeout(() => resolve(null), LOOKUP_MS);
            }),
        ]);
        if (!result?.ok) return null;
        const payload = payloadOf(result.raw);
        if (!payload?.found || !payload.title?.trim()) return null;
        return payload;
    } catch (error) {
        logger.warn('梗没查上', {
            error: error instanceof Error ? error.message : String(error),
        });
        return null;
    } finally {
        if (timer) clearTimeout(timer);
    }
}

/** 像在甩梗或问梗时，查出那一条，附在给模型的正文后面。查不到就什么都不加。 */
export async function gengJoinBlock(env: Env, message: IncomingMessage): Promise<string> {
    if (message.type !== 'text') return '';
    if (markedCommand(message, env) != null) return '';
    const text = stripBotPrefix(
        message.content ?? '',
        resolveBotName(env),
        resolveBotId(env, message.platform),
    );
    const ask = gengAsk(text);
    if (!ask) return '';
    const cached = await recentGeng(env, ask.query);
    const hit = cached
        ? {title: cached.title, usage: cached.usage, meaning: cached.meaning}
        : await lookup(env, ask.query);
    if (!hit?.title) return '';
    logger.info('接梗命中', {query: ask.query, title: hit.title});
    return block(ask, {
        title: hit.title.trim(),
        usage: hit.usage?.trim() ?? '',
        meaning: hit.meaning?.trim() ?? '',
    });
}
