// A session's model, reasoning effort and ultracode: what the user picked for it,
// how that becomes query options at start and flag settings mid-session, and
// which pick a session without its own uses (the last one picked anywhere, else
// Claude Code's own defaults).
import { z } from 'zod';

export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export const EffortLevelSchema = z.enum(EFFORT_LEVELS);
export type EffortLevel = z.infer<typeof EffortLevelSchema>;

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

/** Query options that start (or resume) a session with this pick. */
export function startOptions(c: SessionChoice): {
  model?: string;
  effort?: EffortLevel;
  settings?: { ultracode: true };
} {
  return {
    ...(c.model !== undefined ? { model: c.model } : {}),
    ...(c.effort !== undefined ? { effort: c.effort } : {}),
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
  effortLevel: EffortLevel | null;
  ultracode: boolean;
} {
  return {
    effortLevel: next.effort ?? null,
    ultracode: next.ultracode === true,
  };
}

/** Short words for the composer chip after the model: "high", "Ultracode". */
export function choiceSuffix(c: SessionChoice | undefined): string[] {
  if (!c) return [];
  return [
    ...(c.effort !== undefined ? [c.effort] : []),
    ...(c.ultracode === true ? ['Ultracode'] : []),
  ];
}
