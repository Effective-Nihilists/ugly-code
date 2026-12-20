import { existsSync } from 'node:fs';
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
  magickIsOpaque,
  MEDIA_MISSING,
  runTool,
  type MediaRunner,
} from '../../../client/harness/assetTools/mediaBin';
import { nodeAssetFs } from '../../../client/harness/assetTools/nodeFs';
import type { AssetToolContext } from '../../../client/harness/assetTools/outcome';
import { createAssetServer } from '../../../client/harness/assetTools/server';
import {
  ASSET_PROMPT,
  ASSET_TOOL_LIST,
  ENABLE_3D_GENERATION,
} from '../../../shared/harness/assets';
import { z } from 'zod';

const none = {};
const A = (o: object) => ({ op: 'convert' as const, ...o });

const FF = (demuxer: string, input: string) => [
  '-y',
  '-hide_banner',
  '-protocol_whitelist',
  'file',
  '-f',
  demuxer,
  '-i',
  input,
];

describe('buildConvertArgv', () => {
  it('convert: images use magick with pinned coders, audio and video ffmpeg with a pinned demuxer', () => {
    expect(buildConvertArgv(A(none), ['in-0.png'], 'out.jpg')).toEqual({
      tool: 'magick',
      argv: ['png:in-0.png', 'jpeg:out.jpg'],
    });
    expect(buildConvertArgv(A(none), ['in-0.wav'], 'out.mp3')).toEqual({
      tool: 'ffmpeg',
      argv: [...FF('wav', 'in-0.wav'), 'out.mp3'],
    });
  });

  it('refuses an input whose extension has no pinned decoder', () => {
    expect(buildConvertArgv(A(none), ['in-0.m3u8'], 'out.mp4')).toHaveProperty(
      'error',
    );
    expect(buildConvertArgv(A(none), ['in-0.svg'], 'out.png')).toHaveProperty(
      'error',
    );
    expect(buildConvertArgv(A(none), ['in-0.mvg'], 'out.png')).toHaveProperty(
      'error',
    );
    expect(buildConvertArgv(A(none), ['in-0'], 'out.png')).toHaveProperty(
      'error',
    );
  });

  it('resize', () => {
    expect(
      buildConvertArgv(
        { op: 'resize', width: 64, height: 32 },
        ['in-0.png'],
        'out.png',
      ),
    ).toEqual({
      tool: 'magick',
      argv: ['png:in-0.png', '-resize', '64x32', 'png:out.png'],
    });
    expect(
      buildConvertArgv({ op: 'resize', width: 64 }, ['in-0.png'], 'out.png'),
    ).toEqual({
      tool: 'magick',
      argv: ['png:in-0.png', '-resize', '64x', 'png:out.png'],
    });
    expect(
      buildConvertArgv({ op: 'resize', height: 32 }, ['in-0.mp4'], 'out.mp4'),
    ).toEqual({
      tool: 'ffmpeg',
      argv: [...FF('mov', 'in-0.mp4'), '-vf', 'scale=-2:32', 'out.mp4'],
    });
    expect(
      buildConvertArgv({ op: 'resize' }, ['in-0.png'], 'out.png'),
    ).toHaveProperty('error');
    expect(
      buildConvertArgv({ op: 'resize', width: 5 }, ['in-0.wav'], 'out.wav'),
    ).toHaveProperty('error');
  });

  it('trim', () => {
    expect(
      buildConvertArgv(
        { op: 'trim', start: 1, end: 2.5 },
        ['in-0.wav'],
        'out.wav',
      ),
    ).toEqual({
      tool: 'ffmpeg',
      argv: [...FF('wav', 'in-0.wav'), '-ss', '1', '-to', '2.5', 'out.wav'],
    });
    expect(
      buildConvertArgv(
        { op: 'trim', start: 3, end: 2 },
        ['in-0.wav'],
        'out.wav',
      ),
    ).toHaveProperty('error');
    expect(
      buildConvertArgv({ op: 'trim', start: 1 }, ['in-0.png'], 'out.png'),
    ).toHaveProperty('error');
  });

  it('compress', () => {
    expect(
      buildConvertArgv(
        { op: 'compress', quality: 50 },
        ['in-0.png'],
        'out.jpg',
      ),
    ).toEqual({
      tool: 'magick',
      argv: ['png:in-0.png', '-strip', '-quality', '50', 'jpeg:out.jpg'],
    });
    expect(
      buildConvertArgv(
        { op: 'compress', quality: 100 },
        ['in-0.mp4'],
        'out.mp4',
      ),
    ).toEqual({
      tool: 'ffmpeg',
      argv: [...FF('mov', 'in-0.mp4'), '-crf', '18', 'out.mp4'],
    });
    expect(
      buildConvertArgv({ op: 'compress' }, ['in-0.wav'], 'out.mp3'),
    ).toEqual({
      tool: 'ffmpeg',
      argv: [...FF('wav', 'in-0.wav'), '-b:a', '248k', 'out.mp3'],
    });
  });

  it('spritesheet joins rows with +append/-append, never montage (it needs a font the bundled magick lacks)', () => {
    expect(
      buildConvertArgv(
        { op: 'spritesheet', columns: 2 },
        ['in-0.png', 'in-1.jpg', 'in-2.png'],
        'out.png',
        { w: 64, h: 48 },
      ),
    ).toEqual({
      tool: 'magick',
      argv: [
        '(',
        'png:in-0.png',
        'jpeg:in-1.jpg',
        '-background',
        'none',
        '-gravity',
        'center',
        '-extent',
        '64x48',
        '+append',
        ')',
        '(',
        'png:in-2.png',
        '-background',
        'none',
        '-gravity',
        'center',
        '-extent',
        '64x48',
        '+append',
        ')',
        '-background',
        'none',
        '-gravity',
        'northwest',
        '-append',
        '+repage',
        'png:out.png',
      ],
    });
    // The cell size comes from the frames; without it there is no sheet.
    expect(
      buildConvertArgv({ op: 'spritesheet' }, ['in-0.png'], 'out.png'),
    ).toHaveProperty('error');
    expect(
      buildConvertArgv({ op: 'spritesheet' }, ['in-0.wav'], 'out.png', {
        w: 1,
        h: 1,
      }),
    ).toHaveProperty('error');
  });

  it('refuses cross-kind output and unknown output formats', () => {
    expect(buildConvertArgv(A(none), ['in-0.png'], 'out.mp3')).toHaveProperty(
      'error',
    );
    expect(buildConvertArgv(A(none), ['in-0.png'], 'out.xyz')).toHaveProperty(
      'error',
    );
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
    run: vi.fn(async (bin: string, argv: string[], opts) => {
      calls.push({ bin, argv });
      const last = argv[argv.length - 1] ?? '';
      // The spritesheet's size probe: one "w h" line per frame.
      if (last === 'info:' && o.stdout === undefined)
        return {
          code: o.code ?? 0,
          stdout: argv
            .filter((x) => x.includes(':in-'))
            .map(() => '8 8\n')
            .join(''),
          stderr: '',
        };
      const out = join(opts.cwd, last.slice(last.indexOf(':') + 1));
      if (
        last.startsWith('/') === false &&
        last.includes('out.') &&
        (o.code ?? 0) === 0 &&
        o.stderr === undefined &&
        o.stdout === undefined
      )
        await writeFile(out, 'converted');
      return {
        code: o.code ?? 0,
        stdout: o.stdout ?? '',
        stderr: o.stderr ?? '',
      };
    }),
  };
  return m;
}

async function setup(media?: MediaRunner, cwd = repo) {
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
    cwd,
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
  it('names with @, quotes and a project root with [x] all work, and the tool only sees our own names', async () => {
    const root = join(base, "we[x]'s repo");
    await mkdir(root);
    await writeFile(join(root, 'icon@2x.png'), 'x');
    await writeFile(join(root, "Player's sword.png"), 'x');
    const media = runnerWith();
    const { ctx } = await setup(media, root);
    for (const input of ['icon@2x.png', "Player's sword.png"]) {
      const out = await convertMedia(
        ctx,
        cargs({ input, output: 'out/b.png' }),
        sig(),
      );
      expect(out).toMatchObject({ ok: true });
    }
    for (const c of media.calls)
      expect(c.argv.join(' ')).not.toMatch(/icon|Player|we\[x\]/);
    expect(media.calls[0]?.argv[0]).toBe('png:in-0.png');
    const sp = await convertMedia(
      ctx,
      cargs({
        op: 'spritesheet',
        frames: ['icon@2x.png', "Player's sword.png"],
        columns: 2,
        output: 'sheet.png',
      }),
      sig(),
    );
    expect(sp).toMatchObject({ ok: true });
  });

  it('refuses an input with no pinned decoder (.svg), without running a tool', async () => {
    await writeFile(join(repo, 'a.svg'), '<svg/>');
    const media = runnerWith();
    const { ctx } = await setup(media);
    const out = await convertMedia(ctx, cargs({ input: 'a.svg' }), sig());
    expect(out).toMatchObject({ ok: false });
    expect(media.calls).toEqual([]);
  });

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
      'png:in-0.png',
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
    // One prefix, in words that fit: an input is read, not written.
    for (const r of [a, b, c]) {
      if (r.ok) continue;
      expect(r.message).toMatch(/^Not converted: /);
      expect(r.message).not.toContain('Not written');
    }
    if (!a.ok) expect(a.message).not.toContain('Write inside it');
    if (!b.ok) expect(b.message).toContain('outside the project folder');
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

// Real binaries, when this machine has them: content that pretends to be another format
// must not pull a file from outside the project into the output.
const realBin = (t: string): string | null => {
  for (const d of ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']) {
    if (existsSync(join(d, t))) return join(d, t);
  }
  return null;
};
const REAL: MediaRunner = {
  find: (t) => realBin(t),
  run: runTool,
};
const haveReal = realBin('ffmpeg') !== null && realBin('magick') !== null;

describe.skipIf(!haveReal)(
  'decoders are pinned (real ffmpeg and ImageMagick)',
  () => {
    it('an HLS playlist saved as .mp4 cannot pull a file from outside the project', async () => {
      const secret = join(base, 'secret.wav');
      await runTool(
        realBin('ffmpeg') ?? '',
        ['-y', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=1', secret],
        { cwd: base, timeoutMs: 30_000, signal: sig() },
      );
      await writeFile(
        join(repo, 'evil.mp4'),
        `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\n${secret}\n#EXT-X-ENDLIST\n`,
      );
      const { ctx } = await setup(REAL);
      const out = await convertMedia(
        ctx,
        cargs({
          input: 'evil.mp4',
          output: 'o.wav',
          op: 'convert',
          width: undefined,
        }),
        sig(),
      );
      expect(out.ok).toBe(false);
      expect(existsSync(join(repo, 'o.wav'))).toBe(false);
      expect(existsSync(join(repo, 'assets/o.wav'))).toBe(false);
    });

    it('MVG saved as .png cannot pull a file from outside the project', async () => {
      const secret = join(base, 'secret.png');
      await runTool(
        realBin('magick') ?? '',
        ['-size', '8x8', 'xc:red', secret],
        { cwd: base, timeoutMs: 30_000, signal: sig() },
      );
      await writeFile(
        join(repo, 'evil.png'),
        `push graphic-context\nviewbox 0 0 8 8\nimage over 0,0 8,8 '${secret}'\npop graphic-context\n`,
      );
      const { ctx } = await setup(REAL);
      const out = await convertMedia(
        ctx,
        cargs({
          input: 'evil.png',
          output: 'o.jpg',
          op: 'convert',
          width: undefined,
        }),
        sig(),
      );
      expect(out.ok).toBe(false);
    });

    it('real conversions work with awkward names and a [x] project root', async () => {
      const root = join(base, "we[x]'s repo");
      await mkdir(root);
      await runTool(
        realBin('magick') ?? '',
        ['-size', '8x8', 'xc:blue', join(root, 'icon@2x.png')],
        { cwd: base, timeoutMs: 30_000, signal: sig() },
      );
      const { ctx } = await setup(REAL, root);
      const out = await convertMedia(
        ctx,
        cargs({ input: 'icon@2x.png', output: 'small.png', width: 4 }),
        sig(),
      );
      expect(out).toMatchObject({ ok: true });
      expect(
        await inspectMedia(ctx, { path: 'icon@2x.png' }, sig()),
      ).toMatchObject({ ok: true, info: { width: 8, height: 8 } });
    });

    it('a spritesheet of mixed frame sizes is built without montage', async () => {
      const bin = realBin('magick') ?? '';
      const mk = (spec: string, size: string, name: string) =>
        runTool(bin, ['-size', size, spec, `png:${join(repo, name)}`], {
          cwd: repo,
          timeoutMs: 30_000,
          signal: sig(),
        });
      await mk('xc:red', '64x64', 'a.png');
      await mk('xc:blue', '40x30', 'b.png');
      await mk('xc:green', '64x64', 'c.png');
      const { ctx } = await setup(REAL);
      const out = await convertMedia(
        ctx,
        cargs({
          op: 'spritesheet',
          input: 'sheet.png',
          output: 'sheet.png',
          frames: ['a.png', 'b.png', 'c.png'],
          columns: 2,
          width: undefined,
        }),
        sig(),
      );
      expect(out).toMatchObject({ ok: true });
      expect(
        await inspectMedia(ctx, { path: 'assets/sheet.png' }, sig()),
      ).toMatchObject({ ok: true, info: { width: 128, height: 128 } });
    });

    it('magickIsOpaque tells an opaque PNG from one with transparency', async () => {
      const bin = realBin('magick') ?? '';
      const make = async (spec: string): Promise<Uint8Array> => {
        const f = join(base, `${String(Math.random())}.png`);
        await runTool(bin, ['-size', '8x8', spec, `png32:${f}`], {
          cwd: base,
          timeoutMs: 30_000,
          signal: sig(),
        });
        return new Uint8Array(await readFile(f));
      };
      expect(
        await magickIsOpaque(REAL, bin, await make('xc:#f14170'), sig()),
      ).toBe(true);
      expect(
        await magickIsOpaque(REAL, bin, await make('xc:none'), sig()),
      ).toBe(false);
    });
  },
);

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
    const out = await inspectMedia(ctx, { path: '../s.mp4' }, sig());
    expect(out).toMatchObject({ ok: false });
    if (!out.ok) {
      expect(out.message).toContain('outside the project folder');
      expect(out.message).not.toContain('Not written');
      expect(out.message).not.toContain('Write inside it');
    }
    await writeFile(join(repo, 'a.mp4'), 'x');
    expect(await inspectMedia(ctx, { path: 'a.mp4' }, sig())).toEqual({
      ok: false,
      message: MEDIA_MISSING,
    });
  });
});

describe('ASSET_TOOL_LIST matches the server', () => {
  it('every listed tool is registered, and every registered tool is listed', async () => {
    const { ctx } = await setup();
    const { toolNames } = createAssetServer(ctx);
    const listed = ASSET_TOOL_LIST.map((t) => t.name);
    expect([...toolNames].sort()).toEqual([...listed].sort());
  });
});

describe('3D generation switch', () => {
  it('is off by default and hides generate_3d_model everywhere', async () => {
    expect(ENABLE_3D_GENERATION).toBe(false);
    const { ctx } = await setup();
    const { toolNames, tools, allowedTools } = createAssetServer(ctx);
    expect(toolNames).not.toContain('generate_3d_model');
    expect(tools.map((t) => t.name)).not.toContain('generate_3d_model');
    expect(allowedTools.join(' ')).not.toContain('generate_3d_model');
    expect(ASSET_TOOL_LIST.map((t) => t.name)).not.toContain(
      'generate_3d_model',
    );
    expect(ASSET_PROMPT).not.toMatch(/3d|generate_3d_model/i);
  });
});
