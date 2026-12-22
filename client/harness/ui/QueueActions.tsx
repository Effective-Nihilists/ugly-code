import { fileMessage, splitFiles } from '../../../shared/harness/chatFiles';
import { UserMessage } from './ChatFiles';
import React from 'react';
import { Button, Input, Modal } from 'ugly-app/client';
import type { QueueEdit } from '../../../shared/harness/queueEdit';
import { useRouter } from '../../router';

interface Options {
  index: number;
  expected: string[];
  edit: (request: QueueEdit) => Promise<void>;
}
export function QueueActions(props: Options) {
  const router = useRouter();
  return (
    <Button
      variant="ghost"
      aria-label="Edit queued message"
      data-id={`edit-queue-${props.index}`}
      onClick={() => {
        const pop = router.openPopup(
          <Edit
            {...props}
            close={() => {
              pop.hide();
            }}
          />,
          { mode: 'transient' },
        );
      }}
    >
      Edit
    </Button>
  );
}
function Edit({
  index,
  expected,
  edit,
  close,
}: Options & { close: () => void }) {
  const parsed = splitFiles(expected[index] ?? '');
  const [text, update] = React.useState(parsed.text);
  const attachments = parsed.files
    .map((file) => fileMessage('', file.session, [file]))
    .join('\n');
  const next = [text.trim(), attachments].filter(Boolean).join('\n');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const apply = (change: QueueEdit['change']) => {
    setBusy(true);
    edit({ index, expected, change })
      .then(close)
      .catch((e: unknown) => {
        setBusy(false);
        setError(e instanceof Error ? e.message : 'Could not edit the queue.');
      });
  };
  return (
    <Modal
      data-id="edit-queued"
      title="Queued message"
      onClose={close}
      width={430}
    >
      {attachments && <UserMessage text={attachments} />}
      <Input
        data-id="queue-text"
        aria-label="Queued message"
        value={text}
        onChange={update}
      />
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
        <Button
          data-id="queue-up"
          variant="ghost"
          disabled={busy || !index || text !== parsed.text}
          onClick={() => {
            apply({ move: 'up' });
          }}
        >
          Move up
        </Button>
        <Button
          data-id="queue-down"
          variant="ghost"
          disabled={
            busy || index === expected.length - 1 || text !== parsed.text
          }
          onClick={() => {
            apply({ move: 'down' });
          }}
        >
          Move down
        </Button>
        <Button
          data-id="queue-remove"
          variant="error"
          disabled={busy}
          onClick={() => {
            apply({ remove: true });
          }}
        >
          Remove
        </Button>
        <Button
          data-id="queue-save"
          disabled={
            busy || !next || Boolean(attachments && text.trim().startsWith('/'))
          }
          onClick={() => {
            apply({ text: next });
          }}
        >
          Save
        </Button>
      </div>
      {error && <div role="alert">{error}</div>}
    </Modal>
  );
}
