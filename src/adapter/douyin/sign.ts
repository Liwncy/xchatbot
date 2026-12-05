import {hmacSha256Hex} from '../../utils/crypto.js';

const SKEW_SECONDS = 600;

export async function signBody(token: string, timestamp: string, body: string): Promise<string> {
    return hmacSha256Hex(token, timestamp + body);
}

export async function verifySignedBody(
    token: string,
    timestamp: string,
    signature: string,
    body: string,
): Promise<boolean> {
    if (!/^\d{10}$/.test(timestamp)) return false;
    const skew = Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp));
    if (skew > SKEW_SECONDS) return false;
    const expected = await signBody(token, timestamp, body);
    if (expected.length !== signature.length) return false;
    return expected === signature;
}
