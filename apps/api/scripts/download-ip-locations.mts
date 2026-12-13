import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';

// DB-IP Lite databases, CC BY 4.0. Update a release and its published
// database checksum together.
// https://db-ip.com/db/download/ip-to-city-lite
// https://db-ip.com/db/download/ip-to-asn-lite
const databases = [
  {
    // Visitor locations (adapters/ip-location.ts).
    name: 'DB-IP City Lite',
    file: 'dbip-city.mmdb',
    url: 'https://download.db-ip.com/free/dbip-city-lite-2026-11.mmdb.gz',
    release: '2026-11',
    sha256: '5f64491f77c2c78b56cd83a88db4ea6c4666874322da38805498bbb754ccc735',
    license: 'dbip-city-license.txt',
    attribution: 'IP Geolocation by DB-IP (https://db-ip.com).',
  },
  {
    // Actor Trust's offline IP-to-ASN lookup (adapters/actor-trust/openasn.ts).
    name: 'DB-IP ASN Lite',
    file: 'openasn.mmdb',
    url: 'https://download.db-ip.com/free/dbip-asn-lite-2026-11.mmdb.gz',
    release: '2026-11',
    sha256: '81565a450281c949fc83745f5ec9cfea70b035163b1152b055645884765d153d',
    license: 'dbip-asn-license.txt',
    attribution: 'IP to ASN data by DB-IP (https://db-ip.com).',
  },
] as const;

const directory = new URL('../dist/data/', import.meta.url);

for (const database of databases) {
  const destination = new URL(database.file, directory);
  let installed: Buffer | undefined;
  try {
    installed = await readFile(destination);
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !('code' in error) ||
      error.code !== 'ENOENT'
    )
      throw error;
  }
  if (
    installed === undefined ||
    createHash('sha256').update(installed).digest('hex') !== database.sha256
  ) {
    const response = await fetch(database.url, {
      signal: AbortSignal.timeout(180_000),
    });
    if (!response.ok)
      throw new Error(`${database.name} download failed: ${response.status}`);
    const archive = Buffer.from(await response.arrayBuffer());
    const contents = gunzipSync(archive, {
      maxOutputLength: 256 * 1024 * 1024,
    });
    if (createHash('sha256').update(contents).digest('hex') !== database.sha256)
      throw new Error(`${database.name} database checksum mismatch`);
    await mkdir(directory, { recursive: true });
    const temporary = new URL(`${database.file}.tmp`, directory);
    await writeFile(temporary, contents);
    await rename(temporary, destination);
  }
  await writeFile(
    new URL(database.license, directory),
    `${database.attribution}\n${database.name} ${database.release}, licensed under CC BY 4.0: https://creativecommons.org/licenses/by/4.0/\nData is unmodified.\n`,
  );
}
