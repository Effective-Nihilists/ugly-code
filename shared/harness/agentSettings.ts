import { z } from 'zod';

export const SettingsSection = z.enum(['mcp', 'skills', 'files']);
export type Section = z.infer<typeof SettingsSection>;
export const SettingsRows = z.array(
  z.object({
    name: z.string(),
    detail: z.string(),
    path: z.string().optional(),
    enabled: z.boolean().optional(),
  }),
);
export type SettingRow = z.infer<typeof SettingsRows>[number];
export const SettingsRequest = z.object({
  section: SettingsSection.exclude(['files']),
  change: z.object({ id: z.string().min(1), enabled: z.boolean() }).optional(),
});
export type SettingsRequest = z.infer<typeof SettingsRequest>;
