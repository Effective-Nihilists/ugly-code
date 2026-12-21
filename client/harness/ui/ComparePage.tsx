// The desktop's compare page ('compare/:a/:b', forks Task 5): the shared CompareView over
// this computer's own index task and proxies.
import React from 'react';
import { z } from 'zod';
import { harnessQuery } from '../../../shared/harness/harnessRoute';
import { useRouter } from '../../router';
import { CompareView, Notice, type CompareTarget } from './CompareView';
import { desktopForksApi } from './forksApi';
import { LocalFilesContext } from './localFiles';
import { SANS, themeVars, useHarnessMode, v } from './theme';

const IdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const ParamsSchema = z.object({
  a: IdSchema,
  b: IdSchema,
  acwd: z.string().min(1).optional(),
  bcwd: z.string().min(1).optional(),
});

export default function ComparePage(
  props: Record<string, unknown>,
): React.ReactElement {
  const mode = useHarnessMode();
  const router = useRouter();
  const parsed = ParamsSchema.safeParse(props);
  const open = (t: CompareTarget, replace: boolean): void => {
    const params = {
      sessionId: t.sessionId,
      cwd: t.cwd,
      ...(t.isNew ? { new: '1' } : {}),
      ...harnessQuery(t.harness),
    };
    if (replace) router.replace('s/:sessionId', params);
    else router.push('s/:sessionId', params);
  };
  return (
    <div
      data-id="compare-page"
      data-harness-root=""
      style={{
        ...themeVars(mode),
        height: '100%',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        background: v('bg'),
        color: v('text'),
        fontFamily: SANS,
        paddingTop: 'var(--safe-area-inset-top)',
        paddingLeft: 'var(--safe-area-inset-left)',
        paddingRight: 'var(--safe-area-inset-right)',
      }}
    >
      {parsed.success ? (
        <LocalFilesContext.Provider value>
          <CompareView
            api={desktopForksApi}
            a={parsed.data.a}
            b={parsed.data.b}
            {...(parsed.data.acwd !== undefined
              ? { acwd: parsed.data.acwd }
              : {})}
            {...(parsed.data.bcwd !== undefined
              ? { bcwd: parsed.data.bcwd }
              : {})}
            onOpen={open}
            onLeave={() => {
              router.push('', {});
            }}
          />
        </LocalFilesContext.Provider>
      ) : (
        <Notice
          id="compare-bad-params"
          text="This compare link is broken. Open Compare from the forks list."
        />
      )}
    </div>
  );
}
