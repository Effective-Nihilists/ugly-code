import { expect, it } from 'vitest';
import {
  inspectUgm,
  readUgmMesh,
} from '../../../client/harness/native/ugmModel';
import { mediaKindForPath } from '../../../client/harness/native/mediaKind';
import { triangle } from '../../fixtures/ugm';

it('opens UGM files and decodes gzipped Wind-Up geometry with optional embedded textures', async () => {
  expect(mediaKindForPath('Clock.UGM')?.kind).toBe('ugm');
  for (const texture of [undefined, new Uint8Array([255, 216, 255])]) {
    const f = inspectUgm(triangle(2, texture));
    const mesh = await readUgmMesh(f, f.meshes[0]);
    expect(mesh.indices.length).toBe(3);
    expect(mesh.vertices.length).toBe(24);
    expect(mesh.texture?.size).toBe(texture?.length);
  }
});
it('rejects invalid indices, partial downloads and corrupt chunks before drawing', async () => {
  const bad = inspectUgm(triangle(3));
  await expect(readUgmMesh(bad, bad.meshes[0])).rejects.toThrow(/indices/);
  const bytes = triangle();
  expect(() => inspectUgm(bytes.slice(0, -1))).toThrow();
  bytes[bytes.length - 1] ^= 1;
  const damaged = inspectUgm(bytes);
  await expect(readUgmMesh(damaged, damaged.meshes[0])).rejects.toThrow(
    /Damaged/,
  );
});
