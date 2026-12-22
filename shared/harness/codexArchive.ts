import { z } from 'zod';

export const ArchiveRequest = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('list'), cursor: z.string().optional() }),
  z.object({ kind: z.enum(['archive', 'restore']), id: z.uuid() }),
]);
export type ArchiveRequest = z.infer<typeof ArchiveRequest>;
export const ArchivePage = z.object({
  rows: z.array(z.object({ id: z.uuid(), title: z.string(), cwd: z.string() })),
  nextCursor: z.string().nullable(),
});
export type ArchivePage = z.infer<typeof ArchivePage>;
