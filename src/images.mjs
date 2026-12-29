import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const TYPES = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

/** Decides by content, not by file name, so nothing else can be passed off as a picture. */
export function imageKind(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12) return null;
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]))) return 'png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  if (/^GIF8[79]a/.test(bytes.toString('latin1', 0, 6))) return 'gif';
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

/** Pictures travel as the same "[檔案] C:\..." lines that the desktop app uses for every attachment. */
export const attachLine = (file) => `[檔案] ${file}`;

export function imagesIn(text) {
  return String(text)
    .split(/\r?\n/)
    .map((line) => /^\[檔案\] ([A-Za-z]:\\.*\.(?:png|jpe?g|gif|webp))\s*$/i.exec(line)?.[1])
    .filter(Boolean);
}

/** Checks bytes that came out of an AI tool's own records. */
export function asImage(bytes) {
  const kind = bytes.length <= MAX_IMAGE_BYTES && imageKind(bytes);
  if (!kind) throw new Error('Not a PNG, JPEG, GIF or WebP image of at most 20 MB.');
  return { bytes, mimeType: TYPES[kind] };
}

export async function readImage(file) {
  const { size } = await fs.stat(file);
  if (size > MAX_IMAGE_BYTES) throw new Error('Image is larger than 20 MB.');
  const bytes = await fs.readFile(file);
  const kind = imageKind(bytes);
  if (!kind) throw new Error('Not a PNG, JPEG, GIF or WebP image.');
  return { bytes, mimeType: TYPES[kind] };
}

export async function saveImage(dataDir, bytes) {
  const kind = imageKind(bytes);
  if (!kind) throw new Error('Not a PNG, JPEG, GIF or WebP image.');
  const dir = path.join(dataDir, 'images');
  await fs.mkdir(dir, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  const file = path.join(dir, `${stamp}-${randomBytes(3).toString('hex')}.${kind}`);
  await fs.writeFile(file, bytes, { flag: 'wx' });
  return file;
}

/** Turns the image paths an AI passes to speak into attachment lines. */
export async function withImages(message, images = []) {
  for (const file of images) {
    if (!/^[A-Za-z]:\\/.test(file) || !imagesIn(attachLine(file)).length) {
      throw new Error(`"${file}" must be a full Windows path to a .png, .jpg, .gif or .webp file.`);
    }
    await readImage(file).catch((err) => { throw new Error(`Cannot attach "${file}": ${err.message}`); });
  }
  return [message, ...images.map(attachLine)].join('\n');
}
