// The Python sources and their manifest belong to the coding bundle. The
// normal web build may live on the CDN and have a different version.
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const { coding } = JSON.parse(await readFile('shared/TaskBuilds.json', 'utf8'));
const source = 'client/public/coding-agent/indexer';
const dest = join(
  'dist/worker/r2-upload/builds',
  coding.id,
  'coding-agent/indexer',
);
const { files } = JSON.parse(
  await readFile(join(source, 'manifest.json'), 'utf8'),
);
await mkdir(dest, { recursive: true });
for (const name of ['manifest.json', ...files.map((file) => file.path)]) {
  await copyFile(join(source, name), join(dest, name));
}
