import { renderRemediation } from './render.js';
import { templatesFor } from './templates.js';
import type { RemediationInput } from '@agentrail/readiness-contracts';
function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
/** A fix-steps file name outside the fixed safe set: our bug. */
export class RemediationPackageError extends Error {
  override readonly name = 'RemediationPackageError';
}
/** Stored ZIP entries: fixed safe names, sorted order, 1980-01-01 DOS date, no dynamic paths. */
export function packageRemediation(input: RemediationInput): Uint8Array {
  const files = new Map([['SKILL.md', renderRemediation(input).skillMd]]);
  for (const f of input.findings)
    for (const t of templatesFor(f.finding.checkId))
      files.set(
        `references/${t.slug}.md`,
        `${t.steps}\n\n${t.caveat}\n\n${t.reference}\n`,
      );
  const locals: Buffer[] = [],
    central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!/^(?:SKILL\.md|references\/[a-z0-9-]+\.md)$/.test(name))
      throw new RemediationPackageError(
        'Packaging the fix steps failed: a file name is not one of the safe names',
      );
    const filename = Buffer.from(name),
      body = Buffer.from(text),
      crc = crc32(body);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(33, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(body.length, 22);
    local.writeUInt16LE(filename.length, 26);
    locals.push(local, filename, body);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x800, 8);
    header.writeUInt16LE(33, 14);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(body.length, 20);
    header.writeUInt32LE(body.length, 24);
    header.writeUInt16LE(filename.length, 28);
    header.writeUInt32LE(offset, 42);
    central.push(header, filename);
    offset += local.length + filename.length + body.length;
  }
  const directory = Buffer.concat(central),
    end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
