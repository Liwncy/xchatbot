import type {Env} from '../../types/env.js';
import {logger} from '../../utils/logger.js';
import {matchRecent, type GengCard} from './match.js';

/** 跟 cf-worker 写入的键相同。 */
const GENG_RECENT_KEY = 'geng:recent';

interface GengRecentFile {
    items?: GengCard[];
}

export async function recentGeng(env: Env, query: string): Promise<GengCard | null> {
    const kv = env.LWC_KV;
    if (!kv) return null;
    try {
        const file = await kv.get<GengRecentFile>(GENG_RECENT_KEY, 'json');
        if (!file?.items?.length) return null;
        return matchRecent(file.items, query);
    } catch (error) {
        logger.warn('近期梗没读上', {
            error: error instanceof Error ? error.message : String(error),
        });
        return null;
    }
}
