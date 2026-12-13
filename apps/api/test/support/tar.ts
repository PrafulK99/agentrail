/**
 * A tar, by hand, for the cases a real run has not produced. The format is
 * 512-byte headers followed by content padded to 512, which is little enough
 * to write here and keeps a second library out of the test. An entry with a
 * third element is a symbolic link to it.
 */
export function buildTar(
  entries: ReadonlyArray<readonly [string, Buffer, string?]>,
): Buffer {
  const blocks: Buffer[] = [];
  for (const [name, content, linkTarget] of entries) {
    const header = Buffer.alloc(512);
    header.write(name, 0, 100, 'utf8');
    header.write('0000644\0', 100, 8, 'utf8');
    header.write('0000000\0', 108, 8, 'utf8');
    header.write('0000000\0', 116, 8, 'utf8');
    header.write(
      `${content.length.toString(8).padStart(11, '0')}\0`,
      124,
      12,
      'utf8',
    );
    header.write('00000000000\0', 136, 12, 'utf8');
    header.write('        ', 148, 8, 'utf8'); // checksum, blank while summing
    // A regular file, or a symbolic link with where it points.
    header.write(linkTarget === undefined ? '0' : '2', 156, 1, 'utf8');
    if (linkTarget !== undefined) header.write(linkTarget, 157, 100, 'utf8');
    header.write('ustar\0', 257, 6, 'utf8');
    header.write('00', 263, 2, 'utf8');

    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'utf8');

    blocks.push(
      header,
      content,
      Buffer.alloc((512 - (content.length % 512)) % 512),
    );
  }
  // Two empty blocks end an archive.
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}
