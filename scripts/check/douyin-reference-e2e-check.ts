import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {parseDouyinInbound} from '../../src/adapter/douyin/parse.ts';
import {sendDouyinReplies} from '../../src/adapter/douyin/send.ts';
import {verifySignedBody} from '../../src/adapter/douyin/sign.ts';
import type {Env} from '../../src/types/env.ts';

const TOKEN = 'douyin-reference-e2e-token';

function readBody(request: import('node:http').IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer) => chunks.push(chunk));
        request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        request.on('error', reject);
    });
}

const received: Array<Record<string, unknown>> = [];
const server = createServer(async (request, response) => {
    const body = await readBody(request);
    const timestamp = request.headers['x-timestamp'];
    const signature = request.headers['x-signature'];
    assert.equal(typeof timestamp, 'string');
    assert.equal(typeof signature, 'string');
    assert.equal(await verifySignedBody(TOKEN, timestamp as string, signature as string, body), true);
    const payload = JSON.parse(body) as Record<string, unknown>;
    received.push(payload);
    response.writeHead(200, {'content-type': 'application/json'});
    response.end(JSON.stringify({ok: true, outboundId: 'douyin-outbound-1'}));
});

await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
const port = (server.address() as import('node:net').AddressInfo).port;

try {
    const message = parseDouyinInbound({
        chatId: '2:9:456',
        senderId: 'user-1',
        senderName: '甲',
        messageId: 'douyin-inbound-1',
        timestamp: Math.floor(Date.now() / 1000),
        source: 'group',
        type: 'text',
        text: '看看这张图',
        referenceInfo: {
            referencedMessageId: '987654',
            hint: '{"refmsg_type":27}',
            referencedUid: 'user-2',
            referencedNickname: '乙',
            referencedText: '原图说明',
            platformMessageType: 27,
            mediaUrl: 'https://media.example.test/media/quoted.jpg',
        },
    });
    assert(message);
    assert.equal(message.quote?.referMessageId?.newIdText, '987654');
    assert.equal(message.quote?.referContent, '原图说明');
    assert.equal(message.quote?.media?.url, 'https://media.example.test/media/quoted.jpg');

    const env = {
        DOUYIN_API_BASE_URL: `http://127.0.0.1:${port}`,
        DOUYIN_TOKEN: TOKEN,
        CHAT_LOG_ENABLE: '0',
        XBOT_KV: {get: async () => null, put: async () => undefined, delete: async () => undefined},
    } as unknown as Env;
    const receipts = await sendDouyinReplies(message, [{type: 'text', content: '收到，我看到了'}], env);
    assert.deepEqual(receipts, [{ok: true, outboundId: 'douyin-outbound-1'}]);
    assert.equal(received.length, 1);
    assert.equal(received[0].type, 'text');
    assert.equal(received[0].text, '收到，我看到了');
    const reference = received[0].referenceInfo as Record<string, unknown>;
    assert.equal(reference.referencedMessageId, '987654');
    assert.equal(reference.hint, '{"refmsg_type":27}');
    assert.equal(reference.mediaUrl, 'https://media.example.test/media/quoted.jpg');
    console.log('douyin reference e2e ok');
} finally {
    server.close();
}
