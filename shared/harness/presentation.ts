import { z } from 'zod';
import type { ChatItem } from './types';
import { isInside, resolveInCwd } from './paths';

export const fileServer = 'ugly_files';
const title = z.string().trim().min(1).max(160);
const line = z.number().int().min(1).max(10000000);
export const LocationSchema = z.object({
  file: z.string().min(1).max(4096).describe('Workspace-relative path.'),
  type: z.enum(['source', 'html', 'image', 'markdown']).optional(),
  startLine: line.optional(),
  endLine: line.optional(),
  fragment: z.string().max(512).optional(),
});
export const ShowSchema = LocationSchema.extend({ title: title.optional() });
export const ExplainSchema = z.object({
  title,
  steps: z
    .array(
      z.object({
        title,
        explanation: z
          .string()
          .trim()
          .min(1)
          .max(4000)
          .describe('Short Markdown explanation shown over the file.'),
        locations: z.array(LocationSchema).min(1).max(6),
      }),
    )
    .min(1)
    .max(24),
});
export const showHelp =
  'Show a local file to the user in chat. Use file_show for a single reference. Source lines are one-based and inclusive. Use type html for interactive demos and image for artwork. No file edits.';
export const explainHelp =
  'When asked to walk through code or a feature, call file_explain once with the full ordered list. Each step has a concise explanation and one or more source, html, markdown or image locations. The reader controls Previous and Next. No need to repeat the list in chat.';
export type Location = z.infer<typeof LocationSchema>;
export interface Presentation {
  title: string;
  steps: { title: string; explanation: string; locations: Location[] }[];
  tour: boolean;
}
export function safeLocation(loc: Location, cwd: string) {
  const file = loc.file;
  return (
    !!cwd &&
    !Array.from(file).some((c) => c.charCodeAt(0) < 32) &&
    !file.split(/[\\/]/).includes('..') &&
    (!/^[a-z][\w+.-]*:/i.test(file) || /^[a-z]:[\\/]/i.test(file)) &&
    !file.includes('://') &&
    isInside(resolveInCwd(file, cwd), cwd) &&
    (loc.endLine === undefined ||
      (loc.startLine !== undefined && loc.endLine >= loc.startLine))
  );
}
export function parsePresentation(
  name: string,
  input: unknown,
): Presentation | null {
  if (name === 'mcp__ugly_files__file_explain') {
    const p = ExplainSchema.safeParse(input);
    if (p.success) return { ...p.data, tour: true };
  }
  if (name === 'mcp__ugly_files__file_show') {
    const p = ShowSchema.safeParse(input);
    if (p.success) {
      const { title: label, ...loc } = p.data;
      const name = label ?? loc.file.split('/').pop() ?? loc.file;
      return {
        title: name,
        tour: false,
        steps: [{ title: name, explanation: '', locations: [loc] }],
      };
    }
  }
  return null;
}
export function presentationOf(item: ChatItem) {
  if (item.kind !== 'tool' || item.status !== 'done' || item.stopped)
    return null;
  return parsePresentation(item.name, item.input);
}
