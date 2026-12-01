/**
 * 这句话像不像在甩一个梗，或在问一个梗。
 * 对不上就 null，后面不要查库。
 */

export type GengAsk =
    | {kind: 'drop'; query: string}
    | {kind: 'ask'; query: string};

const ASK = /(?:是)?(?:什么梗|啥梗|什么来头|什么来历|什么出处|什么意思|啥意思|怎么用|怎么接|怎么玩|如何用)(?:啊|呀|呢|的|啊这是)?[？?。！!~～]*$/u;
const BARE = /^[\u4e00-\u9fa5A-Za-z0-9·]{2,10}$/u;
const SENTENCE = /怎么样|怎么|多少|为什么|能不能|是不是|什么|了吗|了没|一下|你说|要不要|有没有/u;

const EMPTY = new Set(['这', '那', '它', '他', '她', '这个', '那个', '你', '这句话', '那句话', '上面', '刚才', '下文', '前面']);

const STOP = new Set([
    '在吗', '在不在', '哈哈', '哈哈哈', '笑死', '好的', '好吧', '晚安', '早安',
    '睡觉', '吃饭', '干嘛', '没事', '收到', '谢谢', '好耶', '草', '典', '乐',
]);

const CHAT = new Set([
    '我是谁', '错了', '情绪', '接下一句', '你也学一个', '今天看什么', '到底多少了',
    '搜出来了吗', '来点贴吧评价', '都是同龄人', '你同事', '道德这么高',
    '这是谁的手臂', '比我能串', '宝宝你醒了', '中国人能不能飞', '你现在什么人格',
]);

function clean(text: string): string {
    return text.trim().replace(/^[，,。.！!？?:：~～]+|[，,。.！!？?:：~～]+$/gu, '').trim();
}

export function gengAsk(text: string): GengAsk | null {
    const t = clean(text);
    if (!t) return null;
    const asked = ASK.exec(t);
    if (asked) {
        let head = t.slice(0, asked.index).replace(/^[ ，,。.！!？?]+|[ ，,。.！!？?]+$/gu, '');
        head = head.replace(/^[是]+|[是]+$/gu, '').trim();
        head = head.replace(/(这个梗|那个梗|这梗|那梗|这个|那个)$/u, '').trim();
        head = head.replace(/(到底|究竟)$/u, '').trim();
        if (!head || EMPTY.has(head)) return null;
        if (head.length <= 2 && '这那它他她'.includes(head[0] ?? '')) return null;
        if (head.length > 1 && head.length <= 12) return {kind: 'ask', query: head};
        return null;
    }
    if (BARE.test(t) && !STOP.has(t) && !CHAT.has(t) && !SENTENCE.test(t)) {
        return {kind: 'drop', query: t};
    }
    return null;
}
