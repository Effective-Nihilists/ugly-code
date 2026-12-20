// The in-process MCP server that gives Claude ugly-code's asset tools. The only file in
// assetTools that imports the SDK; the tools themselves are plain functions.
import {
  createSdkMcpServer,
  tool,
  type McpSdkServerConfigWithInstance,
} from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  ASSET_SERVER,
  assetToolName,
  isAutoAllowedAssetTool,
  ENABLE_3D_GENERATION,
} from '../../../shared/harness/assets';
import { blenderRun, BlenderArgs } from './blender';
import { EditArgs, editImage } from './editImage';
import { generateImage, ImageArgs } from './generateImage';
import { generateModel3d, Model3dArgs } from './generateModel3d';
import { generateSound, MusicArgs, SoundArgs } from './generateSound';
import { convertMedia, ConvertArgs, inspectMedia, InspectArgs } from './media';
import { quoteAsset, QuoteArgs } from './quote';
import type { AssetToolContext, ToolOutcome } from './outcome';

/** A 3D model or a music track can take many minutes; the default MCP timeout is too short to rely on. */
export const ASSET_MCP_TIMEOUT_MS = 30 * 60_000;

export type CallToolResult = Awaited<ReturnType<Parameters<typeof tool>[3]>>;

export function toCallToolResult(o: ToolOutcome): CallToolResult {
  if (!o.ok)
    return { isError: true, content: [{ type: 'text', text: o.message }] };
  const body = {
    path: o.path,
    costUsd: o.costUsd,
    estimated: o.estimated,
    provider: o.provider,
    ...(o.note !== undefined ? { note: o.note } : {}),
  };
  return { content: [{ type: 'text', text: JSON.stringify(body) }] };
}

const SignalExtra = z.object({ signal: z.instanceof(AbortSignal) });

type Notify = (n: {
  method: 'notifications/progress';
  params: {
    progressToken: string | number;
    progress: number;
    total: number;
    message: string;
  };
}) => Promise<void>;

const ProgressExtra = z.object({
  _meta: z.object({ progressToken: z.union([z.string(), z.number()]) }),
  sendNotification: z.custom<Notify>((v) => typeof v === 'function'),
});

/** A signal that never aborts, for a call whose extra carries none. */
const NEVER = new AbortController().signal;

/** The per-call context: the call's abort signal, and progress that also reaches the MCP client when it asked. */
export function callContext(
  ctx: AssetToolContext,
  extra: unknown,
): { ctx: AssetToolContext; signal: AbortSignal } {
  const s = SignalExtra.safeParse(extra);
  const signal = s.success ? s.data.signal : NEVER;
  const p = ProgressExtra.safeParse(extra);
  if (!p.success) return { ctx, signal };
  const { _meta, sendNotification } = p.data;
  return {
    signal,
    ctx: {
      ...ctx,
      progress: (message, pct) => {
        ctx.progress(message, pct);
        void sendNotification({
          method: 'notifications/progress',
          params: {
            progressToken: _meta.progressToken,
            progress: pct ?? 0,
            total: 1,
            message,
          },
        }).catch((e: unknown) => {
          console.warn('asset tools: progress notification failed', e);
        });
      },
    },
  };
}

/** The refusal a paid or writing tool gives in plan mode, or undefined when it may run. */
export function planModeRefusal(
  ctx: AssetToolContext,
  notDone: string,
): CallToolResult | undefined {
  if (ctx.planMode?.() !== true) return undefined;
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: `${notDone}: the session is in plan mode, where nothing is spent or written. Put this asset step in your plan; it runs after the user approves the plan.`,
      },
    ],
  };
}

/** How a crash is reported: a paid tool must not be replaced by a hand-made asset; a free one just failed. */
type CrashCopy = 'paid' | 'convert';

async function run(
  name: string,
  fn: () => Promise<ToolOutcome>,
  copy: CrashCopy = 'paid',
): Promise<CallToolResult> {
  try {
    return toCallToolResult(await fn());
  } catch (e) {
    console.error(`asset tools: ${name} crashed`, e);
    const why = `${name} failed unexpectedly: ${e instanceof Error ? e.message : String(e)}.`;
    return toCallToolResult({
      ok: false,
      message:
        copy === 'convert'
          ? `Not converted: ${why} Tell the user.`
          : `Not generated: ${why} Tell the user; do not make the asset by hand instead.`,
    });
  }
}

/** quote_asset's result: the price, not a file, so it does not go through toCallToolResult's path/cost body. */
async function runQuote(
  fn: () => ReturnType<typeof quoteAsset>,
): Promise<CallToolResult> {
  try {
    const q = await fn();
    if (!q.ok) return toCallToolResult(q);
    if (!('quote' in q))
      return toCallToolResult({ ok: false, message: 'No quote.' });
    const body = { costUsd: q.quote.usd, exact: q.quote.exact };
    return { content: [{ type: 'text', text: JSON.stringify(body) }] };
  } catch (e) {
    console.error('asset tools: quote_asset crashed', e);
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: `Could not get a quote: ${e instanceof Error ? e.message : String(e)}.`,
        },
      ],
    };
  }
}

/** inspect_media's result: facts, not a written file, so no path/cost body. */
async function runInspect(
  fn: () => ReturnType<typeof inspectMedia>,
): Promise<CallToolResult> {
  try {
    const r = await fn();
    if (!r.ok)
      return { isError: true, content: [{ type: 'text', text: r.message }] };
    return { content: [{ type: 'text', text: JSON.stringify(r.info) }] };
  } catch (e) {
    console.error('asset tools: inspect_media crashed', e);
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: `Could not inspect the file: ${e instanceof Error ? e.message : String(e)}.`,
        },
      ],
    };
  }
}

/** blender_run's result: Blender's output, not a written file. */
async function runBlender(
  fn: () => ReturnType<typeof blenderRun>,
): Promise<CallToolResult> {
  try {
    const r = await fn();
    if (!r.ok)
      return { isError: true, content: [{ type: 'text', text: r.message }] };
    return {
      content: [
        {
          type: 'text',
          text: r.output === '' ? 'Blender finished with no output.' : r.output,
        },
      ],
    };
  } catch (e) {
    console.error('asset tools: blender_run crashed', e);
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: `Blender did not run: ${e instanceof Error ? e.message : String(e)}.`,
        },
      ],
    };
  }
}

const IMAGE_DESCRIPTION = [
  'Generate a picture (PNG or JPEG) with AI and save it in the project.',
  "It is paid from the user's ugly.bot account and bounded by this session's spending limit; the first call asks the user for a limit.",
  'references: up to 4 project images it should follow (a character, a style). transparent: true for a sprite or icon on a transparent background (saved as .png).',
  'The result says where it was saved (the name may differ: an existing file gets -2, a JPEG gets .jpg), what it cost, and whether that cost is an estimate.',
  'If it is refused or fails, tell the user. Never draw the asset by hand (SVG, canvas, CSS) in its place.',
].join(' ');

const EDIT_DESCRIPTION = [
  'Edit an existing project picture by instruction with AI (it is sent as a reference) and save the result in the project.',
  "It is paid from the user's ugly.bot account and bounded by this session's spending limit.",
  'Save to a new name to keep the original. The result says where it was saved, what it cost, and whether that cost is an estimate.',
  'If it is refused or fails, tell the user. Never edit the picture by hand in its place.',
].join(' ');

const SOUND_DESCRIPTION = [
  'Generate a short sound effect (mp3 or wav) with AI and save it in the project.',
  "It is paid from the user's ugly.bot account and bounded by this session's spending limit.",
  'The result says where it was saved (the extension follows the audio ugly.bot returns), what it cost, and whether that cost is an estimate.',
  'If it is refused or fails, tell the user. Never fake the sound by hand (oscillator code) in its place.',
].join(' ');

const MUSIC_DESCRIPTION = [
  'Generate a music track with AI and save it in the project.',
  "It is paid from the user's ugly.bot account and bounded by this session's spending limit.",
  'loop: true only asks for a loop in the prompt; the result says the loop is not native.',
  'If it is refused or fails, tell the user. Never fake the music by hand in its place.',
].join(' ');

const MODEL3D_DESCRIPTION = [
  'Generate a textured 3D model (.glb) with AI (Meshy) from a text prompt, or from a project picture (image), and save it in the project. Pass exactly one of prompt or image.',
  "It is paid from the user's ugly.bot account and bounded by this session's spending limit. It takes several minutes and reports progress.",
  "If the wait ends before the model is ready, the error names the ids to resume with (previewId and refineId for a prompt, taskId for an image): call again with the same prompt or image and those ids; a task is billed once. Use ids only from this tool's own result, never invent or reuse others.",
  'If it is refused or fails, tell the user. Never build the model by hand in its place.',
].join(' ');

const CONVERT_DESCRIPTION = [
  'Convert, resize, trim, compress or join media in the project with the bundled ffmpeg and ImageMagick, and save the result as a new file. Free, and needs no spending limit.',
  'op convert changes format by the output extension; resize takes width and/or height (pictures, video); trim takes start and/or end seconds (audio, video); compress takes quality 1-100; spritesheet joins frames (pictures) into one picture, columns wide.',
  'The result says where it was saved (an existing file is never replaced: the name gets -2).',
].join(' ');

const INSPECT_DESCRIPTION =
  'Read the size, duration, format and streams of a project picture, audio or video file, or the mesh, material, animation and node counts of a .glb model. Free, and needs no spending limit.';

const BLENDER_DESCRIPTION = [
  "Run a Python (bpy) script in the user's installed Blender, in background mode with factory settings, to build, fix or export a 3D model. The user is asked to approve each run, like a shell command.",
  'file: an optional project .blend (or other file Blender opens) to load first. The script runs in the project folder and may write files there (export a .glb, save a .blend); print what you want to see.',
  "The result is the end of Blender's output. If Blender is not installed the error says so: tell the user.",
].join(' ');

const QUOTE_DESCRIPTION =
  'Ask what a generated asset would cost, without generating it. Free, and needs no spending limit. exact false means an upper bound. Use it before proposing several paid assets.';

/** A registered tool, as tests see it (any argument shape). */
export interface AssetToolDefinition {
  name: string;
  handler: (args: never, extra: unknown) => Promise<CallToolResult>;
}

export function createAssetServer(ctx: AssetToolContext): {
  server: McpSdkServerConfigWithInstance;
  allowedTools: string[];
  /** Every registered tool's short name (blender_run included). */
  toolNames: string[];
  /** The tool definitions, for tests that call a handler directly. */
  tools: AssetToolDefinition[];
} {
  const imageArgs = z.object(ImageArgs);
  const editArgs = z.object(EditArgs);
  const soundArgs = z.object(SoundArgs);
  const musicArgs = z.object(MusicArgs);
  const model3dArgs = z.object(Model3dArgs);
  const quoteArgs = z.object(QuoteArgs);
  const convertArgs = z.object(ConvertArgs);
  const inspectArgs = z.object(InspectArgs);
  const blenderArgs = z.object(BlenderArgs);
  const allTools = [
    tool(
      'generate_image',
      IMAGE_DESCRIPTION,
      ImageArgs,
      async (args, extra) =>
        planModeRefusal(ctx, 'Not generated') ??
        run('generate_image', async () => {
          // Parsed again so the defaults hold whatever the SDK applied.
          const a = imageArgs.parse(args);
          const c = callContext(ctx, extra);
          return generateImage(c.ctx, a, c.signal);
        }),
    ),
    tool(
      'edit_image',
      EDIT_DESCRIPTION,
      EditArgs,
      async (args, extra) =>
        planModeRefusal(ctx, 'Not generated') ??
        run('edit_image', async () => {
          const a = editArgs.parse(args);
          const c = callContext(ctx, extra);
          return editImage(c.ctx, a, c.signal);
        }),
    ),
    tool(
      'generate_sound',
      SOUND_DESCRIPTION,
      SoundArgs,
      async (args, extra) =>
        planModeRefusal(ctx, 'Not generated') ??
        run('generate_sound', async () => {
          const a = soundArgs.parse(args);
          const c = callContext(ctx, extra);
          return generateSound(c.ctx, 'sound', a, c.signal);
        }),
    ),
    tool(
      'generate_music',
      MUSIC_DESCRIPTION,
      MusicArgs,
      async (args, extra) =>
        planModeRefusal(ctx, 'Not generated') ??
        run('generate_music', async () => {
          const a = musicArgs.parse(args);
          const c = callContext(ctx, extra);
          return generateSound(c.ctx, 'music', a, c.signal);
        }),
    ),
    tool(
      'generate_3d_model',
      MODEL3D_DESCRIPTION,
      Model3dArgs,
      async (args, extra) =>
        planModeRefusal(ctx, 'Not generated') ??
        run('generate_3d_model', async () => {
          const a = model3dArgs.parse(args);
          const c = callContext(ctx, extra);
          return generateModel3d(c.ctx, a, c.signal);
        }),
    ),
    tool(
      'convert_media',
      CONVERT_DESCRIPTION,
      ConvertArgs,
      async (args, extra) =>
        planModeRefusal(ctx, 'Not converted') ??
        run(
          'convert_media',
          async () => {
            const a = convertArgs.parse(args);
            const c = callContext(ctx, extra);
            return convertMedia(c.ctx, a, c.signal);
          },
          'convert',
        ),
    ),
    tool('inspect_media', INSPECT_DESCRIPTION, InspectArgs, (args, extra) =>
      runInspect(async () => {
        const a = inspectArgs.parse(args);
        const c = callContext(ctx, extra);
        return inspectMedia(c.ctx, a, c.signal);
      }),
    ),
    tool(
      'blender_run',
      BLENDER_DESCRIPTION,
      BlenderArgs,
      async (args, extra) =>
        planModeRefusal(ctx, 'Blender did not run') ??
        runBlender(async () => {
          const a = blenderArgs.parse(args);
          const c = callContext(ctx, extra);
          return blenderRun(c.ctx, a, c.signal);
        }),
    ),
    tool('quote_asset', QUOTE_DESCRIPTION, QuoteArgs, (args, extra) =>
      runQuote(async () => {
        const a = quoteArgs.parse(args);
        const c = callContext(ctx, extra);
        return quoteAsset(c.ctx, a, c.signal);
      }),
    ),
  ];
  // Hidden (not registered, not allowed, not listed) while ENABLE_3D_GENERATION is off.
  const tools = allTools.filter(
    (t) => ENABLE_3D_GENERATION || t.name !== 'generate_3d_model',
  );
  const server = createSdkMcpServer({
    name: ASSET_SERVER,
    version: '1.0.0',
    tools,
    timeout: ASSET_MCP_TIMEOUT_MS,
  });
  return {
    server,
    tools,
    toolNames: tools.map((t) => t.name),
    // The tools that need no prompt; the task passes them as allowedTools.
    allowedTools: tools
      .map((t) => t.name)
      .map(assetToolName)
      .filter(isAutoAllowedAssetTool),
  };
}
