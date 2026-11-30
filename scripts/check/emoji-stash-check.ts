import assert from 'node:assert/strict';
import {
    clearAutoSetting,
    clearPersonaOpen,
    DEFAULT_AUTO_CHANCE,
    matchEmojiRule,
    readPersonaOpen,
    resolveAutoConfig,
    writeAutoSetting,
    writePersonaOpen,
} from '../../src/core/emoji-stash/auto.ts';
import {extractEmojiBracketCommand} from '../../src/core/emoji-stash/brackets.ts';
import {normalizeEmojiStashCategory, resolveEmojiStashCategoryToken} from '../../src/core/emoji-stash/categories.ts';
import {
    emojiPrefixKey,
    fallbackEmojiName,
    isPlaceholderEmojiName,
    nameFromEmojiLabel,
    normalizeChineseTags,
    normalizeTags,
    resolveUniqueEmojiName,
} from '../../src/core/emoji-stash/names.ts';
import {describeEmoji, translateTags} from '../../src/core/emoji-stash/tag-zh.ts';
import {readImageMeta} from '../../src/core/emoji-stash/image-meta.ts';
import {parseEmojiRevise} from '../../src/core/emoji-stash/revise.ts';
import {isDurableImageUrl, isEphemeralImageUrl} from '../../src/core/emoji-stash/urls.ts';

assert.equal(normalizeEmojiStashCategory('REACT'), 'react');
assert.deepEqual(normalizeChineseTags(['无奈', 'shrug', '摊手摊手摊手摊手摊手', '无奈']), ['无奈', '摊手摊手摊手摊手摊手']);
assert.deepEqual(normalizeTags(['cow', 'worried', '无奈', 'cow']), ['牛', '担心', '无奈']);
assert.deepEqual(translateTags(['cat', 'facepalm', 'misc']), ['猫', '捂脸', '杂项']);
assert.equal(describeEmoji('worried_cow', ['cow', 'worried'], 'react').includes('牛'), true);
assert.match(resolveUniqueEmojiName('担心的牛', ['担心的牛'], 'x'), /^担心的牛_[0-9a-z]+$/u);
assert.equal(nameFromEmojiLabel({name: '摊手猫'}, [], 'x'), '摊手猫');
assert.match(nameFromEmojiLabel({description: '无奈摊手'}, ['无奈摊手'], 'x'), /^无奈摊手_[0-9a-z]+$/u);
assert.equal(nameFromEmojiLabel({tags: ['猫', '无奈']}, [], 'x'), '猫无奈');
assert.match(nameFromEmojiLabel(null, ['表情'], 'x'), /^表情_[0-9a-z]+$/u);
assert.equal(isPlaceholderEmojiName('e37dffdc4c975ef8bee6852e770e2e5d6'), true);
assert.equal(isPlaceholderEmojiName('emoji_37dffdc4c975'), true);
assert.equal(isPlaceholderEmojiName('表情'), true);
assert.equal(isPlaceholderEmojiName('表情_77'), true);
assert.equal(isPlaceholderEmojiName('表情_mx2znq2b'), true);
assert.equal(isPlaceholderEmojiName('表情包'), false);
assert.equal(isPlaceholderEmojiName('一片空白'), true);
assert.equal(isPlaceholderEmojiName('看不清'), true);
assert.equal(isPlaceholderEmojiName('纯白猫'), false);
assert.deepEqual(parseEmojiRevise('摊手 名字=猫无奈 说明=无奈地摊手 标签=猫|无奈|摊手 分类=搞笑'), {
    ok: true,
    patch: {name: '摊手', newName: '猫无奈', description: '无奈地摊手', tags: ['猫', '无奈', '摊手'], category: 'funny'},
});
assert.equal(parseEmojiRevise('摊手 分类=没有').ok, false);
assert.equal(parseEmojiRevise('摊手 状态=禁用').ok, false);
assert.equal(emojiPrefixKey('摊手_'), '摊手_');
assert.equal(emojiPrefixKey('  摊 手  '), '摊手');
assert.equal(isPlaceholderEmojiName('摊手猫'), false);
assert.equal(normalizeEmojiStashCategory('没有'), 'misc');
assert.equal(resolveEmojiStashCategoryToken('搞笑'), 'funny');
assert.equal(resolveEmojiStashCategoryToken('funny'), 'funny');
assert.equal(resolveEmojiStashCategoryToken('没有'), null);
assert.deepEqual(extractEmojiBracketCommand('哈哈哈哈[/funny]'), {type: 'category', value: 'funny'});
assert.deepEqual(extractEmojiBracketCommand('来一张[#无奈]'), {type: 'tag', value: '无奈'});
assert.deepEqual(extractEmojiBracketCommand('发[摊手猫]呗'), {type: 'name', value: '摊手猫'});
assert.deepEqual(extractEmojiBracketCommand('[摊手]后面又[/cute]'), {type: 'category', value: 'cute'});
assert.equal(extractEmojiBracketCommand('[狗头]'), null);
assert.equal(extractEmojiBracketCommand('[表情]'), null);
assert.equal(extractEmojiBracketCommand('[Smile]'), null);
assert.equal(extractEmojiBracketCommand('[Doge]'), null);
assert.equal(extractEmojiBracketCommand('[裂开]'), null);
assert.equal(extractEmojiBracketCommand('好的[微笑]'), null);
assert.deepEqual(extractEmojiBracketCommand('好的[微笑][摊手猫]'), {type: 'name', value: '摊手猫'});
assert.deepEqual(extractEmojiBracketCommand('[#无奈]'), {type: 'tag', value: '无奈'});
assert.equal(extractEmojiBracketCommand('没有括号'), null);
assert.equal(fallbackEmojiName('37dffdc4c975ef8bee6852e770e2e5d6').startsWith('emoji_'), true);
assert.match(resolveUniqueEmojiName('shrug_cat', ['shrug_cat'], 'x'), /^shrug_cat_[0-9a-z]+$/u);
assert.match(resolveUniqueEmojiName('shrug_cat', ['shrug_cat', 'shrug_cat_2'], 'x'), /^shrug_cat_[0-9a-z]+$/u);
assert.equal(isEphemeralImageUrl('http://wxapp.tc.qq.com/262/20304/stodownload?m=abc&filekey=xx'), false);
assert.equal(isDurableImageUrl('http://wxapp.tc.qq.com/262/20304/stodownload?m=abc'), true);
assert.equal(isDurableImageUrl('https://file.upfile.live/abc'), true);
assert.equal(isDurableImageUrl('https://mcp.lwcfworker.dpdns.org/i/c81f4663702842c6a69b'), false);
assert.equal(isDurableImageUrl('https://emoji.local/placeholder'), false);
assert.equal(readImageMeta(Uint8Array.from([
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x02, 0x00, 0x03, 0x00,
]).buffer).width, 2);

// 回复配图：关键词规则、三层开关、人格放行
assert.deepEqual(matchEmojiRule('太惨了吧，抱抱'), {tag: '委屈', category: 'sad'});
assert.deepEqual(matchEmojiRule('今天又加班'), {tag: '打工人', category: 'work'});
assert.equal(matchEmojiRule('今天天气不错'), null);

async function autoConfigChecks(): Promise<void> {
    const kvData = new Map<string, string>();
    const fakeEnv = {
        XBOT_KV: {
            get: async (key: string) => kvData.get(key) ?? null,
            put: async (key: string, value: string) => {
                kvData.set(key, value);
            },
            delete: async (key: string) => {
                kvData.delete(key);
            },
        },
    } as unknown as Parameters<typeof resolveAutoConfig>[0];

    let resolved = await resolveAutoConfig(fakeEnv, 'golem', 'room1');
    assert.equal(resolved.config.on, false);
    assert.equal(resolved.config.chance, DEFAULT_AUTO_CHANCE);
    await writeAutoSetting(fakeEnv, 'global', 'golem', 'room1', {on: true, chance: 50});
    resolved = await resolveAutoConfig(fakeEnv, 'golem', 'room1');
    assert.deepEqual([resolved.config.on, resolved.config.chance, resolved.config.onFrom], [true, 50, 'global']);
    await writeAutoSetting(fakeEnv, 'platform', 'golem', 'room1', {chance: 20});
    await writeAutoSetting(fakeEnv, 'session', 'golem', 'room1', {on: false});
    resolved = await resolveAutoConfig(fakeEnv, 'golem', 'room1');
    assert.deepEqual(
        [resolved.config.on, resolved.config.onFrom, resolved.config.chance, resolved.config.chanceFrom],
        [false, 'session', 20, 'platform'],
    );
    resolved = await resolveAutoConfig(fakeEnv, 'golem', 'room2');
    assert.deepEqual([resolved.config.on, resolved.config.chance], [true, 20]);
    await clearAutoSetting(fakeEnv, 'session', 'golem', 'room1');
    resolved = await resolveAutoConfig(fakeEnv, 'golem', 'room1');
    assert.equal(resolved.config.on, true);

    assert.equal(await readPersonaOpen(fakeEnv, 'yinyang'), null);
    await writePersonaOpen(fakeEnv, 'YinYang', {tags: ['无语'], categories: ['funny']});
    assert.deepEqual(await readPersonaOpen(fakeEnv, 'yinyang'), {tags: ['无语'], categories: ['funny']});
    await clearPersonaOpen(fakeEnv, 'yinyang');
    assert.equal(await readPersonaOpen(fakeEnv, 'yinyang'), null);
}

autoConfigChecks().then(() => console.log('✓ emoji-stash'));
