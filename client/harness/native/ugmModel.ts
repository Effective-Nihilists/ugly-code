import {
  ChunkKind as K,
  HEADER_BYTES,
  TOC_ENTRY_BYTES,
  hashBytes,
  readChunk,
  readHeader,
  readToc,
  type TocEntry,
} from 'ugly-game/assets/ugm';
import { z } from 'zod';

const MiB = 1024 * 1024;
export function inspectUgm(bytes: Uint8Array) {
  const h = readHeader(bytes);
  const start = h.tocOffset + h.chunkCount * TOC_ENTRY_BYTES;
  if (
    h.totalLen !== bytes.length ||
    h.tocOffset !== HEADER_BYTES ||
    start > h.basePayloadLen ||
    h.basePayloadLen > bytes.length ||
    h.chunkCount > 16384
  )
    throw new Error('Invalid UGM file size or table.');
  const toc = readToc(bytes, h);
  const entries = new Map<string, TocEntry>();
  for (const e of toc) {
    const key = [e.kind, e.targetId, e.detailLevel].join('/');
    if (
      entries.has(key) ||
      e.offset < start ||
      e.offset + e.length > bytes.length
    )
      throw new Error('Invalid UGM chunk table.');
    entries.set(key, e);
  }
  const meshes = toc
    .filter(
      (e) =>
        e.kind === K.VTX &&
        entries.has([K.IDX, e.targetId, e.detailLevel].join('/')),
    )
    .sort((a, b) => a.targetId - b.targetId || b.detailLevel - a.detailLevel);
  const images = toc.filter(
    (e) =>
      e.kind === K.MIP &&
      ((bytes[e.offset] === 255 && bytes[e.offset + 1] === 216) ||
        (bytes[e.offset] === 137 && bytes[e.offset + 1] === 80)),
  );
  return { h, toc, meshes, images, bytes, entries };
}

type Container = ReturnType<typeof inspectUgm>;
function checked(file: Container, e: TocEntry) {
  const data = readChunk(file.bytes, e);
  if (hashBytes(data) !== e.hash) throw new Error('Damaged UGM chunk.');
  return data;
}

async function unpack(bytes: Uint8Array, limit: number) {
  if (bytes.length > limit) throw new Error('Model exceeds preview limits.');
  if (bytes[0] !== 31 || bytes[1] !== 139) return bytes.slice();
  const stream = new Blob([bytes.slice()])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'));
  let total = 0;
  const bounded = stream.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(data, controller) {
        total += data.length;
        if (total > limit) throw new Error('Model exceeds preview limits.');
        controller.enqueue(data);
      },
    }),
  );
  return new Uint8Array(await new Response(bounded).arrayBuffer());
}

export function embeddedImage(file: Container, e: TocEntry) {
  const bytes = checked(file, e);
  return new Blob([bytes.slice()], {
    type: bytes[0] === 255 ? 'image/jpeg' : 'image/png',
  });
}

const material = z.object({
  layout: z.literal('pos3 nrm3 uv2 f32'),
  textures: z.object({ albedo: z.number().int().nonnegative() }).optional(),
});
export async function readUgmMesh(file: Container, mesh: TocEntry) {
  const get = (kind: number) =>
    file.entries.get([kind, mesh.targetId, mesh.detailLevel].join('/'));
  const idx = get(K.IDX);
  const mat =
    file.entries.get([K.MAT, mesh.targetId, 0].join('/')) ??
    file.entries.get([K.MAT, 0, 0].join('/'));
  if (!mat || !idx) throw new Error('Unsupported UGM mesh layout.');
  const meta = material.safeParse(
    JSON.parse(
      new TextDecoder().decode(await unpack(checked(file, mat), MiB)),
    ) as unknown,
  );
  if (!meta.success) throw new Error('Unsupported UGM vertex layout.');
  const vb = await unpack(checked(file, mesh), 32 * MiB);
  const ib = await unpack(checked(file, idx), 16 * MiB);
  if (!vb.length || vb.length % 32 || !ib.length || ib.length % 12)
    throw new Error('Invalid UGM triangle data.');
  const vertices = new Float32Array(vb.buffer);
  const indices = new Uint32Array(ib.buffer);
  if (
    !vertices.every(Number.isFinite) ||
    indices.some((i) => i >= vertices.length / 8)
  )
    throw new Error('Invalid UGM vertices or indices.');
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < vertices.length; i += 8)
    for (let j = 0; j < 3; j++) {
      min[j] = Math.min(min[j], vertices[i + j]);
      max[j] = Math.max(max[j], vertices[i + j]);
    }
  const center = min.map((n, i) => (n + max[i]) / 2);
  const radius = Math.hypot(...center.map((n, i) => n - min[i]));
  if (!radius) throw new Error('Model has no extent.');
  for (let i = 0; i < vertices.length; i += 8)
    for (let j = 0; j < 3; j++)
      vertices[i + j] = (vertices[i + j] - center[j]) / radius;
  const albedo = meta.data.textures?.albedo ?? 0;
  const color = file.images
    .filter((e) => e.kind === K.MIP && e.targetId === albedo)
    .sort((a, b) => b.detailLevel - a.detailLevel)
    .at(0);
  const texture = color ? embeddedImage(file, color) : null;
  return { vertices, indices, texture };
}
export type UgmMesh = Awaited<ReturnType<typeof readUgmMesh>>;
