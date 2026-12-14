import crypto from 'node:crypto';

export function computeMetaSignature(rawBody: Buffer, appSecret: string): string {
  const hex = crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  return `sha256=${hex}`;
}

export function verifyMetaSignature(
  rawBody: Buffer | undefined,
  signatureHeader: string | undefined,
  appSecret: string,
): boolean {
  if (!rawBody || !Buffer.isBuffer(rawBody) || !signatureHeader) {
    return false;
  }

  const trimmed = signatureHeader.trim();
  const match = /^sha256=([0-9a-f]{64})$/i.exec(trimmed);
  if (!match?.[1]) {
    return false;
  }

  const providedDigest = Buffer.from(match[1], 'hex');
  const expectedDigest = crypto.createHmac('sha256', appSecret).update(rawBody).digest();

  if (providedDigest.length !== expectedDigest.length) {
    return false;
  }

  return crypto.timingSafeEqual(providedDigest, expectedDigest);
}
