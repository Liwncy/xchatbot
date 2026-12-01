import assert from 'node:assert/strict';
import {gengAsk} from '../../src/core/geng/ask.ts';
import {matchRecent, type GengCard} from '../../src/core/geng/match.ts';

assert.deepEqual(gengAsk('去码头整点薯条'), {kind: 'drop', query: '去码头整点薯条'});
assert.deepEqual(gengAsk('去码头整点薯条！'), {kind: 'drop', query: '去码头整点薯条'});
assert.deepEqual(gengAsk('去码头整点薯条是什么梗'), {kind: 'ask', query: '去码头整点薯条'});
assert.deepEqual(gengAsk('48是啥意思'), {kind: 'ask', query: '48'});
assert.equal(gengAsk('这什么意思'), null);
assert.equal(gengAsk('哈哈'), null);
assert.equal(gengAsk('在吗'), null);
assert.equal(gengAsk('今天怎么样'), null);
assert.equal(gengAsk('你好，在吗'), null);
assert.equal(gengAsk(''), null);

const cards: GengCard[] = [
    {title: '去码头整点薯条', aliases: '码头薯条', usage: '接一句', meaning: '出处'},
    {title: '48上单', aliases: 'tes', usage: '接', meaning: ''},
];
assert.equal(matchRecent(cards, '去码头整点薯条')?.title, '去码头整点薯条');
assert.equal(matchRecent(cards, '码头薯条')?.title, '去码头整点薯条');
assert.equal(matchRecent(cards, '48')?.title, '48上单');
assert.equal(matchRecent(cards, 'TES')?.title, '48上单');
assert.equal(matchRecent(cards, '没有这个'), null);
