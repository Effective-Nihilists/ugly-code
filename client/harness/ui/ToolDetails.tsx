import React from 'react';
import { Button } from 'ugly-app/client';
import { native } from 'ugly-app/native';
import {
  type OutputBlock,
  OutputChunk,
  cleanInput,
  destinations,
  scrub,
} from '../../../shared/harness/richOutput';
import type { ProxySnapshot } from '../../../shared/harness/types';
import { findLiveCodexTask, proxyTaskId } from '../proxy/proxyClient';
import { pageRelay } from '../remote/remoteClient';
import { FileLink } from './FileLink';
import { ImageHost } from './GeneratedImage';
import { FullMessage } from './fullMessage';
import { MONO, v } from './theme';
import type { ToolItem } from './toolText';

export const OutputHost = React.createContext<Pick<
  ProxySnapshot,
  'sessionId' | 'harness'
> | null>(null);

async function load(
  ref: string,
  host: React.ContextType<typeof OutputHost>,
  phone: React.ContextType<typeof ImageHost>,
  signal: AbortSignal,
) {
  let task =
    host?.harness === 'codex' && !phone
      ? await findLiveCodexTask(host.sessionId)
      : host
        ? proxyTaskId(host.harness, host.sessionId)
        : null;
  let offset = 0,
    bytes: Uint8Array<ArrayBuffer> | undefined;
  do {
    signal.throwIfAborted();
    const payload = { ref, offset };
    const reply = phone
      ? await pageRelay().call(
          phone.computerId,
          'outputChunk',
          { sessionId: phone.sessionId, payload },
          OutputChunk,
        )
      : OutputChunk.parse(
          await native.task
            .call(task ?? 'harness-index', 'outputChunk', payload)
            .catch(() => {
              task = 'harness-index';
              return native.task.call(task, 'outputChunk', payload);
            }),
        );
    bytes ??= new Uint8Array(reply.size);
    const part = Uint8Array.from(atob(reply.data), (c) => c.charCodeAt(0));
    if (!part.length || bytes.length !== reply.size)
      throw new Error('Output changed');
    bytes.set(part, offset);
    offset += part.length;
  } while (offset < bytes.length);
  return bytes;
}

function Block({ block: b, cwd }: { block: OutputBlock; cwd: string }) {
  const remote = React.useContext(ImageHost);
  const computerId = remote?.computerId,
    sessionId = remote?.sessionId;
  const phone = React.useMemo(
    () => (computerId && sessionId ? { computerId, sessionId } : null),
    [computerId, sessionId],
  );
  const host = React.useContext(OutputHost);
  const [attempt, retry] = React.useState(0);
  const [value, setValue] = React.useState('');
  const [error, fail] = React.useState(false);
  const prose =
    b.kind === 'text' ||
    b.kind === 'json' ||
    (b.kind === 'resource' && b.mime === undefined);
  const { ref, mime } = b;
  React.useEffect(() => {
    if (!attempt || !ref) return;
    const controller = new AbortController();
    let url = '';
    fail(false);
    void load(ref, host, phone, controller.signal)
      .then((bytes) => {
        if (controller.signal.aborted) return;
        if (prose) setValue(new TextDecoder().decode(bytes));
        else {
          url = URL.createObjectURL(
            new Blob([bytes], {
              type:
                b.kind === 'resource'
                  ? 'application/octet-stream'
                  : (mime ?? 'application/octet-stream'),
            }),
          );
          setValue(url);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) fail(true);
      });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [attempt, ref, mime, prose, host, phone, b.kind]);
  const href = b.href;
  const filename = b.text.includes('/')
    ? 'output.' + (mime?.split('/').pop() ?? 'bin')
    : b.text;
  return (
    <div
      data-id="output-block"
      style={{ margin: '6px 0', overflowWrap: 'anywhere' }}
    >
      {prose && value ? value : b.text}
      {href &&
        (/^https?:\/\//i.test(href) && !href.includes('[redacted]') ? (
          <div>
            <a
              data-id="tool-resource"
              href={href}
              target="_blank"
              rel="noopener noreferrer"
            >
              {href}
            </a>
          </div>
        ) : href.startsWith('file:///') ? (
          <FileLink path={href.slice(7)} cwd={cwd} />
        ) : (
          <div>{href}</div>
        ))}
      {ref && !value && (
        <Button
          data-id="load-tool-output"
          variant="ghost"
          disabled={attempt > 0 && !error}
          onClick={() => {
            retry((n) => n + 1);
          }}
        >
          {error
            ? 'Unavailable · Retry'
            : attempt
              ? 'Loading…'
              : prose
                ? 'Show full output'
                : b.kind === 'image'
                  ? 'View image'
                  : b.kind === 'audio'
                    ? 'Load audio'
                    : 'Load file'}
        </Button>
      )}
      {!prose && value && (
        <div>
          {b.kind === 'image' && (
            <img
              src={value}
              alt={b.text}
              style={{ maxHeight: '52vh', maxWidth: '100%' }}
              onError={() => {
                fail(true);
              }}
            />
          )}
          {b.kind === 'audio' && (
            <audio
              controls
              src={value}
              aria-label={b.text}
              style={{ maxWidth: '100%' }}
              onError={() => {
                fail(true);
              }}
            />
          )}
          {error && 'Preview unavailable. '}
          <a data-id="tool-download" href={value} download={filename}>
            Download {filename}
          </a>
        </div>
      )}
    </div>
  );
}

export function RichOutput({
  blocks,
  cwd,
}: {
  blocks: OutputBlock[];
  cwd: string;
}) {
  return (
    <>
      {blocks.map((b, i) => (
        <Block key={b.ref ?? i} block={b} cwd={cwd} />
      ))}
    </>
  );
}

export function ToolDetails({ item, cwd }: { item: ToolItem; cwd: string }) {
  const input = cleanInput(item.input);
  const paths = new Set(item.paths);
  if (typeof input.file_path === 'string') paths.add(input.file_path);
  return (
    <div
      data-id={`tool-${item.id}-full`}
      style={{
        padding: '4px 12px',
        borderLeft: '2px solid ' + v('line'),
        fontFamily: MONO,
        fontSize: 12,
        lineHeight: 1.55,
        whiteSpace: 'pre-wrap',
        overflowWrap: 'anywhere',
        color: v('text'),
      }}
    >
      <b>Input</b>
      <div>
        {Object.keys(input).length === 1 && typeof input.command === 'string'
          ? input.command
          : JSON.stringify(input, null, 2)}
      </div>
      <b>{item.status === 'error' ? 'Error' : 'Output'}</b>
      <div>
        {item.blocks?.length ? (
          <RichOutput blocks={item.blocks} cwd={cwd} />
        ) : (
          scrub(item.resultText ?? '') ||
          (item.status === 'running' ? 'Running…' : 'No output returned')
        )}
      </div>
      {paths.size > 0 && (
        <>
          <b>Files</b>
          {[...paths].map((path) => (
            <div key={path}>
              <FileLink path={path} cwd={cwd} />
            </div>
          ))}
        </>
      )}
      <ToolLinks item={item} />
      <FullMessage item={item} />
    </div>
  );
}

function ToolLinks({ item }: { item: ToolItem }) {
  const urls = new Set([
    ...(item.links ?? destinations(scrub(item.resultText ?? ''))),
    ...destinations(JSON.stringify(cleanInput(item.input))),
  ]);
  return (
    <>
      {[...urls]
        .filter(
          (href) => /^https?:\/\//i.test(href) && !href.includes('[redacted]'),
        )
        .map((href) => (
          <div key={href}>
            <a
              data-id="tool-link"
              href={href}
              target="_blank"
              rel="noopener noreferrer"
            >
              {href}
            </a>
          </div>
        ))}
    </>
  );
}

export function ToolSummaryExtras({ tools }: { tools: ToolItem[] }) {
  let media = 0;
  for (const t of tools) {
    media += t.blocks?.filter((b) => b.mime).length ?? 0;
  }
  return (
    <div style={{ fontSize: 12, overflowWrap: 'anywhere', color: v('muted') }}>
      {media > 0 && (
        <span>
          {media} media {media === 1 ? 'file' : 'files'}
        </span>
      )}
      {tools
        .filter((t) => t.clipped)
        .map((t) => (
          <FullMessage item={t} key={t.id} />
        ))}
    </div>
  );
}
