import { gzipSync } from 'node:zlib';
import { packUgm, ChunkKind as K, type ChunkIn } from 'ugly-game/assets/ugm';
export function triangle(index = 2, texture?: Uint8Array) {
  const chunk = (kind: ChunkIn['kind'], bytes: Uint8Array): ChunkIn => ({
    kind,
    detailLevel: 0,
    targetId: 0,
    base: true,
    bytes: gzipSync(bytes),
  });
  const vertices = new Float32Array([
    -1, -1, 0, 0, 0, -1, 0, 0, 1, -1, 0, 0, 0, -1, 1, 0, 0, 1, 0, 0, 0, -1, 0.5,
    1,
  ]);
  return packUgm(
    [
      chunk(K.VTX, new Uint8Array(vertices.buffer)),
      chunk(K.IDX, new Uint8Array(new Uint32Array([0, 1, index]).buffer)),
      chunk(
        K.MAT,
        new TextEncoder().encode(
          JSON.stringify({ layout: 'pos3 nrm3 uv2 f32' }),
        ),
      ),
      ...(texture ? [{ ...chunk(K.MIP, texture), bytes: texture }] : []),
    ],
    { formatVersion: 1, renderIRVersion: 1, flags: 0, bounds: [0, 0, 0, 2] },
  );
}
