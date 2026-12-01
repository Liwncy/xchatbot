export interface GengCard {
    title: string;
    aliases: string;
    usage: string;
    meaning: string;
}

function loose(query: string): boolean {
    return query.length >= 3 || (query.length >= 2 && /^[0-9a-z]+$/i.test(query));
}

function sameAlias(card: GengCard, query: string): boolean {
    const needle = query.toLowerCase();
    return card.aliases.split(',').some((alias) => alias.trim().toLowerCase() === needle);
}

function shortest(items: GengCard[]): GengCard | null {
    return items.reduce<GengCard | null>((best, item) => {
        if (!best || item.title.length < best.title.length) return item;
        return best;
    }, null);
}

/** 只在给进来的这批里面找。顺序和整库放宽查询一样。 */
export function matchRecent(items: GengCard[], query: string): GengCard | null {
    const q = query.trim();
    if (!q || items.length === 0) return null;
    const exact = items.find((item) => item.title === q);
    if (exact) return exact;
    const alias = items.find((item) => sameAlias(item, q));
    if (alias) return alias;
    const folded = q.toLowerCase();
    if (loose(q)) {
        const prefix = shortest(items.filter((item) => item.title.toLowerCase().startsWith(folded)));
        if (prefix) return prefix;
    }
    if (q.length >= 4) {
        const inside = items
            .filter((item) => item.title.length >= 2 && item.title.length < q.length && q.includes(item.title))
            .reduce<GengCard | null>((best, item) => {
                if (!best || item.title.length > best.title.length) return item;
                return best;
            }, null);
        if (inside) return inside;
    }
    if (loose(q)) {
        const contains = shortest(items.filter((item) => item.title.toLowerCase().includes(folded)));
        if (contains) return contains;
    }
    return null;
}
