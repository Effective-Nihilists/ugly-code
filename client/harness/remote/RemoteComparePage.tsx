// Compare two sessions of a fork family on one of the user's computers, from the phone
// (':computerId/compare/:a/:b'): the shared CompareView over the relay. Changed files open
// in the phone's file view (ruling 16).
import React from 'react';
import { z } from 'zod';
import {
  ComputerIdSchema,
  SessionIdSchema,
} from '../../../shared/harness/remote';
import { useRouter } from '../../router';
import { CompareView, Notice, type CompareTarget } from '../ui/CompareView';
import { phoneAiApi } from './phoneAiApi';
import { PhoneFileView } from './PhoneFileView';
import { phoneForksApi } from './phoneForksApi';
import { PhoneShell } from './phoneUi';
import { pageRelay } from './remoteClient';

const ParamsSchema = z.object({
  computerId: ComputerIdSchema,
  a: SessionIdSchema,
  b: SessionIdSchema,
});

function PhoneCompare({
  computerId,
  a,
  b,
}: z.infer<typeof ParamsSchema>): React.ReactElement {
  const router = useRouter();
  const api = React.useMemo(
    () => phoneForksApi(pageRelay(), computerId),
    [computerId],
  );
  const [file, setFile] = React.useState<{
    sessionId: string;
    cwd: string;
    path: string;
  } | null>(null);
  const fileSession = file?.sessionId;
  const files = React.useMemo(
    () =>
      fileSession !== undefined
        ? phoneAiApi(pageRelay(), computerId, fileSession)
        : null,
    [computerId, fileSession],
  );
  const open = (t: CompareTarget, replace: boolean): void => {
    const params = { computerId, sessionId: t.sessionId };
    if (replace) router.replace(':computerId/:sessionId', params);
    else router.push(':computerId/:sessionId', params);
  };
  return (
    <>
      <CompareView
        api={api}
        a={a}
        b={b}
        onOpen={open}
        onLeave={() => {
          router.push('remote', {});
        }}
        onOpenFile={(side, path) => {
          setFile({ sessionId: side.sessionId, cwd: side.cwd, path });
        }}
      />
      {file !== null && files !== null && (
        <PhoneFileView
          api={files}
          path={file.path}
          cwd={file.cwd}
          scan={null}
          onClose={() => {
            setFile(null);
          }}
          onChanged={() => undefined}
        />
      )}
    </>
  );
}

export default function RemoteComparePage(
  props: Record<string, unknown>,
): React.ReactElement {
  const parsed = ParamsSchema.safeParse(props);
  return (
    <PhoneShell id="remote-compare" inset>
      {parsed.success ? (
        <PhoneCompare
          key={`${parsed.data.computerId}/${parsed.data.a}/${parsed.data.b}`}
          {...parsed.data}
        />
      ) : (
        <Notice
          id="compare-bad-params"
          text="This compare link is broken. Open Compare from the forks list."
        />
      )}
    </PhoneShell>
  );
}
