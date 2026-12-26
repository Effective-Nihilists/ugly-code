import { PresentationContext, splitView } from './presentationContext';
import React from 'react';
import { Paperclip } from 'lucide-react';
import { FilePickerContent } from '../../studio/components/FilePicker';
import { Button, Modal } from 'ugly-app/client';
import { z } from 'zod';
import {
  ChatFile,
  attachmentName,
  CHUNK_BYTES,
  MAX_CHAT_BYTES,
  MAX_CHAT_FILES,
  FileAck,
  imageMime,
  nativeFiles,
  splitFiles,
} from '../../../shared/harness/chatFiles';
import { uploadChatFile } from '../index/indexClient';
import { pageRelay } from '../remote/remoteClient';
import { remoteFileSource } from '../remote/remoteSources';
import { localFileSource } from './sources';
import { useRouter } from '../../router';
import { MenuItem, openAnchoredMenu } from './AnchoredMenu';
import { themeVars, useHarnessMode, v } from './theme';

type Staged = ChatFile & {
  file?: File;
  progress?: number;
  failed?: string;
  abort?: AbortController;
};
const savedDraft = z.object({
  text: z.string(),
  files: z.array(ChatFile.extend({ failed: z.string().optional() })),
});
function readDraft(key: string) {
  try {
    return savedDraft.parse(JSON.parse(sessionStorage.getItem(key) ?? ''));
  } catch {
    return { text: '', files: [] };
  }
}
export function useChatDraft(
  session: string,
  computerId: string | undefined,
  onError: (e: string | null) => void,
) {
  const key = `chat-draft:${computerId ?? 'local'}:${session}`;
  const [draft] = React.useState(() => readDraft(key));
  const [text, setText] = React.useState(draft.text);
  const [files, setFiles] = React.useState<Staged[]>(draft.files);
  React.useEffect(() => {
    try {
      if (!files.length && !text) sessionStorage.removeItem(key);
      else
        sessionStorage.setItem(
          key,
          JSON.stringify({
            text,
            files: files.map(({ id, name, size, failed, progress }) => ({
              id,
              name,
              size,
              failed:
                failed ??
                (progress !== undefined
                  ? 'Upload interrupted. Reattach this file.'
                  : undefined),
            })),
          }),
        );
    } catch {
      /* A private window may disable storage. */
    }
  }, [files, key, text]);
  function upload(file: File, retryId?: string) {
    const name = attachmentName(file.name);
    const parsed = ChatFile.safeParse({
      id: crypto.randomUUID(),
      name,
      size: file.size,
    });
    if (!parsed.success) {
      onError(
        file.size > MAX_CHAT_BYTES
          ? 'Choose a file up to 64 MiB.'
          : file.size === 0
            ? 'Empty files cannot be attached.'
            : 'Choose a shorter filename.',
      );
      return;
    }
    const meta = parsed.data;
    const abort = new AbortController();
    const staged = { ...meta, file, progress: 0, abort };
    setFiles((cur) =>
      retryId
        ? cur.map((f) => (f.id === retryId ? staged : f))
        : [...cur, staged],
    );
    const update = (patch: Partial<Staged>) => {
      setFiles((cur) =>
        cur.map((f) => (f.id === meta.id ? { ...f, ...patch } : f)),
      );
    };
    async function transfer() {
      for (let offset = 0; offset < file.size; offset += CHUNK_BYTES) {
        const bytes = new Uint8Array(
          await file.slice(offset, offset + CHUNK_BYTES).arrayBuffer(),
        );
        abort.signal.throwIfAborted();
        const part = {
          ...meta,
          offset,
          data: btoa(String.fromCharCode(...bytes)),
        };
        const reply = computerId
          ? await pageRelay().call(
              computerId,
              'uploadChunk',
              { sessionId: session, payload: part },
              FileAck,
            )
          : await uploadChatFile(session, part);
        if (reply.offset !== offset + bytes.length)
          throw new Error('Incomplete upload.');
        update({
          progress:
            reply.offset === file.size
              ? undefined
              : Math.floor((reply.offset / file.size) * 100),
        });
      }
    }
    void transfer().catch((e: unknown) => {
      if (!abort.signal.aborted)
        update({
          failed: e instanceof Error ? e.message : 'Upload failed',
          progress: undefined,
        });
    });
  }
  const add = (incoming: FileList) => {
    onError(null);
    if (files.length + incoming.length > MAX_CHAT_FILES) {
      onError(`Attach up to ${MAX_CHAT_FILES} files.`);
      return;
    }
    for (const file of incoming) upload(file);
  };
  const attachDesktop = (path: string) => {
    if (!computerId) return;
    if (files.length >= MAX_CHAT_FILES) {
      onError('Too many attachments. Remove one first.');
      return;
    }
    onError(null);
    const id = crypto.randomUUID();
    setFiles((cur) => [
      ...cur,
      { id, name: path.split('/').pop() ?? path, size: 0, progress: 0 },
    ]);
    void pageRelay()
      .call(
        computerId,
        'attachDesktopFile',
        { sessionId: session, payload: { path }, timeoutMs: 30000 },
        ChatFile,
      )
      .then((file) => {
        setFiles((cur) => cur.map((f) => (f.id === id ? file : f)));
      })
      .catch(() => {
        setFiles((cur) => cur.filter((f) => f.id !== id));
        onError(
          'Could not attach this file. Choose a file up to 64 MiB inside the session folder or reference its path.',
        );
      });
  };
  const restore = (messages: string[]) => {
    const parts = messages.map((message) =>
      splitFiles(splitView(message).text),
    );
    setFiles((cur) => [...parts.flatMap((p) => p.files), ...cur]);
    setText((cur) =>
      [...parts.map((p) => p.text), cur].filter(Boolean).join('\n\n'),
    );
  };
  return {
    text,
    setText,
    files,
    setFiles,
    add,
    attachDesktop,
    restore,
    upload,
    blocked: files.some(
      (f) => f.failed !== undefined || f.progress !== undefined,
    ),
  };
}

function sizeLabel(size: number) {
  return size < 1024 * 1024
    ? `${Math.ceil(size / 1024)} KB`
    : `${(size / 1024 / 1024).toFixed(1)} MB`;
}
function Thumbnail({ file }: { file: File }) {
  const [url, setUrl] = React.useState('');
  React.useEffect(() => {
    const blob = URL.createObjectURL(file);
    setUrl(blob);
    return () => {
      URL.revokeObjectURL(blob);
    };
  }, [file]);
  return url ? (
    <img
      src={url}
      alt={file.name}
      width={36}
      height={36}
      style={{ borderRadius: 6, objectFit: 'cover' }}
    />
  ) : null;
}

export function StagedFiles({
  draft,
  claude,
}: {
  draft: ReturnType<typeof useChatDraft>;
  claude: boolean;
}) {
  if (!draft.files.length) return null;
  const native = nativeFiles(
    draft.files,
    claude ? ['image', 'document'] : ['image', 'audio'],
  );
  return (
    <div
      style={{ display: 'flex', gap: 6, overflowX: 'auto' }}
      aria-live="polite"
    >
      {draft.files.map((f, i) => (
        <div
          key={f.id}
          data-id="attachment-chip"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            paddingLeft: 8,
            borderRadius: 9,
            background: v('raised'),
            fontSize: 13,
            flexShrink: 0,
          }}
        >
          {f.file && imageMime(f.name) ? (
            <Thumbnail file={f.file} />
          ) : (
            <span aria-hidden="true">▤</span>
          )}
          <span style={{ maxWidth: 200, overflowWrap: 'anywhere' }}>
            {f.name}
            <br />
            <span
              style={{ color: f.failed ? v('del') : v('muted'), fontSize: 12 }}
            >
              {f.failed ??
                (f.progress !== undefined
                  ? `Uploading ${f.progress}%`
                  : sizeLabel(f.size) +
                    (native[i] ? '' : ' · Saved on computer'))}
            </span>
          </span>
          {f.failed && f.file && (
            <Button
              data-id="attachment-retry"
              aria-label={`Retry ${f.name}`}
              variant="ghost"
              onClick={() => {
                if (f.file) draft.upload(f.file, f.id);
              }}
            >
              Retry
            </Button>
          )}
          <Button
            data-id="attachment-remove"
            aria-label={`Remove ${f.name}`}
            variant="ghost"
            style={{ width: 40, height: 44, padding: 0 }}
            onClick={() => {
              f.abort?.abort();
              draft.setFiles((cur) => cur.filter((x) => x.id !== f.id));
            }}
          >
            ×
          </Button>
        </div>
      ))}
    </div>
  );
}

function UserText({ text }: { text: string }) {
  return (
    <>
      {text.split(/(https?:\/\/[^\s<>"'`]+)/gi).map((part, i) => {
        if (i % 2 === 0) return part;
        const href = part
          .replace(/[.,;:!?]+$/, '')
          .replace(/\)+$/, (tail) => (part.includes('(') ? tail : ''));
        return (
          <React.Fragment key={i}>
            <a
              data-id="user-link"
              href={href}
              target="_blank"
              rel="noreferrer noopener"
              style={{ color: v('accent') }}
            >
              {href}
            </a>
            {part.slice(href.length)}
          </React.Fragment>
        );
      })}
    </>
  );
}

export function UserMessage({ text }: { text: string }) {
  const host = React.useContext(PresentationContext);
  const part = splitView(text);
  const parsed = splitFiles(part.text);
  const view = part.view;
  const lines = view?.lines ?? view?.visible;
  if (!parsed.files.length && !view) return <UserText text={text} />;
  return (
    <>
      {view && (
        <Button
          variant="ghost"
          data-id="sent-view"
          disabled={!host}
          onClick={() => {
            host?.openFile(
              view.file,
              lines ? '#L' + lines.join('-L') : (view.fragment ?? ''),
            );
          }}
        >
          ↗ {view.file.split('/').pop()}
          {lines ? ' · ' + lines.join('–') : ''}
        </Button>
      )}
      {parsed.files.map((f, i) => (
        <span
          key={i}
          data-id="sent-file"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            margin: '2px 6px 4px 0',
            gap: 7,
            padding: '5px 9px',
            border: '1px solid ' + v('line'),
            borderRadius: 8,
            fontSize: 13,
            maxWidth: '100%',
            boxSizing: 'border-box',
          }}
        >
          ▤ {f.name} · {sizeLabel(f.size)}
        </span>
      ))}
      {parsed.text && (
        <>
          <br />
          <UserText text={parsed.text} />
        </>
      )}
    </>
  );
}

export function AttachButton({
  add,
  attachDesktop,
  reference,
  computerId,
  session,
  cwd,
}: {
  add: (files: FileList) => void;
  attachDesktop: (path: string) => void;
  reference: (path: string) => void;
  computerId?: string;
  session: string;
  cwd: string;
}) {
  const router = useRouter();
  const anchor = React.useRef<HTMLSpanElement>(null);
  const files = React.useRef<HTMLInputElement>(null);
  const photos = React.useRef<HTMLInputElement>(null);
  const pick = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files?.length) add(e.target.files);
    e.target.value = '';
  };
  const mode = useHarnessMode();
  const browse = (attach: boolean) => {
    const source = computerId
      ? remoteFileSource(pageRelay(), computerId, session)
      : localFileSource;
    const close = () => {
      popup.hide();
    };
    const popup = router.openPopup(
      <Modal
        data-id="reference-menu"
        title={attach ? 'Attach from computer' : 'Reference project file'}
        onClose={close}
        width={540}
      >
        <div
          style={
            {
              ...themeVars(mode),
              '--border': v('line'),
              '--accent': v('accent'),
              '--accent-dim': v('accentSoft'),
              '--text-primary': v('text'),
              '--text-secondary': v('text'),
              '--text-muted': v('muted'),
              '--bg-primary': v('surface'),
              '--bg-secondary': v('raised'),
              '--error': v('del'),
              'display': 'flex',
              'flexDirection': 'column',
              'maxHeight': '65dvh',
            } as React.CSSProperties
          }
        >
          <FilePickerContent
            mode="file"
            startPath={cwd}
            title="Session folder"
            readDirectory={async (dir) =>
              (await source.tree(dir, cwd)).map((e) => ({
                name: e.name,
                isDirectory: e.isDir,
                isFile: !e.isDir,
              }))
            }
            onResult={(path) => {
              close();
              if (path) {
                if (attach) attachDesktop(path);
                else reference(path);
              }
            }}
          />
        </div>
      </Modal>,
      { mode: 'transient' },
    );
  };
  const open = () => {
    openAnchoredMenu(
      router,
      anchor.current,
      (close) => (
        <>
          <MenuItem
            data-id="attach-files"
            label={computerId ? 'Files on this device' : 'Attach files'}
            onPress={() => {
              files.current?.click();
              close();
            }}
          />
          {(computerId !== undefined || navigator.maxTouchPoints > 0) && (
            <MenuItem
              data-id="attach-photo"
              label="Photos or camera"
              onPress={() => {
                photos.current?.click();
                close();
              }}
            />
          )}
          {computerId && (
            <MenuItem
              data-id="attach-desktop"
              label="Files on computer"
              hint="Session folder"
              onPress={() => {
                close();
                browse(true);
              }}
            />
          )}
          <MenuItem
            data-id="reference-file"
            label="Reference project file"
            onPress={() => {
              close();
              browse(false);
            }}
          />
        </>
      ),
      { 'data-id': 'attach-menu', 'align': 'start', 'width': 235 },
    );
  };
  return (
    <span ref={anchor} style={{ display: 'flex', flexShrink: 0 }}>
      <input
        hidden
        type="file"
        multiple
        ref={files}
        onChange={pick}
        data-id="attach-input"
        aria-label="Choose files"
      />
      <input
        hidden
        type="file"
        multiple
        accept="image/*"
        ref={photos}
        onChange={pick}
        data-id="attach-photo-input"
        aria-label="Choose photos"
      />
      <Button
        data-id="composer-attach"
        aria-label="Add attachment or reference"
        variant="ghost"
        onClick={open}
        style={{
          width: 44,
          height: 44,
          fontSize: 23,
          padding: 0,
          borderRadius: 22,
          border: '1px solid ' + v('line'),
        }}
      >
        <Paperclip size={20} strokeWidth={1.8} aria-hidden="true" />
      </Button>
    </span>
  );
}
