import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { AssetBudget } from '../../../client/harness/assetTools/budget';
import {
  generateImage,
  ImageArgs,
} from '../../../client/harness/assetTools/generateImage';
import { MEDIA_MISSING } from '../../../client/harness/assetTools/mediaBin';
import { nodeAssetFs } from '../../../client/harness/assetTools/nodeFs';
import type {
  AppLink,
  AssetToolContext,
} from '../../../client/harness/assetTools/outcome';
import {
  REF_MAX_BYTES,
  REF_MAX_EDGE,
  uploadReference,
} from '../../../client/harness/assetTools/references';
import type { UglyBotRequest } from '../../../client/harness/assetTools/uglybot';
import {
  fakeApp,
  fakeMedia,
  JPEG_BYTES,
  PNG_BYTES,
} from '../../helpers/assetMedia';
import type { MediaRunner } from '../../../client/harness/assetTools/mediaBin';

let base: string;
let repo: string;
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'refs-')));
  repo = join(base, 'repo');
  await mkdir(join(repo, 'art'), { recursive: true });
  await writeFile(join(repo, 'art/fox.png'), PNG_BYTES);
  await writeFile(join(repo, 'art/cat.jpg'), JPEG_BYTES);
  await writeFile(join(repo, 'art/notes.txt'), 'hello');
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const IMAGE_REPLY = {
  type: 'base64',
  base64: Buffer.from(PNG_BYTES).toString('base64'),
  mime: 'image/png',
  width: 1,
  height: 1,
};

async function setup(
  o: {
    request?: UglyBotRequest;
    media?: MediaRunner;
    app?: AppLink | null;
  } = {},
) {
  let n = 0;
  const ask = vi.fn(async () => ({
    kind: 'chosen' as const,
    optionId: 'cap5',
  }));
  const budget = await AssetBudget.open({
    sessionId: 's1',
    home: base,
    ask,
    publish: () => undefined,
    now: () => 1000,
    newId: () => `id${String(++n)}`,
  });
  const fs = nodeAssetFs();
  const order: string[] = [];
  const request =
    o.request ??
    vi.fn(async (op: string) => {
      order.push(op);
      if (op === 'imageGenQuote') return { userCostUsd: 0.1, exact: true };
      return IMAGE_REPLY;
    });
  const app = o.app === undefined ? fakeApp() : o.app;
  const ctx: AssetToolContext = {
    cwd: repo,
    budget,
    request,
    fetchBytes: async () => new Uint8Array(),
    writeFile: fs.writeFile,
    readFile: fs.readFile,
    target: { exists: fs.exists, realpath: fs.realpath, mkdirp: fs.mkdirp },
    beforeWrite: async () => undefined,
    progress: () => undefined,
    media: o.media ?? fakeMedia(),
    ...(app !== null ? { app } : {}),
  };
  return { ctx, budget, ask, request, order, app };
}

const sig = () => new AbortController().signal;
const imgArgs = (over: Partial<z.input<z.ZodObject<typeof ImageArgs>>> = {}) =>
  z
    .object(ImageArgs)
    .parse({ path: 'out/hero.png', prompt: 'a red fox', ...over });

describe('reference images', () => {
  it('missing magick returns MEDIA_MISSING without spending', async () => {
    const { ctx, budget, ask, request, app } = await setup({
      media: fakeMedia({ missing: true }),
    });
    const out = await generateImage(
      ctx,
      imgArgs({ references: ['art/fox.png'] }),
      sig(),
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.message).toContain(MEDIA_MISSING);
    expect(ask).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(app?.uploads).toEqual([]);
    expect(budget.view().spentUsd).toBe(0);
  });

  it('a reference outside the repo is refused', async () => {
    await writeFile(join(base, 'secret.png'), PNG_BYTES);
    await symlink(join(base, 'secret.png'), join(repo, 'art/link.png'));
    const { ctx, ask, request, app } = await setup();
    for (const p of [
      '../secret.png',
      join(base, 'secret.png'),
      'art/link.png',
    ]) {
      const out = await generateImage(ctx, imgArgs({ references: [p] }), sig());
      expect(out.ok).toBe(false);
      if (!out.ok) expect(out.message).toMatch(/outside the project/);
    }
    expect(ask).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(app?.uploads).toEqual([]);
  });

  it('a file that is not png, jpeg or webp is refused', async () => {
    const { ctx, app } = await setup();
    await expect(uploadReference(ctx, 'art/notes.txt', sig())).rejects.toThrow(
      /PNG, JPEG or WebP/,
    );
    expect(app?.uploads).toEqual([]);
  });

  it('references are uploaded through uploadUrl and PUT before imageGen', async () => {
    const media = fakeMedia();
    const order: string[] = [];
    const app = fakeApp();
    const appFetch = app.fetch;
    const tracked: AppLink = {
      ...app,
      fetch: async (i, init) => {
        order.push('PUT');
        return appFetch(i, init);
      },
    };
    let gen: unknown;
    const request = vi.fn(async (op: string, input: unknown) => {
      order.push(op);
      if (op === 'imageGenQuote') return { userCostUsd: 0.1, exact: true };
      gen = input;
      return IMAGE_REPLY;
    });
    const { ctx, ask } = await setup({ request, media, app: tracked });
    const out = await generateImage(
      ctx,
      imgArgs({ references: ['art/fox.png', 'art/cat.jpg'] }),
      sig(),
    );
    expect(out.ok).toBe(true);
    expect(order).toEqual(['PUT', 'PUT', 'imageGenQuote', 'imageGen']);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(app.uploads.map((u) => u.url)).toEqual([
      'https://code.test/_upload?name=ref.png',
      'https://code.test/_upload?name=ref.jpg',
    ]);
    expect(app.uploads[0]).toMatchObject({
      method: 'PUT',
      headers: {
        'authorization': 'Bearer secret-token',
        'content-type': 'image/png',
      },
    });
    expect(app.uploads[1]?.headers['content-type']).toBe('image/jpeg');
    expect(gen).toMatchObject({
      options: {
        images: [
          'https://cdn.test/temp/u1/1-ref.png',
          'https://cdn.test/temp/u1/2-ref.png',
        ],
      },
    });
    // Shrunk to the provider limit (only when larger) and stripped of metadata.
    expect(media.calls[0]).toEqual(
      expect.arrayContaining([
        '-auto-orient',
        '-strip',
        '-resize',
        `${String(REF_MAX_EDGE)}x${String(REF_MAX_EDGE)}>`,
      ]),
    );
  });

  it('a reference over 10 MB after resizing is refused', async () => {
    const big = new Uint8Array(REF_MAX_BYTES + 1);
    big.set(PNG_BYTES);
    const { ctx, ask, app } = await setup({
      media: fakeMedia({ output: big }),
    });
    const out = await generateImage(
      ctx,
      imgArgs({ references: ['art/fox.png'] }),
      sig(),
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.message).toMatch(/10 MB/);
    expect(ask).not.toHaveBeenCalled();
    expect(app?.uploads).toEqual([]);
  });

  it('a failed PUT spends nothing', async () => {
    const app = fakeApp({ status: 500, body: { error: 'nope' } });
    const { ctx, budget, ask, request } = await setup({ app });
    const out = await generateImage(
      ctx,
      imgArgs({ references: ['art/fox.png'] }),
      sig(),
    );
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.message).toMatch(/upload/i);
      expect(out.message).not.toContain('secret-token');
    }
    expect(ask).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(budget.view().spentUsd).toBe(0);
  });

  it('an upload reply of the wrong shape spends nothing', async () => {
    const app = fakeApp({ body: { url: 'file:///etc/passwd' } });
    const { ctx, ask, request } = await setup({ app });
    const out = await generateImage(
      ctx,
      imgArgs({ references: ['art/fox.png'] }),
      sig(),
    );
    expect(out.ok).toBe(false);
    expect(ask).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('without the app origin and token a reference is refused before anything else', async () => {
    const { ctx, ask, request } = await setup({ app: null });
    const out = await generateImage(
      ctx,
      imgArgs({ references: ['art/fox.png'] }),
      sig(),
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.message).toMatch(/sign/i);
    expect(ask).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('more than four references are rejected by the schema', () => {
    expect(() =>
      imgArgs({ references: ['a.png', 'b.png', 'c.png', 'd.png', 'e.png'] }),
    ).toThrow();
  });
});

describe('useMediaTools', () => {
  it('requests ffmpeg and imagemagick once per page load, ignoring a refusal', async () => {
    const { requestMediaTools } =
      await import('../../../client/harness/ui/useMediaTools');
    const request = vi.fn(async () => {
      throw new Error('denied');
    });
    requestMediaTools(request);
    requestMediaTools(request);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith({
      process: ['ffmpeg', 'imagemagick'],
    });
  });
});

describe('findMediaTool', () => {
  it('looks up ffmpeg and imagemagick (exe magick) under the binaries root', async () => {
    const { findMediaTool } =
      await import('../../../client/harness/assetTools/mediaBin');
    const find = vi.fn((_root: string, name: string, exe?: string) =>
      name === 'imagemagick' && exe === 'magick' ? '/b/magick' : null,
    );
    expect(findMediaTool('magick', find)).toBe('/b/magick');
    expect(findMediaTool('ffmpeg', find)).toBeNull();
    expect(find).toHaveBeenLastCalledWith(expect.any(String), 'ffmpeg');
  });

  it('runTool runs an argv array without a shell', async () => {
    const { runTool } =
      await import('../../../client/harness/assetTools/mediaBin');
    const ok = await runTool(
      process.execPath,
      ['-e', 'process.stdout.write("$HOME;")'],
      {
        cwd: base,
        timeoutMs: 10_000,
        signal: sig(),
      },
    );
    expect(ok).toMatchObject({ code: 0, stdout: '$HOME;' });
    const bad = await runTool(process.execPath, ['-e', 'process.exit(3)'], {
      cwd: base,
      timeoutMs: 10_000,
      signal: sig(),
    });
    expect(bad.code).toBe(3);
  });
});
