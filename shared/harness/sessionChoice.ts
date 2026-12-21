// A session's model, reasoning effort and ultracode: what the user picked for it,
// how that becomes query options at start and flag settings mid-session, and
// which pick a session without its own uses (the last one picked anywhere, else
// Claude Code's own defaults).
import { z } from 'zod';
import type { HarnessKind } from './types';

/** Every harness's reasoning efforts, low to high (Codex adds none and minimal). */
export const EFFORT_LEVELS = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const;
/** The efforts Claude Code can run; its picker never offers the others. */
export const CLAUDE_EFFORT_LEVELS = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const satisfies readonly (typeof EFFORT_LEVELS)[number][];
export const EffortLevelSchema = z.enum(EFFORT_LEVELS);
export type EffortLevel = z.infer<typeof EffortLevelSchema>;
export type ClaudeEffortLevel = (typeof CLAUDE_EFFORT_LEVELS)[number];

/** An effort Claude Code can run, else undefined (its model's default). */
export function claudeEffort(
  e: EffortLevel | undefined,
): ClaudeEffortLevel | undefined {
  return CLAUDE_EFFORT_LEVELS.find((l) => l === e);
}

/** Unset fields mean Claude Code's default (model, the model's default effort, ultracode off). */
export const SessionChoiceSchema = z.object({
  model: z.string().min(1).max(100).optional(),
  effort: EffortLevelSchema.optional(),
  ultracode: z.boolean().optional(),
});
export type SessionChoice = z.infer<typeof SessionChoiceSchema>;

/** One row of the picker, from the CLI's supportedModels(). */
export const ModelOptionSchema = z.object({
  value: z.string(),
  displayName: z.string(),
  description: z.string().optional(),
  resolvedModel: z.string().optional(),
  effortLevels: z.array(EffortLevelSchema),
});
export type ModelOption = z.infer<typeof ModelOptionSchema>;

/** What a pick turned into: ultracode the session refused comes back off, with why. */
export const ChoiceResultSchema = z.object({
  choice: SessionChoiceSchema,
  refused: z.string().optional(),
});
export type ChoiceResult = z.infer<typeof ChoiceResultSchema>;

/** The session's own pick, else the last pick anywhere, else nothing (Claude Code's defaults). */
export function resolveChoice(
  session: SessionChoice | null,
  last: SessionChoice | null,
): SessionChoice {
  return session ?? last ?? {};
}

/** Drop what the model cannot do: an effort it does not offer. */
export function fitChoice(
  c: SessionChoice,
  option: ModelOption | undefined,
): SessionChoice {
  if (c.effort === undefined || option === undefined) return c;
  if (option.effortLevels.includes(c.effort)) return c;
  const { effort: _drop, ...rest } = c;
  return rest;
}

/** Claude Code query options that start (or resume) a session with this pick. */
export function startOptions(c: SessionChoice): {
  model?: string;
  effort?: ClaudeEffortLevel;
  settings?: { ultracode: true };
} {
  const effort = claudeEffort(c.effort);
  return {
    ...(c.model !== undefined ? { model: c.model } : {}),
    ...(effort !== undefined ? { effort } : {}),
    // Session-scoped and never written to settings files; only the flag layer carries it.
    ...(c.ultracode === true ? { settings: { ultracode: true as const } } : {}),
  };
}

/**
 * Flag settings that move a live session to `next`'s effort and ultracode. Both
 * keys always go together: a level change without the ultracode key turns
 * ultracode off. null effort is the model's default.
 */
export function flagSettings(next: SessionChoice): {
  effortLevel: ClaudeEffortLevel | null;
  ultracode: boolean;
} {
  return {
    effortLevel: claudeEffort(next.effort) ?? null,
    ultracode: next.ultracode === true,
  };
}

/** Short words for the composer chip after the model: "high", "Ultracode". */
export function choiceSuffix(
  c: SessionChoice | undefined,
  harness: HarnessKind = 'claude',
): string[] {
  if (!c) return [];
  return [
    ...(c.effort !== undefined ? [c.effort] : []),
    // Ultracode is Claude-only (spec ruling 6); a stray flag never shows on Codex.
    ...(c.ultracode === true && harness === 'claude' ? ['Ultracode'] : []),
  ];
}

/** "claude-opus-5-5" -> "Opus 5.5"; other names as they are. */
export function modelName(model: string): string {
  const m = /^claude-([a-z]+)-(\d+)-(\d+)(?:$|[^\d])/.exec(model);
  if (!m) return model;
  return `${m[1].charAt(0).toUpperCase()}${m[1].slice(1)} ${m[2]}.${m[3]}`;
}

/**
 * Why the session does not run the picked model, in plain words; null when it
 * does (or nothing is picked, or the CLI has not said what it runs yet).
 * `reported` is the model the CLI itself reports (its init message or a
 * successful setModel), the truth the chip shows; `options` its supportedModels.
 */
export function modelPendingNote(
  c: SessionChoice,
  reported: string,
  cliVersion: string | undefined,
  options: readonly ModelOption[],
): string | null {
  const want = c.model;
  // No model list (it failed to load): nothing to say for sure.
  if (want === undefined || reported === '' || options.length === 0)
    return null;
  const option = options.find(
    (o) => o.value === want || o.resolvedModel === want,
  );
  // The id itself, a dated id ("-20251001") or a variant ("[1m]").
  const runs = (id: string): boolean =>
    reported === id ||
    reported.startsWith(`${id}[`) ||
    new RegExp(
      `^${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-\\d{8}(?:\\[|$)`,
    ).test(reported);
  if (runs(want)) return null;
  if (option !== undefined) {
    // An alias whose id the CLI did not say: it may well be the running one.
    if (option.resolvedModel === undefined && !want.startsWith('claude-'))
      return null;
    if (option.resolvedModel !== undefined && runs(option.resolvedModel))
      return null;
  }
  if (option === undefined)
    return `This session runs Claude Code${cliVersion !== undefined ? ` ${cliVersion}` : ''}, which doesn't have ${modelName(want)}. Restart the session to use it.`;
  return `This session still runs ${reported}, not ${option.displayName}. Restart the session to use it.`;
}

/**
 * The picker row to mark: the pick's row (unset: Claude Code's default), but
 * while the pick is not applied, the row of the model the CLI actually runs, so
 * the picker and the composer chip tell the same truth.
 */
export function pickerModel(
  c: SessionChoice,
  reported: string,
  pending: boolean,
  options: readonly ModelOption[],
): string {
  const rowFor = (id: string): string =>
    options.find(
      (o) =>
        o.value === id ||
        (o.resolvedModel !== undefined &&
          (id === o.resolvedModel || id.startsWith(`${o.resolvedModel}[`))),
    )?.value ?? id;
  if (pending && reported !== '') return rowFor(reported);
  if (c.model === undefined) return 'default';
  return rowFor(c.model);
}
