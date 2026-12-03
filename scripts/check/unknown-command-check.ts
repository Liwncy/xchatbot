import assert from 'node:assert/strict';
import {explainableHashBody} from '../../src/plugins/command/unknown/index.ts';

assert.equal(explainableHashBody(''), null);
assert.equal(explainableHashBody('   '), null);
assert.equal(explainableHashBody('内卷'), '内卷');
assert.equal(explainableHashBody('一二三四五六七八九'), '一二三四五六七八九');
assert.equal(explainableHashBody('一二三四五六七八九十'), '一二三四五六七八九十');
assert.equal(explainableHashBody('一二三四五六七八九十甲'), null);

console.log('✓ unknown-command');
