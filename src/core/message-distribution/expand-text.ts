import type {IncomingMessage, InboundArticle} from '../message.js';
import {
    fetchWechatArticlePage,
    type WechatArticlePage,
} from '../wechat-article/article-content.js';
import {logger} from '../../utils/logger.js';

const MAX_TEXT_ARTICLES = 3;
const ARTICLE_URL = /https?:\/\/mp\.weixin\.qq\.com\/s(?:\/|\?)[^\s<>"'，。！？、；：）】》」』]+/giu;
const TRAILING_PUNCTUATION = /[)）】》」』.,，。；;、！!？?]+$/u;

export type WechatArticleLoader = (url: string) => Promise<WechatArticlePage>;

function canonicalArticleUrl(raw: string): string | null {
    const trimmed = raw.replace(TRAILING_PUNCTUATION, '');
    try {
        const url = new URL(trimmed);
        if (!/^https?:$/u.test(url.protocol) || url.hostname !== 'mp.weixin.qq.com') return null;
        if (url.pathname !== '/s' && !url.pathname.startsWith('/s/')) return null;
        url.protocol = 'https:';
        url.hash = '';
        return url.toString();
    } catch {
        return null;
    }
}

/** 从纯文字里挑出公众号文章链接，重复的只留一条。 */
export function wechatArticleUrls(text: string): string[] {
    const urls: string[] = [];
    const seen = new Set<string>();
    for (const match of text.matchAll(ARTICLE_URL)) {
        const url = canonicalArticleUrl(match[0]);
        if (!url || seen.has(url)) continue;
        seen.add(url);
        urls.push(url);
        if (urls.length >= MAX_TEXT_ARTICLES) break;
    }
    return urls;
}

function articleFromPage(url: string, page: WechatArticlePage): InboundArticle | null {
    if (!page.contentItems.length) return null;
    const firstText = page.contentItems.find((item) => item.type === 'text');
    const title = page.title?.trim()
        || (firstText?.type === 'text' ? firstText.content.slice(0, 40) : '')
        || '公众号文章';
    return {
        title,
        url,
        ...(page.desc ? {desc: page.desc} : {}),
        ...(page.authorName ? {authorName: page.authorName} : {}),
        ...(page.authorAvatarUrl ? {authorAvatarUrl: page.authorAvatarUrl} : {}),
        contentItems: page.contentItems,
    };
}

/** 文字里的公众号链接补成文章正文。抓不到就保持原消息。 */
export async function expandTextWechatArticles(
    message: IncomingMessage,
    load: WechatArticleLoader = fetchWechatArticlePage,
): Promise<IncomingMessage> {
    if (message.type !== 'text') return message;
    const urls = wechatArticleUrls(message.content ?? '');
    if (urls.length === 0) return message;

    const filled = new Set(
        (message.app?.articles ?? [])
            .filter((article) => article.contentItems?.length)
            .map((article) => canonicalArticleUrl(article.url))
            .filter((url): url is string => Boolean(url)),
    );
    const pending = urls.filter((url) => !filled.has(url));
    if (pending.length === 0) return message;

    const fetched = await Promise.all(pending.map(async (url) => {
        try {
            return articleFromPage(url, await load(url));
        } catch (error) {
            logger.warn('公众号链接没抓到正文', {
                url,
                error: error instanceof Error ? error.message : String(error),
            });
            return null;
        }
    }));
    const articles = fetched.filter((article): article is InboundArticle => article != null);
    if (articles.length === 0) return message;
    return {
        ...message,
        app: {
            ...message.app,
            articles: [...(message.app?.articles ?? []), ...articles],
        },
    };
}
