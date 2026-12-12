import assert from 'node:assert/strict';
import {parseWechatMessages} from '../../src/adapter/golem/parse.ts';
import {VERBS, type CallCtx} from '../../src/plugins/command/mcp-tools/catalog.ts';
import type {Env} from '../../src/types/env.ts';

const md5 = '0123456789abcdef0123456789abcdef';
const thumb = 'https://example.org/thumb.png';
const expired = 'https://example.org/expired';
const xml = `<msg><appmsg><title>#艾薇识片</title><type>57</type><refermsg>
    <type>47</type><svrid>123456789123456789</svrid>
    <content>&lt;emoji externmd5="other" md5="${md5}" cdnurl="${expired}"/&gt;</content>
    <thumburl>${thumb}</thumburl>
</refermsg></appmsg></msg>`;
const [message] = parseWechatMessages({
    type: 'sync::new_message',
    data: {id: 1, type: 49, create_time: 1700000000, sender: {value: 'test'}, content: {value: xml}},
});
assert.equal(message.quote?.referMessageId?.newIdText, '123456789123456789');
assert.deepEqual(message.quote?.media, {url: expired, md5, thumbUrl: thumb});

async function check() {
    const route = VERBS.find(item => item.verbs.includes('艾薇识片'));
    assert.ok(route);
    const ctx: CallCtx = {command: '艾薇识片', verb: '艾薇识片', tail: '', message, env: {} as Env};
    const originalFetch = globalThis.fetch;
    const requests: string[] = [];
    globalThis.fetch = async url => {
        requests.push(String(url));
        if (String(url) !== thumb) return new Response('<html>expired</html>');
        return new Response(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWQAAAABJRU5ErkJggg==', 'base64'));
    };
    try {
        const expected = {ok: true, args: {imageUrl: thumb}};
        assert.deepEqual(await route.args({...ctx, tail: thumb}), expected);
        assert.deepEqual(requests, []);
        assert.deepEqual(await route.args(ctx), expected);
        assert.deepEqual(requests, [expired, thumb]);
        const missing = {...message, media: undefined, quote: {...message.quote!, media: {md5}}};
        const result = await route.args({...ctx, message: missing});
        assert.ok(!result.ok && result.hint.includes('表情'));
    } finally {
        globalThis.fetch = originalFetch;
    }
}

check().then(() => console.log('✓ avscan quoted sticker'));
