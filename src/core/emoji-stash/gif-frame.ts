/** 从 GIF 里挑有内容的一帧，编成 PNG，给看图模型用。 */

const MAX_SIDE = 512;
const MAX_FRAMES = 48;

function interlacedRows(height: number): number[] {
    const rows: number[] = [];
    for (let y = 0; y < height; y += 8) rows.push(y);
    for (let y = 4; y < height; y += 8) rows.push(y);
    for (let y = 2; y < height; y += 4) rows.push(y);
    for (let y = 1; y < height; y += 2) rows.push(y);
    return rows;
}

function readSubBlocks(bytes: Uint8Array, offset: number): {data: Uint8Array; next: number} | null {
    const parts: Uint8Array[] = [];
    let size = 0;
    let cursor = offset;
    while (cursor < bytes.length) {
        const length = bytes[cursor];
        cursor += 1;
        if (length === 0) break;
        if (cursor + length > bytes.length) return null;
        parts.push(bytes.subarray(cursor, cursor + length));
        size += length;
        cursor += length;
    }
    const data = new Uint8Array(size);
    let written = 0;
    for (const part of parts) {
        data.set(part, written);
        written += part.length;
    }
    return {data, next: cursor};
}

function lzwDecode(minCodeSize: number, data: Uint8Array, pixelCount: number): Uint8Array | null {
    if (minCodeSize < 2 || minCodeSize > 8 || pixelCount <= 0) return null;
    const clear = 1 << minCodeSize;
    const eoi = clear + 1;
    const out = new Uint8Array(pixelCount);
    let outLen = 0;
    let codeSize = minCodeSize + 1;
    let nextCode = eoi + 1;
    let dict: number[][] = [];

    const reset = (): void => {
        dict = [];
        for (let i = 0; i < clear; i += 1) dict[i] = [i];
        codeSize = minCodeSize + 1;
        nextCode = eoi + 1;
    };
    reset();

    let acc = 0;
    let bits = 0;
    let pos = 0;
    const readCode = (): number | null => {
        while (bits < codeSize) {
            if (pos >= data.length) return null;
            acc |= data[pos] << bits;
            bits += 8;
            pos += 1;
        }
        const code = acc & ((1 << codeSize) - 1);
        acc >>= codeSize;
        bits -= codeSize;
        return code;
    };

    let prev: number[] | null = null;
    while (outLen < pixelCount) {
        const code = readCode();
        if (code == null || code === eoi) break;
        if (code === clear) {
            reset();
            prev = null;
            continue;
        }
        let entry: number[];
        if (dict[code]) entry = dict[code];
        else if (code === nextCode && prev) entry = prev.concat(prev[0]);
        else return null;
        for (const value of entry) {
            if (outLen >= pixelCount) break;
            out[outLen] = value;
            outLen += 1;
        }
        if (prev && nextCode < 4096) {
            dict[nextCode] = prev.concat(entry[0]);
            nextCode += 1;
            if (nextCode === (1 << codeSize) && codeSize < 12) codeSize += 1;
        }
        prev = entry;
    }
    return outLen > 0 ? out : null;
}

interface GifFrame {
    indices: Uint8Array;
    left: number;
    top: number;
    width: number;
    height: number;
    colors: Uint8Array;
    transparent: number | null;
    disposal: number;
}

function drawFrame(canvas: Uint8Array, screenWidth: number, screenHeight: number, frame: GifFrame): void {
    const {indices, left, top, width, height, colors, transparent} = frame;
    for (let y = 0; y < height; y += 1) {
        const dy = top + y;
        if (dy < 0 || dy >= screenHeight) continue;
        for (let x = 0; x < width; x += 1) {
            const dx = left + x;
            if (dx < 0 || dx >= screenWidth) continue;
            const index = indices[y * width + x];
            if (transparent != null && index === transparent) continue;
            const colorAt = index * 3;
            if (colorAt + 2 >= colors.length) continue;
            const pixel = (dy * screenWidth + dx) * 4;
            canvas[pixel] = colors[colorAt];
            canvas[pixel + 1] = colors[colorAt + 1];
            canvas[pixel + 2] = colors[colorAt + 2];
            canvas[pixel + 3] = 255;
        }
    }
}

function clearFrame(canvas: Uint8Array, screenWidth: number, screenHeight: number, frame: GifFrame): void {
    for (let y = 0; y < frame.height; y += 1) {
        const dy = frame.top + y;
        if (dy < 0 || dy >= screenHeight) continue;
        for (let x = 0; x < frame.width; x += 1) {
            const dx = frame.left + x;
            if (dx < 0 || dx >= screenWidth) continue;
            const pixel = (dy * screenWidth + dx) * 4;
            canvas[pixel] = 0;
            canvas[pixel + 1] = 0;
            canvas[pixel + 2] = 0;
            canvas[pixel + 3] = 0;
        }
    }
}

function inkScore(canvas: Uint8Array): number {
    let score = 0;
    for (let i = 0; i < canvas.length; i += 4) {
        if (canvas[i + 3] < 24) continue;
        if (canvas[i] > 242 && canvas[i + 1] > 242 && canvas[i + 2] > 242) continue;
        score += 1;
    }
    return score;
}

function parseGifFrames(bytes: Uint8Array): {width: number; height: number; frames: GifFrame[]} | null {
    if (bytes.length < 13 || bytes[0] !== 0x47 || bytes[1] !== 0x49 || bytes[2] !== 0x46) return null;
    const width = bytes[6] | (bytes[7] << 8);
    const height = bytes[8] | (bytes[9] << 8);
    if (width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE) return null;
    const packed = bytes[10];
    let cursor = 13;
    let globalColors: Uint8Array | null = null;
    if (packed & 0x80) {
        const count = 2 << (packed & 0x07);
        if (cursor + count * 3 > bytes.length) return null;
        globalColors = bytes.slice(cursor, cursor + count * 3);
        cursor += count * 3;
    }

    const frames: GifFrame[] = [];
    let transparent: number | null = null;
    let disposal = 1;
    while (cursor < bytes.length && frames.length < MAX_FRAMES) {
        const marker = bytes[cursor];
        cursor += 1;
        if (marker === 0x3b) break;
        if (marker === 0x21) {
            if (cursor >= bytes.length) return null;
            const label = bytes[cursor];
            cursor += 1;
            if (label === 0xf9) {
                const block = readSubBlocks(bytes, cursor);
                if (!block || block.data.length < 4) return null;
                disposal = (block.data[0] >> 2) & 0x07;
                transparent = (block.data[0] & 0x01) ? block.data[3] : null;
                cursor = block.next;
                continue;
            }
            const skipped = readSubBlocks(bytes, cursor);
            if (!skipped) return null;
            cursor = skipped.next;
            continue;
        }
        if (marker !== 0x2c) return null;
        if (cursor + 9 > bytes.length) return null;
        const left = bytes[cursor] | (bytes[cursor + 1] << 8);
        const top = bytes[cursor + 2] | (bytes[cursor + 3] << 8);
        const frameWidth = bytes[cursor + 4] | (bytes[cursor + 5] << 8);
        const frameHeight = bytes[cursor + 6] | (bytes[cursor + 7] << 8);
        const imagePacked = bytes[cursor + 8];
        cursor += 9;
        let colors = globalColors;
        if (imagePacked & 0x80) {
            const count = 2 << (imagePacked & 0x07);
            if (cursor + count * 3 > bytes.length) return null;
            colors = bytes.slice(cursor, cursor + count * 3);
            cursor += count * 3;
        }
        if (!colors || cursor >= bytes.length) return null;
        const minCodeSize = bytes[cursor];
        cursor += 1;
        const image = readSubBlocks(bytes, cursor);
        if (!image) return null;
        cursor = image.next;
        const pixelCount = frameWidth * frameHeight;
        if (pixelCount <= 0 || pixelCount > MAX_SIDE * MAX_SIDE) return null;
        const decoded = lzwDecode(minCodeSize, image.data, pixelCount);
        if (!decoded) return null;
        const indices = (imagePacked & 0x40)
            ? deinterlace(decoded, frameWidth, frameHeight)
            : decoded;
        frames.push({
            indices,
            left,
            top,
            width: frameWidth,
            height: frameHeight,
            colors,
            transparent,
            disposal: disposal || 1,
        });
        transparent = null;
        disposal = 1;
    }
    return frames.length ? {width, height, frames} : null;
}

function deinterlace(indices: Uint8Array, width: number, height: number): Uint8Array {
    const out = new Uint8Array(width * height);
    const rows = interlacedRows(height);
    const count = Math.min(indices.length, width * height);
    for (let i = 0; i < count; i += 1) {
        const y = rows[Math.floor(i / width)];
        const x = i % width;
        if (y == null || y >= height) continue;
        out[y * width + x] = indices[i];
    }
    return out;
}

function pickInkFrame(bytes: Uint8Array): {rgba: Uint8Array; width: number; height: number} | null {
    const parsed = parseGifFrames(bytes);
    if (!parsed) return null;
    const canvas = new Uint8Array(parsed.width * parsed.height * 4);
    let bestScore = 0;
    let best: Uint8Array | null = null;
    for (const frame of parsed.frames) {
        const backup = frame.disposal === 3 ? canvas.slice() : null;
        drawFrame(canvas, parsed.width, parsed.height, frame);
        const score = inkScore(canvas);
        if (score > 0 && score >= bestScore) {
            bestScore = score;
            best = canvas.slice();
        }
        if (frame.disposal === 2) clearFrame(canvas, parsed.width, parsed.height, frame);
        else if (frame.disposal === 3 && backup) canvas.set(backup);
    }
    return best ? {rgba: best, width: parsed.width, height: parsed.height} : null;
}

function crc32(buf: Uint8Array): number {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
        crc ^= buf[i];
        for (let bit = 0; bit < 8; bit += 1) {
            crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
        }
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
    const name = new Uint8Array(4);
    for (let i = 0; i < 4; i += 1) name[i] = type.charCodeAt(i);
    const body = new Uint8Array(4 + data.length);
    body.set(name, 0);
    body.set(data, 4);
    const crc = crc32(body);
    const out = new Uint8Array(8 + body.length);
    out[0] = (data.length >>> 24) & 255;
    out[1] = (data.length >>> 16) & 255;
    out[2] = (data.length >>> 8) & 255;
    out[3] = data.length & 255;
    out.set(body, 4);
    out[4 + body.length] = (crc >>> 24) & 255;
    out[5 + body.length] = (crc >>> 16) & 255;
    out[6 + body.length] = (crc >>> 8) & 255;
    out[7 + body.length] = crc & 255;
    return out;
}

async function deflateZlib(data: Uint8Array): Promise<Uint8Array> {
    const stream = new CompressionStream('deflate');
    const compressed = await new Response(new Blob([data]).stream().pipeThrough(stream)).arrayBuffer();
    return new Uint8Array(compressed);
}

async function encodePng(rgba: Uint8Array, width: number, height: number): Promise<Uint8Array> {
    const raw = new Uint8Array(height * (1 + width * 4));
    for (let y = 0; y < height; y += 1) {
        const row = y * (1 + width * 4);
        raw[row] = 0;
        raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), row + 1);
    }
    const ihdr = new Uint8Array(13);
    ihdr[0] = (width >>> 24) & 255;
    ihdr[1] = (width >>> 16) & 255;
    ihdr[2] = (width >>> 8) & 255;
    ihdr[3] = width & 255;
    ihdr[4] = (height >>> 24) & 255;
    ihdr[5] = (height >>> 16) & 255;
    ihdr[6] = (height >>> 8) & 255;
    ihdr[7] = height & 255;
    ihdr[8] = 8;
    ihdr[9] = 6;
    const png = [
        Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
        chunk('IHDR', ihdr),
        chunk('IDAT', await deflateZlib(raw)),
        chunk('IEND', new Uint8Array()),
    ];
    const size = png.reduce((sum, part) => sum + part.length, 0);
    const out = new Uint8Array(size);
    let offset = 0;
    for (const part of png) {
        out.set(part, offset);
        offset += part.length;
    }
    return out;
}

/** 有内容就返回那一帧的 PNG。空帧、太大、解不开都返回 null。 */
export async function gifContentFramePng(bytes: Uint8Array): Promise<Uint8Array | null> {
    try {
        const frame = pickInkFrame(bytes);
        if (!frame) return null;
        return await encodePng(frame.rgba, frame.width, frame.height);
    } catch {
        return null;
    }
}
