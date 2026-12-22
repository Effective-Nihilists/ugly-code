import React from 'react';
import { History } from 'lucide-react';
import { Button, Input, Modal, Pressable } from 'ugly-app/client';
import { splitFiles } from '../../../shared/harness/chatFiles';
import type { ChatItem } from '../../../shared/harness/types';
import { useRouter } from '../../router';
import { themeVars, useHarnessMode, v } from './theme';

interface Props {
  items: ChatItem[];
  select: (message: string) => void;
}

export function SentMessages({ items, select }: Props) {
  const router = useRouter();
  return (
    <Button
      data-id="sent-history"
      aria-label="Sent messages"
      variant="ghost"
      style={{ padding: 6, flexShrink: 0, color: v('muted') }}
      onClick={() => {
        const popup = router.openPopup(
          <HistoryPicker
            items={items}
            close={() => {
              popup.hide();
            }}
            select={(message) => {
              popup.hide();
              select(message);
            }}
          />,
          { mode: 'transient' },
        );
      }}
    >
      <History size={17} />
    </Button>
  );
}

/** Newest first. A clipped message cannot be safely resent. */
export function sentMessages(items: ChatItem[]) {
  return items
    .flatMap((item) => (item.kind === 'user' && !item.clipped ? [item] : []))
    .reverse();
}

function HistoryPicker({
  items,
  select,
  close,
}: Props & { close: () => void }) {
  const [query, set] = React.useState('');
  const mode = useHarnessMode();
  const messages = React.useMemo(
    () =>
      sentMessages(items).map((item) => {
        const { text, files } = splitFiles(item.text);
        return {
          id: item.id,
          raw: item.text,
          label: [text, ...files.map((f) => f.name)].filter(Boolean).join('\n'),
        };
      }),
    [items],
  );
  const shown = messages.filter((m) =>
    m.label.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <Modal
      title="Sent messages"
      width={560}
      data-id="sent-picker"
      onClose={close}
    >
      <div
        style={{
          ...themeVars(mode),
          display: 'grid',
          gap: 10,
          color: v('text'),
        }}
      >
        <Input
          data-id="sent-search"
          aria-label="Search sent messages"
          placeholder="Search this session"
          value={query}
          onChange={set}
        />
        <span style={{ fontSize: 13, color: v('muted') }}>
          Choose a message to add it to your draft.
        </span>
        <div style={{ maxHeight: '48vh', overflowY: 'auto' }}>
          {shown.length === 0
            ? 'No sent messages found.'
            : shown.map((m) => (
                <Pressable
                  key={m.id}
                  data-id={'sent-message-' + m.id}
                  onPress={() => {
                    select(m.raw);
                  }}
                  style={{
                    display: 'block',
                    width: '100%',
                    textAlign: 'left',
                    fontSize: 14,
                    padding: '12px 4px',
                    whiteSpace: 'pre-wrap',
                    overflowWrap: 'anywhere',
                    borderTop: '1px solid ' + v('line'),
                  }}
                >
                  {m.label}
                </Pressable>
              ))}
        </div>
      </div>
    </Modal>
  );
}
