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
  isAutoAllowedAssetTool,
} from '../../../shared/harness/assets';

function ctx(progress = vi.fn()): AssetToolContext {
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
  };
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
});
