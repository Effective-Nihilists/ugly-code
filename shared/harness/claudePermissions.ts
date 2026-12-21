import { z } from 'zod';

export const ClaudePermissionSchema = z.enum([
  'default',
  'acceptEdits',
  'plan',
  'auto',
  'dontAsk',
  'bypassPermissions',
]);
export type ClaudePermission = z.infer<typeof ClaudePermissionSchema>;
