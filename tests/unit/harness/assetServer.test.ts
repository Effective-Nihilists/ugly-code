import { describe, expect, it, vi } from 'vitest';
import type { AssetBudget } from '../../../client/harness/assetTools/budget';
import type { AssetToolContext } from '../../../client/harness/assetTools/outcome';
import {
  ASSET_MCP_TIMEOUT_MS,
  callContext,
  createAssetServer,
  toCallToolResult,
} from '../../../client/harness/assetTools/server';
import {
  ASSET_SERVER,
  ENABLE_3D_GENERATION,
  isAutoAllowedAssetTool,
} from '../../../shared/harness/assets';

function ctx(
  progress = vi.fn(),
  over: Partial<AssetToolContext> = {},
): AssetToolContext {
  return {
    cwd: '/w',
    // The server only hands it to the tools; these tests never reach a tool.
    budget: {} as AssetBudget,
    request: async () => ({}),
    fetchBytes: async () => new Uint8Array(),
    writeFile: async () => undefined,
    target: {
      exists: async () => false,
      realpath: async (p) => p,
      mkdirp: async () => undefined,
    },
    beforeWrite: async () => undefined,
    progress,
    ...over,
  };
}

function textOf(r: { content: { type: string; text?: string }[] }): string {
  const first = r.content[0];
  return first?.type === 'text' ? (first.text ?? '') : '';
}

describe('asset MCP server', () => {
  it('createAssetServer lists generate_image under mcp__ugly_assets__', () => {
    const { server, allowedTools } = createAssetServer(ctx());
    expect(server.type).toBe('sdk');
    expect(server.name).toBe(ASSET_SERVER);
    expect(server.timeout).toBe(ASSET_MCP_TIMEOUT_MS);
    expect(ASSET_MCP_TIMEOUT_MS).toBe(30 * 60_000);
    expect(allowedTools).toContain('mcp__ugly_assets__generate_image');
    expect(allowedTools).toContain('mcp__ugly_assets__edit_image');
    expect(allowedTools.every((t) => t.startsWith('mcp__ugly_assets__'))).toBe(
      true,
    );
    // Only tools that need no prompt are allowed by rule; blender_run must never be.
    expect(allowedTools.every(isAutoAllowedAssetTool)).toBe(true);
    expect(allowedTools).not.toContain('mcp__ugly_assets__blender_run');
  });

  it('toCallToolResult maps ok and refusal', () => {
    const ok = toCallToolResult({
      ok: true,
      path: '/w/a.jpg',
      costUsd: 0.4,
      estimated: true,
      provider: 'ugly.bot imageGen seedream',
      note: 'Saved as .jpg',
    });
    expect(ok.isError).toBeUndefined();
    const first = ok.content[0];
    expect(first?.type).toBe('text');
    if (first?.type === 'text')
      expect(JSON.parse(first.text)).toEqual({
        path: '/w/a.jpg',
        costUsd: 0.4,
        estimated: true,
        provider: 'ugly.bot imageGen seedream',
        note: 'Saved as .jpg',
      });
    const noNote = toCallToolResult({
      ok: true,
      path: '/w/a.png',
      costUsd: 0.1,
      estimated: false,
      provider: 'p',
    });
    const t = noNote.content[0];
    if (t?.type === 'text')
      expect(JSON.parse(t.text)).not.toHaveProperty('note');
    expect(
      toCallToolResult({ ok: false, message: 'Not generated: no.' }),
    ).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'Not generated: no.' }],
    });
  });

  it('callContext takes the signal from extra, else a never-aborting one', () => {
    const ac = new AbortController();
    expect(callContext(ctx(), { signal: ac.signal }).signal).toBe(ac.signal);
    const fallback = callContext(ctx(), undefined).signal;
    expect(fallback).toBeInstanceOf(AbortSignal);
    expect(fallback.aborted).toBe(false);
  });

  it('progress sends notifications/progress when extra has a token, and always calls the base', async () => {
    const base = vi.fn();
    const sendNotification = vi.fn(async () => undefined);
    const c = callContext(ctx(base), {
      signal: new AbortController().signal,
      _meta: { progressToken: 7 },
      sendNotification,
    });
    c.ctx.progress('generating', 0.5);
    expect(base).toHaveBeenCalledWith('generating', 0.5);
    expect(sendNotification).toHaveBeenCalledWith({
      method: 'notifications/progress',
      params: {
        progressToken: 7,
        progress: 0.5,
        total: 1,
        message: 'generating',
      },
    });
    // No token: only the base.
    const plain = vi.fn(async () => undefined);
    callContext(ctx(base), { sendNotification: plain }).ctx.progress('x');
    expect(plain).not.toHaveBeenCalled();
    expect(base).toHaveBeenCalledTimes(2);
  });

  it('in plan mode every paid or writing tool refuses before it touches the budget', async () => {
    const reserve = vi.fn();
    const request = vi.fn(async () => ({ usd: 0.04, exact: true }));
    const c = ctx(vi.fn(), {
      planMode: () => true,
      budget: { reserve } as unknown as AssetBudget,
      request,
    });
    const { tools } = createAssetServer(c);
    const call = async (name: string, args: Record<string, unknown>) => {
      const t = tools.find((x) => x.name === name);
      if (!t) throw new Error(`no tool ${name}`);
      return t.handler(args as never, {});
    };
    const writing: [string, Record<string, unknown>][] = [
      ['generate_image', { path: 'a.png', prompt: 'a cat' }],
      ['edit_image', { path: 'a.png', source: 'b.png', instruction: 'red' }],
      ['generate_sound', { path: 'a.mp3', prompt: 'a click' }],
      ['generate_music', { path: 'a.mp3', prompt: 'a tune' }],
      ...(ENABLE_3D_GENERATION
        ? ([['generate_3d_model', { path: 'a.glb', prompt: 'a ship' }]] as [
            string,
            Record<string, unknown>,
          ][])
        : []),
      ['convert_media', { input: 'a.png', output: 'a.jpg', op: 'convert' }],
      ['blender_run', { script: 'print(1)' }],
    ];
    for (const [name, args] of writing) {
      const r = await call(name, args);
      expect(r.isError, name).toBe(true);
      const text = textOf(r);
      expect(text, name).toContain('plan mode');
      expect(text, name).toContain('plan');
      expect(text, name).not.toMatch(/\u2014/);
    }
    expect(reserve).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    // quote_asset and inspect_media are free and read-only: still allowed.
    const q = await call('quote_asset', { kind: 'image' });
    expect(textOf(q)).not.toContain('plan mode');
    expect(request).toHaveBeenCalled();
    const i = await call('inspect_media', { path: 'missing.png' });
    expect(textOf(i)).not.toContain('plan mode');
  });

  it('outside plan mode the tools run (a bad path is refused by the tool itself)', async () => {
    const c = ctx(vi.fn(), { planMode: () => false });
    const { tools } = createAssetServer(c);
    const t = tools.find((x) => x.name === 'generate_image');
    const r = await t!.handler(
      { path: '../outside.png', prompt: 'a cat' } as never,
      {},
    );
    expect(textOf(r)).not.toContain('plan mode');
  });

  it('a crash in a free tool does not say "Not generated" or forbid making it by hand', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const c = ctx(vi.fn(), {
      target: {
        exists: async () => {
          throw new Error('disk gone');
        },
        realpath: async (p) => p,
        mkdirp: async () => undefined,
      },
      media: {
        find: () => '/bin/magick',
        run: async () => ({ code: 0, stdout: '', stderr: '' }),
      },
    });
    const { tools } = createAssetServer(c);
    const t = tools.find((x) => x.name === 'convert_media');
    const r = await t!.handler(
      { input: 'a.png', output: 'b.jpg', op: 'convert' } as never,
      {},
    );
    err.mockRestore();
    expect(r.isError).toBe(true);
    const text = textOf(r);
    expect(text).toMatch(
      /^Not converted: convert_media failed unexpectedly: disk gone/,
    );
    expect(text).not.toContain('Not generated');
    expect(text).not.toContain('by hand');
  });
});
