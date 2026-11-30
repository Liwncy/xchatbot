import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {inflateSync} from 'node:zlib';
import {gifContentFramePng} from '../../src/core/emoji-stash/gif-frame.ts';

function pngPixels(png: Uint8Array): {width: number; height: number; rgba: Buffer} {
    assert.equal(png[0], 137);
    let offset = 8;
    let width = 0;
    let height = 0;
    const idat: Buffer[] = [];
    while (offset + 8 <= png.length) {
        const length = png[offset] * 2 ** 24 + png[offset + 1] * 2 ** 16 + png[offset + 2] * 2 ** 8 + png[offset + 3];
        const type = Buffer.from(png.subarray(offset + 4, offset + 8)).toString('ascii');
        const data = Buffer.from(png.subarray(offset + 8, offset + 8 + length));
        if (type === 'IHDR') {
            width = data.readUInt32BE(0);
            height = data.readUInt32BE(4);
        }
        if (type === 'IDAT') idat.push(data);
        offset += 12 + length;
    }
    const raw = inflateSync(Buffer.concat(idat));
    const rgba = Buffer.alloc(width * height * 4);
    const stride = 1 + width * 4;
    for (let y = 0; y < height; y += 1) {
        raw.copy(rgba, y * width * 4, y * stride + 1, y * stride + 1 + width * 4);
    }
    return {width, height, rgba};
}

function redCount(rgba: Buffer): number {
    let count = 0;
    for (let i = 0; i < rgba.length; i += 4) {
        if (rgba[i] > 180 && rgba[i + 1] < 80 && rgba[i + 2] < 80 && rgba[i + 3] > 200) count += 1;
    }
    return count;
}

const paths = process.argv.slice(2);
assert.ok(paths.length >= 1, 'pass gif paths');
for (const path of paths) {
    const png = await gifContentFramePng(readFileSync(path));
    assert.ok(png, `no frame from ${path}`);
    const pixels = pngPixels(png);
    const reds = redCount(pixels.rgba);
    assert.ok(reds > 0, `${path} frame has no red, ${pixels.width}x${pixels.height}`);
    console.log(`${path} ${pixels.width}x${pixels.height} red=${reds}`);
}
