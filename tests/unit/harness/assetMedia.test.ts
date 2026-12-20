import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AssetBudget } from '../../../client/harness/assetTools/budget';
import {
  buildConvertArgv,
  ConvertArgs,
  convertMedia,
  inspectMedia,
  parseFfmpegInfo,
} from '../../../client/harness/assetTools/media';
import {
  MEDIA_MISSING,
  type MediaRunner,
} from '../../../client/harness/assetTools/mediaBin';
import { nodeAssetFs } from '../../../client/harness/assetTools/nodeFs';
import type { AssetToolContext } from '../../../client/harness/assetTools/outcome';
import { createAssetServer } from '../../../client/harness/assetTools/server';
import { ASSET_TOOL_LIST } from '../../../shared/harness/assets';
import { z } from 'zod';

const none = {};
const A = (o: object) => ({ op: 'convert' as const, ...o });

describe('buildConvertArgv', () => {
  it('convert: images use magick, audio and video use ffmpeg -y -hide_banner', () => {
    expect(buildConvertArgv(A(none), ['/p/a.png'], '/t/o.jpg')).toEqual({
      tool: 'magick',
      argv: ['/p/a.png', '/t/o.jpg'],
    });
    expect(buildConvertArgv(A(none), ['/p/a.wav'], '/t/o.mp3')).toEqual({
      tool: 'ffmpeg',
      argv: ['-y', '-hide_banner', '-i', '/p/a.wav', '/t/o.mp3'],
    });
  });

  it('resize', () => {
    expect(
      buildConvertArgv(
        { op: 'resize', width: 64, height: 32 },
        ['/p/a.png'],
        '/t/o.png',
      ),
    ).toEqual({
      tool: 'magick',
      argv: ['/p/a.png', '-resize', '64x32', '/t/o.png'],
    });
    expect(
      buildConvertArgv({ op: 'resize', width: 64 }, ['/p/a.png'], '/t/o.png'),
    ).toEqual({
      tool: 'magick',
      argv: ['/p/a.png', '-resize', '64x', '/t/o.png'],
    });
    expect(
      buildConvertArgv({ op: 'resize', height: 32 }, ['/p/a.mp4'], '/t/o.mp4'),
    ).toEqual({
      tool: 'ffmpeg',
      argv: [
        '-y',
        '-hide_banner',
        '-i',
        '/p/a.mp4',
        '-vf',
        'scale=-2:32',
        '/t/o.mp4',
      ],
    });
    expect(
      buildConvertArgv({ op: 'resize' }, ['/p/a.png'], '/t/o.png'),
    ).toHaveProperty('error');
    expect(
      buildConvertArgv({ op: 'resize', width: 5 }, ['/p/a.wav'], '/t/o.wav'),
    ).toHaveProperty('error');
  });

  it('trim', () => {
    expect(
      buildConvertArgv(
        { op: 'trim', start: 1, end: 2.5 },
        ['/p/a.wav'],
        '/t/o.wav',
      ),
    ).toEqual({
      tool: 'ffmpeg',
      argv: [
        '-y',
        '-hide_banner',
        '-i',
        '/p/a.wav',
        '-ss',
        '1',
        '-to',
        '2.5',
        '/t/o.wav',
      ],
    });
    expect(
      buildConvertArgv(
        { op: 'trim', start: 3, end: 2 },
        ['/p/a.wav'],
        '/t/o.wav',
      ),
    ).toHaveProperty('error');
    expect(
      buildConvertArgv({ op: 'trim', start: 1 }, ['/p/a.png'], '/t/o.png'),
    ).toHaveProperty('error');
  });

  it('compress', () => {
    expect(
      buildConvertArgv(
        { op: 'compress', quality: 50 },
        ['/p/a.png'],
        '/t/o.jpg',
      ),
    ).toEqual({
      tool: 'magick',
      argv: ['/p/a.png', '-strip', '-quality', '50', '/t/o.jpg'],
    });
    expect(
      buildConvertArgv(
        { op: 'compress', quality: 100 },
        ['/p/a.mp4'],
        '/t/o.mp4',
      ),
    ).toEqual({
      tool: 'ffmpeg',
      argv: ['-y', '-hide_banner', '-i', '/p/a.mp4', '-crf', '18', '/t/o.mp4'],
    });
    expect(
      buildConvertArgv({ op: 'compress' }, ['/p/a.wav'], '/t/o.mp3'),
    ).toEqual({
      tool: 'ffmpeg',
      argv: [
        '-y',
        '-hide_banner',
        '-i',
        '/p/a.wav',
        '-b:a',
        '248k',
        '/t/o.mp3',
      ],
    });
  });

  it('spritesheet uses magick montage -tile <columns>x', () => {
    expect(
      buildConvertArgv(
        { op: 'spritesheet', columns: 4 },
        ['/p/1.png', '/p/2.png'],
        '/t/o.png',
      ),
    ).toEqual({
      tool: 'magick',
      argv: [
        'montage',
        '/p/1.png',
        '/p/2.png',
        '-background',
        'none',
        '-geometry',
        '+0+0',
        '-tile',
        '4x',
        '/t/o.png',
      ],
    });
    expect(
      buildConvertArgv({ op: 'spritesheet' }, ['/p/1.wav'], '/t/o.png'),
    ).toHaveProperty('error');
  });

  it('refuses cross-kind output, unknown formats and path characters that tools read specially', () => {
    expect(buildConvertArgv(A(none), ['/p/a.png'], '/t/o.mp3')).toHaveProperty(
      'error',
    );
    expect(buildConvertArgv(A(none), ['/p/a.png'], '/t/o.xyz')).toHaveProperty(
      'error',
    );
    expect(
      buildConvertArgv(A(none), ['/p/a:b.png'], '/t/o.png'),
    ).toHaveProperty('error');
    expect(
      buildConvertArgv(A(none), ['/p/a%d.png'], '/t/o.png'),
    ).toHaveProperty('error');
  });
});

let base: string;
let repo: string;
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'media-')));
  repo = join(base, 'repo');
  await mkdir(repo);
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

function runnerWith(
  o: {
    missing?: boolean;
    stderr?: string;
    stdout?: string;
    code?: number;
  } = {},
) {
  const calls: { bin: string; argv: string[] }[] = [];
  const m: MediaRunner & { calls: typeof calls } = {
    calls,
    find: (t) => (o.missing === true ? null : `/fake/${t}`),
    run: vi.fn(async (bin: string, argv: string[]) => {
      calls.push({ bin, argv });
      const last = argv[argv.length - 1] ?? '';
      if (
        last.startsWith('/') &&
        (o.code ?? 0) === 0 &&
        o.stderr === undefined &&
        o.stdout === undefined
      )
        await writeFile(last, 'converted');
      return {
        code: o.code ?? 0,
        stdout: o.stdout ?? '',
        stderr: o.stderr ?? '',
      };
    }),
  };
  return m;
}

async function setup(media?: MediaRunner) {
  const budget = await AssetBudget.open({
    sessionId: 's1',
    home: base,
    ask: async () => ({ kind: 'chosen', optionId: 'cap5' }),
    publish: () => undefined,
    now: () => 1000,
    newId: () => 'id',
  });
  const fs = nodeAssetFs();
  const order: string[] = [];
  const ctx: AssetToolContext = {
    cwd: repo,
    budget,
    request: async () => ({}),
    fetchBytes: async () => new Uint8Array(),
    writeFile: async (p, b, mode) => {
      order.push('write');
      await fs.writeFile(p, b, mode);
    },
    target: { exists: fs.exists, realpath: fs.realpath, mkdirp: fs.mkdirp },
    beforeWrite: async () => {
      order.push('beforeWrite');
    },
    progress: () => undefined,
    readFile: fs.readFile,
    ...(media !== undefined ? { media } : {}),
  };
  return { ctx, order, budget };
}

const sig = () => new AbortController().signal;
const cargs = (o: object) =>
  z.object(ConvertArgs).parse({
    input: 'a.png',
    output: 'out/b.png',
    op: 'resize',
    width: 8,
    ...o,
  });

describe('convertMedia', () => {
  it('runs the tool on contained paths, snapshots first, writes the result and returns its path at cost 0', async () => {
    await writeFile(join(repo, 'a.png'), 'x');
    const media = runnerWith();
    const { ctx, order } = await setup(media);
    const out = await convertMedia(ctx, cargs({}), sig());
    expect(out).toEqual({
      ok: true,
      path: join(repo, 'out/b.png'),
      costUsd: 0,
      estimated: false,
      provider: 'imagemagick',
    });
    expect(order).toEqual(['beforeWrite', 'write']);
    expect(await readFile(join(repo, 'out/b.png'), 'utf8')).toBe('converted');
    expect(media.calls[0]?.argv.slice(0, 3)).toEqual([
      join(repo, 'a.png'),
      '-resize',
      '8x',
    ]);
  });

  it('reports ffmpeg as the provider for audio', async () => {
    await writeFile(join(repo, 'a.wav'), 'x');
    const { ctx } = await setup(runnerWith());
    const out = await convertMedia(
      ctx,
      cargs({
        input: 'a.wav',
        output: 'b.wav',
        op: 'trim',
        start: 1,
        width: undefined,
      }),
      sig(),
    );
    expect(out).toMatchObject({ ok: true, provider: 'ffmpeg' });
  });

  it('never replaces an existing file without overwrite; takes -2', async () => {
    await writeFile(join(repo, 'a.png'), 'x');
    await mkdir(join(repo, 'out'));
    await writeFile(join(repo, 'out/b.png'), 'mine');
    const { ctx } = await setup(runnerWith());
    const out = await convertMedia(ctx, cargs({}), sig());
    expect(out).toMatchObject({ ok: true, path: join(repo, 'out/b-2.png') });
    expect(await readFile(join(repo, 'out/b.png'), 'utf8')).toBe('mine');
  });

  it('paths outside the repo are refused', async () => {
    await writeFile(join(base, 'secret.png'), 'x');
    const { ctx } = await setup(runnerWith());
    const a = await convertMedia(ctx, cargs({ input: '../secret.png' }), sig());
    expect(a.ok).toBe(false);
    await writeFile(join(repo, 'a.png'), 'x');
    const b = await convertMedia(ctx, cargs({ output: '../evil.png' }), sig());
    expect(b.ok).toBe(false);
    const c = await convertMedia(
      ctx,
      cargs({ op: 'spritesheet', frames: ['../secret.png'] }),
      sig(),
    );
    expect(c.ok).toBe(false);
  });

  it('missing tool returns MEDIA_MISSING', async () => {
    await writeFile(join(repo, 'a.png'), 'x');
    const noRunner = await setup();
    expect(await convertMedia(noRunner.ctx, cargs({}), sig())).toEqual({
      ok: false,
      message: `Not converted: ${MEDIA_MISSING}`,
    });
    const { ctx } = await setup(runnerWith({ missing: true }));
    expect(await convertMedia(ctx, cargs({}), sig())).toEqual({
      ok: false,
      message: `Not converted: ${MEDIA_MISSING}`,
    });
  });

  it('a failing tool writes nothing', async () => {
    await writeFile(join(repo, 'a.png'), 'x');
    const { ctx, order } = await setup(
      runnerWith({ code: 1, stderr: 'bad input' }),
    );
    const out = await convertMedia(ctx, cargs({}), sig());
    expect(out).toMatchObject({ ok: false });
    expect(order).toEqual([]);
  });
});

const FFMPEG_STDERR = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'a.mp4':
  Duration: 00:01:02.50, start: 0.000000, bitrate: 1200 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(progressive), 1280x720 [SAR 1:1 DAR 16:9], 1100 kb/s, 30 fps, 30 tbr, 15360 tbn (default)
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, stereo, fltp, 96 kb/s (default)
At least one output file must be specified`;

function glb(json: object): Uint8Array {
  let j = JSON.stringify(json);
  while (j.length % 4) j += ' ';
  const jb = new TextEncoder().encode(j);
  const out = new Uint8Array(20 + jb.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, 0x46546c67, true);
  v.setUint32(4, 2, true);
  v.setUint32(8, out.length, true);
  v.setUint32(12, jb.length, true);
  v.setUint32(16, 0x4e4f534a, true);
  out.set(jb, 20);
  return out;
}

describe('inspectMedia', () => {
  it('inspect parses an ffmpeg stderr fixture', async () => {
    await writeFile(join(repo, 'a.mp4'), 'x');
    const { ctx } = await setup(runnerWith({ code: 1, stderr: FFMPEG_STDERR }));
    expect(await inspectMedia(ctx, { path: 'a.mp4' }, sig())).toEqual({
      ok: true,
      info: {
        durationSeconds: 62.5,
        bitrateKbps: 1200,
        container: 'mov,mp4,m4a,3gp,3g2,mj2',
        videoCodec: 'h264',
        width: 1280,
        height: 720,
        fps: 30,
        audioCodec: 'aac',
        sampleRateHz: 44100,
        channels: 'stereo',
      },
    });
    expect(parseFfmpegInfo('nope')).toMatchObject({ ok: false });
  });

  it('inspects a picture with magick identify', async () => {
    await writeFile(join(repo, 'a.png'), 'x');
    const media = runnerWith({ stdout: '64 32 PNG srgba' });
    const { ctx } = await setup(media);
    expect(await inspectMedia(ctx, { path: 'a.png' }, sig())).toEqual({
      ok: true,
      info: { width: 64, height: 32, format: 'png', channels: 'srgba' },
    });
    expect(media.calls[0]?.argv.slice(0, 3)).toEqual([
      'identify',
      '-format',
      '%w %h %m %[channels]',
    ]);
  });

  it('inspect reads a tiny glb fixture', async () => {
    const bytes = glb({
      asset: { version: '2.0' },
      meshes: [{}, {}],
      materials: [{}],
      nodes: [{}, {}, {}],
    });
    await writeFile(join(repo, 'cube.glb'), bytes);
    const { ctx } = await setup();
    expect(await inspectMedia(ctx, { path: 'cube.glb' }, sig())).toEqual({
      ok: true,
      info: {
        format: 'glb',
        version: 2,
        meshes: 2,
        materials: 1,
        animations: 0,
        nodes: 3,
        bytes: bytes.length,
      },
    });
    await writeFile(join(repo, 'bad.glb'), 'not a glb at all, really');
    expect(await inspectMedia(ctx, { path: 'bad.glb' }, sig())).toMatchObject({
      ok: false,
    });
  });

  it('refuses paths outside the repo and reports a missing tool', async () => {
    await writeFile(join(base, 's.mp4'), 'x');
    const { ctx } = await setup(runnerWith({ missing: true }));
    expect(await inspectMedia(ctx, { path: '../s.mp4' }, sig())).toMatchObject({
      ok: false,
    });
    await writeFile(join(repo, 'a.mp4'), 'x');
    expect(await inspectMedia(ctx, { path: 'a.mp4' }, sig())).toEqual({
      ok: false,
      message: MEDIA_MISSING,
    });
  });
});

describe('ASSET_TOOL_LIST matches the server', () => {
  // Task 13 registers blender_run: delete this set's entry then.
  const NOT_YET_REGISTERED = new Set(['blender_run']);

  it('every listed tool is registered, and every registered tool is listed', async () => {
    const { ctx } = await setup();
    const { toolNames } = createAssetServer(ctx);
    const listed = ASSET_TOOL_LIST.map((t) => t.name).filter(
      (n) => !NOT_YET_REGISTERED.has(n),
    );
    expect([...toolNames].sort()).toEqual([...listed].sort());
  });
});
