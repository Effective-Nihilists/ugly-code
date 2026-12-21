import { z } from 'zod';

export const CodexPermissionSchema = z.enum([
  'configured',
  'readOnly',
  'workspaceWrite',
  'full',
]);
export type CodexPermission = z.infer<typeof CodexPermissionSchema>;

export function codexOverride(mode: Exclude<CodexPermission, 'configured'>) {
  if (mode === 'full')
    return {
      approvalPolicy: 'never',
      sandboxPolicy: { type: 'dangerFullAccess' },
    };
  return {
    approvalPolicy: 'on-request',
    sandboxPolicy:
      mode === 'readOnly'
        ? { type: mode, networkAccess: false }
        : {
            type: mode,
            writableRoots: [],
            networkAccess: false,
            excludeTmpdirEnvVar: true,
            excludeSlashTmp: true,
          },
  };
}
