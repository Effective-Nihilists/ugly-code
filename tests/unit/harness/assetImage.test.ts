import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { imageGenSizes } from 'ugly-app/shared';
import { AssetBudget } from '../../../client/harness/assetTools/budget';
import { nodeAssetFs } from '../../../client/harness/assetTools/nodeFs';
import {
  generateImage,
  ImageArgs,
} from '../../../client/harness/assetTools/generateImage';
import type { AssetToolContext } from '../../../client/harness/assetTools/outcome';
import { FIXED_PRICE_USD } from '../../../client/harness/assetTools/prices';
import {
  AssetOpError,
  callOp,
  type UglyBotRequest,
} from '../../../client/harness/assetTools/uglybot';
import { ImageResultSchema } from '../../../client/harness/assetTools/opSchemas';
import type { ChoiceOutcome } from '../../../shared/harness/types';
import { z } from 'zod';
import {
  editImage,
  EditArgs,
} from '../../../client/harness/assetTools/editImage';
import { MEDIA_MISSING } from '../../../client/harness/assetTools/mediaBin';
import { fakeApp, fakeMedia, PNG_BYTES } from '../../helpers/assetMedia';

let base: string;
let repo: string;
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'img-')));
  repo = join(base, 'repo');
  await mkdir(repo);
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const PNG = Buffer.from('fake png bytes');
const args = (over: Partial<z.input<z.ZodObject<typeof ImageArgs>>> = {}) =>
  z
    .object(ImageArgs)
    .parse({ path: 'img/logo.png', prompt: 'a red fox', ...over });

async function setup(
  request: UglyBotRequest,
  answer: ChoiceOutcome = { kind: 'chosen', optionId: 'cap5' },
) {
  let n = 0;
  const ask = vi.fn(async () => answer);
  const budget = await AssetBudget.open({
    sessionId: 's1',
    home: base,
    ask,
    publish: () => undefined,
    now: () => 1000,
    newId: () => `id${String(++n)}`,
  });
  const progress = vi.fn();
  const fs = nodeAssetFs();
  const order: string[] = [];
  const ctx: AssetToolContext = {
    cwd: repo,
    budget,
    request,
    fetchBytes: async () => new Uint8Array(),
    writeFile: async (p, bytes, mode) => {
      order.push(`write:${p.slice(repo.length + 1)}`);
      await fs.writeFile(p, bytes, mode);
    },
    target: { exists: fs.exists, realpath: fs.realpath, mkdirp: fs.mkdirp },
    beforeWrite: async () => {
      order.push('beforeWrite');
    },
    progress,
  };
  return { ctx, budget, ask, progress, order };
}

const sig = () => new AbortController().signal;

describe('generate_image', () => {
  it('ImageArgs defaults: square, seedream, no overwrite; sizes match ugly-app', () => {
    const a = args();
    expect(a.aspectRatio).toBe('square');
    expect(a.model).toBe('seedream');
    expect(a.overwrite).toBe(false);
    expect(ImageArgs.aspectRatio.unwrap().options).toEqual(imageGenSizes);
  });

  it('writes decoded bytes and settles the fixed price as estimated', async () => {
    const request = vi.fn(async () => ({
      type: 'base64',
      base64: PNG.toString('base64'),
      mime: 'image/png',
      width: 1024,
      height: 1024,
    }));
    const { ctx, budget } = await setup(request);
    const out = await generateImage(
      ctx,
      args({ aspectRatio: 'landscape_16_9' }),
      sig(),
    );
    const path = `${repo}/img/logo.png`;
    expect(out).toEqual({
      ok: true,
      path,
      costUsd: FIXED_PRICE_USD.image,
      estimated: true,
      provider: 'ugly.bot imageGen seedream',
    });
    expect(request).toHaveBeenCalledWith(
      'imageGen',
      {
        model: 'seedream',
        prompt: 'a red fox',
        options: { aspectRatio: 'landscape_16_9' },
      },
      expect.any(AbortSignal),
    );
    expect(await readFile(path)).toEqual(PNG);
    const v = budget.view();
    expect(v.spentUsd).toBeCloseTo(FIXED_PRICE_USD.image);
    expect(v.entries[0]).toMatchObject({
      kind: 'image',
      path,
      estimated: true,
      ok: true,
    });
    expect(v.running).toEqual([]);
    expect(budget.wasWritten(path)).toBe(true);
  });

  it('uses costUsd when the result has one', async () => {
    const { ctx, budget } = await setup(async () => ({
      base64: PNG.toString('base64'),
      width: 1,
      height: 1,
      costUsd: 0.07,
    }));
    const out = await generateImage(ctx, args(), sig());
    expect(out).toMatchObject({ ok: true, costUsd: 0.07, estimated: false });
    expect(budget.view().spentUsd).toBeCloseTo(0.07);
  });

  it('jpeg result renames .png to .jpg with a note', async () => {
    const { ctx } = await setup(async () => ({
      base64: PNG.toString('base64'),
      mime: 'image/jpeg',
      width: 1,
      height: 1,
    }));
    const out = await generateImage(ctx, args(), sig());
    expect(out).toMatchObject({ ok: true, path: `${repo}/img/logo.jpg` });
    if (out.ok) expect(out.note).toMatch(/\.jpg/);
    expect(existsSync(`${repo}/img/logo.jpg`)).toBe(true);
    expect(existsSync(`${repo}/img/logo.png`)).toBe(false);
  });

  it('a .jpeg request stays .jpeg for a jpeg result, with no note', async () => {
    const { ctx } = await setup(async () => ({
      base64: PNG.toString('base64'),
      mime: 'image/jpeg',
      width: 1,
      height: 1,
    }));
    const out = await generateImage(ctx, args({ path: 'a.jpeg' }), sig());
    expect(out).toMatchObject({ ok: true, path: `${repo}/assets/a.jpeg` });
    if (out.ok) expect(out.note).toBeUndefined();
  });

  it('refusal from the budget makes no request', async () => {
    const request = vi.fn(async () => ({}));
    const { ctx } = await setup(request, { kind: 'chosen', optionId: 'off' });
    const out = await generateImage(ctx, args(), sig());
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.message).toMatch(/not to generate/);
    expect(request).not.toHaveBeenCalledWith(
      'imageGen',
      expect.anything(),
      expect.anything(),
    );
  });

  it('a path outside the repo is refused before the budget or a request', async () => {
    const request = vi.fn(async () => ({}));
    const { ctx, ask } = await setup(request);
    const out = await generateImage(ctx, args({ path: '../x.png' }), sig());
    expect(out.ok).toBe(false);
    expect(ask).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('provider error releases and returns the plain message', async () => {
    const { ctx, budget } = await setup(async () => {
      throw new Error('model overloaded');
    });
    const out = await generateImage(ctx, args(), sig());
    expect(out).toEqual({
      ok: false,
      message:
        'Not generated: image generation failed: model overloaded. Tell the user; do not draw it by hand instead.',
    });
    const v = budget.view();
    expect(v.entries).toEqual([]);
    expect(v.spentUsd).toBe(0);
    expect(v.running).toEqual([]);
    // Nothing is left reserved: the full $5 still fits 12 pictures.
    expect(
      budget.maxCostUsd({ ok: true, id: 'x', kind: 'image', priceUsd: 0 }),
    ).toBe(5);
  });

  it('Stop during imageGen records an estimated charge instead of releasing', async () => {
    const ac = new AbortController();
    const { ctx, budget } = await setup(async (op) => {
      if (op !== 'imageGen') throw new Error('no quote');
      ac.abort();
      throw new DOMException('The operation was aborted', 'AbortError');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const out = await generateImage(ctx, args(), ac.signal);
    warn.mockRestore();
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.message).toContain('may have been charged');
      expect(out.message).not.toMatch(/\u2014/);
    }
    expect(budget.view().entries).toEqual([
      expect.objectContaining({
        kind: 'image',
        costUsd: FIXED_PRICE_USD.image,
        estimated: true,
        ok: false,
      }),
    ]);
    expect(budget.view().running).toEqual([]);
  });

  it('a turn stopped before imageGen was sent releases and sends nothing', async () => {
    const ac = new AbortController();
    const request = vi.fn(async (op: string) => {
      if (op !== 'imageGen') throw new Error('no quote');
      return { base64: '', mime: 'image/png' };
    });
    const { ctx, budget } = await setup(request);
    // Stop lands between the reservation and the request.
    ctx.progress = (m) => {
      if (m === 'Generating the picture') ac.abort();
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const out = await generateImage(ctx, args(), ac.signal);
    warn.mockRestore();
    expect(out.ok).toBe(false);
    expect(request).not.toHaveBeenCalledWith(
      'imageGen',
      expect.anything(),
      expect.anything(),
    );
    expect(budget.view().entries).toEqual([]);
    expect(
      budget.maxCostUsd({ ok: true, id: 'x', kind: 'image', priceUsd: 0 }),
    ).toBe(5);
  });

  it('bad response shape is an error, not a crash, and is recorded as charged', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { ctx, budget } = await setup(async () => ({
      url: 'https://x/y.png',
    }));
    const out = await generateImage(ctx, args(), sig());
    expect(out.ok).toBe(false);
    if (!out.ok)
      expect(out.message).toMatch(
        /^Not saved: the picture was generated \(and charged\) but ugly\.bot's response could not be read/,
      );
    expect(budget.view().entries).toEqual([
      expect.objectContaining({
        kind: 'image',
        costUsd: FIXED_PRICE_USD.image,
        estimated: true,
        ok: false,
      }),
    ]);
    expect(budget.view().running).toEqual([]);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it('waits for beforeWrite (the turn snapshot) before writing', async () => {
    let release: (() => void) | undefined;
    const { ctx, order } = await setup(async () => ({
      base64: PNG.toString('base64'),
      width: 1,
      height: 1,
    }));
    ctx.beforeWrite = () =>
      new Promise<void>((r) => {
        order.push('beforeWrite');
        release = r;
      });
    const p = generateImage(ctx, args(), sig());
    for (let i = 0; i < 20 && release === undefined; i++)
      await new Promise((r) => setTimeout(r, 5));
    expect(order).toEqual(['beforeWrite']);
    expect(existsSync(`${repo}/img/logo.png`)).toBe(false);
    release?.();
    expect((await p).ok).toBe(true);
    expect(order).toEqual(['beforeWrite', 'write:img/logo.png']);
  });

  it('a turn stopped while waiting for its snapshot saves nothing and records the charge', async () => {
    const { ctx, budget } = await setup(async () => ({
      base64: PNG.toString('base64'),
      width: 1,
      height: 1,
    }));
    const ac = new AbortController();
    let seen: AbortSignal | undefined;
    ctx.beforeWrite = (signal) => {
      seen = signal;
      ac.abort();
      return Promise.resolve();
    };
    const out = await generateImage(ctx, args(), ac.signal);
    expect(seen).toBe(ac.signal);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.message).toMatch(/stopped/);
    expect(existsSync(`${repo}/img/logo.png`)).toBe(false);
    expect(budget.view().entries).toEqual([
      expect.objectContaining({ ok: false, costUsd: FIXED_PRICE_USD.image }),
    ]);
  });

  it('parallel calls to the same path never clobber each other', async () => {
    let n = 0;
    const { ctx } = await setup(async () => ({
      base64: Buffer.from(`picture ${String(++n)}`).toString('base64'),
      width: 1,
      height: 1,
    }));
    const outs = await Promise.all([
      generateImage(ctx, args(), sig()),
      generateImage(ctx, args(), sig()),
      generateImage(ctx, args(), sig()),
    ]);
    const paths = outs.map((o) => (o.ok ? o.path : o.message)).sort();
    expect(paths).toEqual([
      `${repo}/img/logo-2.png`,
      `${repo}/img/logo-3.png`,
      `${repo}/img/logo.png`,
    ]);
    const contents = await Promise.all(paths.map((p) => readFile(p, 'utf8')));
    expect(new Set(contents).size).toBe(3);
  });

  it('overwrite of a file this session wrote replaces it in place', async () => {
    const { ctx } = await setup(async () => ({
      base64: PNG.toString('base64'),
      width: 1,
      height: 1,
    }));
    const first = await generateImage(ctx, args(), sig());
    const again = await generateImage(ctx, args({ overwrite: true }), sig());
    expect(first).toMatchObject({ ok: true, path: `${repo}/img/logo.png` });
    expect(again).toMatchObject({ ok: true, path: `${repo}/img/logo.png` });
  });

  it('settles before markWritten, so a persist failure there leaks nothing and still reports the file', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { ctx, budget } = await setup(async () => ({
      base64: PNG.toString('base64'),
      width: 1,
      height: 1,
    }));
    vi.spyOn(budget, 'markWritten').mockRejectedValue(new Error('disk full'));
    const out = await generateImage(ctx, args(), sig());
    expect(out).toMatchObject({ ok: true, path: `${repo}/img/logo.png` });
    expect(budget.view().entries).toEqual([
      expect.objectContaining({ ok: true, path: `${repo}/img/logo.png` }),
    ]);
    expect(
      budget.maxCostUsd({ ok: true, id: 'x', kind: 'image', priceUsd: 0 }),
    ).toBeCloseTo(5 - FIXED_PRICE_USD.image);
    err.mockRestore();
  });

  it('reports progress on the running job', async () => {
    let seen: unknown;
    const { ctx, budget, progress } = await setup(async () => {
      seen = structuredClone(budget.view().running);
      return { base64: PNG.toString('base64'), width: 1, height: 1 };
    });
    await generateImage(ctx, args(), sig());
    expect(seen).toEqual([
      expect.objectContaining({ kind: 'image', label: 'a red fox' }),
    ]);
    expect(progress).toHaveBeenCalled();
  });
});

describe('generate_image quotes', () => {
  const okImage = {
    base64: PNG.toString('base64'),
    width: 1,
    height: 1,
  };
  const withQuote = (
    quote: () => Promise<unknown>,
    image: Record<string, unknown> = okImage,
  ) => vi.fn(async (op: string) => (op === 'imageGenQuote' ? quote() : image));

  it('image reserves the quoted price', async () => {
    const request = withQuote(async () => ({
      userCostUsd: 0.08,
      exact: false,
    }));
    const { ctx, ask } = await setup(request);
    let reserved: number | undefined;
    const reserve = ctx.budget.reserve.bind(ctx.budget);
    vi.spyOn(ctx.budget, 'reserve').mockImplementation(async (req, sg) => {
      reserved = req.priceUsd;
      return reserve(req, sg);
    });
    const out = await generateImage(ctx, args(), sig());
    expect(request).toHaveBeenCalledWith(
      'imageGenQuote',
      { model: 'seedream', aspectRatio: 'square' },
      expect.any(AbortSignal),
    );
    expect(reserved).toBe(0.08);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(out).toMatchObject({ ok: true, costUsd: 0.08, estimated: true });
  });

  it('quote failure falls back to the fixed price', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { ctx } = await setup(
      withQuote(async () => {
        throw new Error('unknown op');
      }),
    );
    const out = await generateImage(ctx, args(), sig());
    expect(out).toMatchObject({
      ok: true,
      costUsd: FIXED_PRICE_USD.image,
      estimated: true,
    });
    warn.mockRestore();
  });

  it('real costUsd settles as not estimated', async () => {
    const { ctx, budget } = await setup(
      withQuote(async () => ({ userCostUsd: 0.08, exact: false }), {
        ...okImage,
        costUsd: 0.05,
      }),
    );
    const out = await generateImage(ctx, args(), sig());
    expect(out).toMatchObject({ ok: true, costUsd: 0.05, estimated: false });
    expect(budget.view().spentUsd).toBeCloseTo(0.05);
    expect(budget.view().entries[0]).toMatchObject({ estimated: false });
  });
});

describe('callOp', () => {
  it('throws AssetOpError on a rejected request or a bad shape', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(
      callOp(
        async () => Promise.reject(new Error('402 credits')),
        'imageGen',
        {},
        ImageResultSchema,
      ),
    ).rejects.toMatchObject({
      op: 'imageGen',
      kind: 'rejected',
      message: '402 credits',
    });
    const bad = callOp(
      async () => ({ nope: 1 }),
      'imageGen',
      {},
      ImageResultSchema,
    );
    await expect(bad).rejects.toBeInstanceOf(AssetOpError);
    await expect(bad).rejects.toMatchObject({ kind: 'shape' });
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it('parses a good response, keeping extra keys out of the way', async () => {
    const r = await callOp(
      async () => ({
        type: 'base64',
        base64: 'AA==',
        width: 2,
        height: 3,
        extra: true,
      }),
      'imageGen',
      {},
      ImageResultSchema,
    );
    expect(r).toMatchObject({ base64: 'AA==', width: 2, height: 3 });
  });
});

describe('transparent images and edit_image', () => {
  const reply = {
    type: 'base64',
    base64: PNG.toString('base64'),
    mime: 'image/jpeg',
    width: 1,
    height: 1,
  };
  const KEYED = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 9, 9]);

  it('transparent keys out magenta and writes png', async () => {
    let gen: { prompt?: string } | undefined;
    const request = vi.fn(async (op: string, input: unknown) => {
      if (op === 'imageGenQuote') throw new Error('no quote');
      gen = z.object({ prompt: z.string() }).parse(input);
      return reply;
    });
    const { ctx, budget } = await setup(request);
    const media = fakeMedia({ output: KEYED });
    const out = await generateImage(
      { ...ctx, media },
      args({ path: 'img/sprite.jpg', transparent: true }),
      sig(),
    );
    expect(gen?.prompt).toBe(
      'a red fox, isolated on a flat solid #FF00FF background',
    );
    const path = `${repo}/img/sprite.png`;
    expect(out).toMatchObject({ ok: true, path });
    expect(new Uint8Array(await readFile(path))).toEqual(KEYED);
    const argv = media.calls[0] ?? [];
    expect(argv).toEqual(
      expect.arrayContaining(['-fuzz', '12%', '-transparent', '#FF00FF']),
    );
    expect(argv[argv.length - 1]).toMatch(/^png:/);
    expect(budget.view().entries[0]).toMatchObject({ ok: true, path });
    // The keyed picture is checked for transparency; this one has some, so only the
    // rename note.
    expect(media.calls[1]).toEqual(
      expect.arrayContaining(['-format', '%[opaque]', 'info:']),
    );
    if (out.ok) expect(out.note).not.toMatch(/background could not be removed/);
  });

  it('a key-out that leaves the picture opaque saves it and says so', async () => {
    // Seen live: seedream drew a pink gradient with a long shadow instead of flat
    // #FF00FF, so nothing was keyed out and the tool still reported a transparent sprite.
    const request = vi.fn(async (op: string) => {
      if (op === 'imageGenQuote') throw new Error('no quote');
      return reply;
    });
    const { ctx, budget } = await setup(request);
    const media = fakeMedia({ output: KEYED, info: 'True' });
    const out = await generateImage(
      { ...ctx, media },
      args({ path: 'img/sprite.png', transparent: true }),
      sig(),
    );
    const path = `${repo}/img/sprite.png`;
    expect(out).toMatchObject({ ok: true, path });
    if (out.ok) {
      expect(out.note).toMatch(/background could not be removed/);
      expect(out.note).toMatch(/opaque/);
    }
    expect(new Uint8Array(await readFile(path))).toEqual(KEYED);
    expect(budget.view().entries[0]).toMatchObject({ ok: true, path });
  });

  it('transparent without magick refuses before spending', async () => {
    const request = vi.fn(async () => reply);
    const { ctx, ask } = await setup(request);
    const out = await generateImage(
      { ...ctx, media: fakeMedia({ missing: true }) },
      args({ transparent: true }),
      sig(),
    );
    expect(out).toEqual({
      ok: false,
      message: expect.stringContaining(MEDIA_MISSING),
    });
    expect(ask).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('a failed key-out after delivery is recorded as charged', async () => {
    const request = vi.fn(async (op: string) => {
      if (op === 'imageGenQuote') throw new Error('no quote');
      return reply;
    });
    const { ctx, budget } = await setup(request);
    const out = await generateImage(
      { ...ctx, media: fakeMedia({ code: 1 }) },
      args({ transparent: true }),
      sig(),
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.message).toMatch(/charged/);
    expect(budget.view().spentUsd).toBeCloseTo(FIXED_PRICE_USD.image);
  });

  it('edit_image sends the source as a reference', async () => {
    await mkdir(join(repo, 'img'), { recursive: true });
    await writeFile(join(repo, 'img/logo.png'), PNG_BYTES);
    let gen: unknown;
    const request = vi.fn(async (op: string, input: unknown) => {
      if (op === 'imageGenQuote') return { userCostUsd: 0.05, exact: true };
      gen = input;
      return { ...reply, mime: 'image/png' };
    });
    const { ctx } = await setup(request);
    const app = fakeApp();
    const fs = nodeAssetFs();
    const out = await editImage(
      { ...ctx, media: fakeMedia(), app, readFile: fs.readFile },
      z.object(EditArgs).parse({
        path: 'img/logo-blue.png',
        source: 'img/logo.png',
        instruction: 'make the fox blue',
      }),
      sig(),
    );
    expect(out).toMatchObject({ ok: true, path: `${repo}/img/logo-blue.png` });
    expect(app.uploads).toHaveLength(1);
    expect(gen).toEqual({
      model: 'seedream',
      prompt: 'make the fox blue',
      options: {
        aspectRatio: 'square',
        images: ['https://cdn.test/temp/u1/1-ref.png'],
      },
    });
  });
});
