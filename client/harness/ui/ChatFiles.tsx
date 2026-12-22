import React from 'react';
import { Button } from 'ugly-app/client';
import { z } from 'zod';
import {
  ChatFile,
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
import { localFileSource, type FileSource } from './sources';
import type { TreeEntry } from '../native/listTree';
import { useRouter } from '../../router';
import { MenuItem, openAnchoredMenu } from './AnchoredMenu';
import { v } from './theme';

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
    const name = file.name
      .normalize()
      .replace(/[^\p{L}\p{N}_. -]/gu, '_')
      .replace(/^[. ]+/, '_');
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
  const restore = (messages: string[]) => {
    const parts = messages.map(splitFiles);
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
  const parsed = splitFiles(text);
  if (!parsed.files.length) return <UserText text={text} />;
  return (
    <>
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

function ProjectFiles({
  source,
  root,
  select,
}: {
  source: FileSource;
  root: string;
  select: (path: string) => void;
}) {
  const [dirs, setDirs] = React.useState([root]);
  const dir = dirs[dirs.length - 1];
  const [entries, setEntries] = React.useState<TreeEntry[]>();
  const [error, setError] = React.useState(false);
  React.useEffect(() => {
    let live = true;
    setEntries(undefined);
    setError(false);
    source
      .tree(dir, root)
      .then((rows) => {
        if (live) setEntries(rows);
      })
      .catch(() => {
        if (live) setError(true);
      });
    return () => {
      live = false;
    };
  }, [dir, source, root]);
  return (
    <div
      style={{
        maxHeight: 'min(260px, 38vh)',
        overflowY: 'auto',
        overflowWrap: 'anywhere',
      }}
    >
      {dirs.length > 1 && (
        <MenuItem
          label="↑ Parent folder"
          data-id="attach-parent"
          onPress={() => {
            setDirs(dirs.slice(0, -1));
          }}
        />
      )}
      {error
        ? 'Folder unavailable'
        : !entries
          ? 'Loading…'
          : !entries.length
            ? 'Empty folder'
            : entries.map((e) => (
                <MenuItem
                  key={e.path}
                  data-id="attach-reference"
                  label={e.name + (e.isDir ? '/' : '')}
                  onPress={() => {
                    if (e.isDir) setDirs([...dirs, e.path]);
                    else select(e.path);
                  }}
                />
              ))}
    </div>
  );
}

export function AttachButton({
  add,
  reference,
  computerId,
  session,
  cwd,
}: {
  add: (files: FileList) => void;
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
  const open = () => {
    openAnchoredMenu(
      router,
      anchor.current,
      (close) => (
        <>
          <MenuItem
            data-id="attach-files"
            label="Attach files"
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
          <MenuItem
            data-id="reference-file"
            label="Reference project file"
            onPress={() => {
              close();
              const source = computerId
                ? remoteFileSource(pageRelay(), computerId, session)
                : localFileSource;
              openAnchoredMenu(
                router,
                anchor.current,
                (hide) => (
                  <ProjectFiles
                    root={cwd}
                    source={source}
                    select={(path) => {
                      reference(path);
                      hide();
                    }}
                  />
                ),
                { 'data-id': 'reference-menu', 'align': 'start' },
              );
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
        +
      </Button>
    </span>
  );
}
