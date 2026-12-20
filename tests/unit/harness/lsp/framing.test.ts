import { describe, expect, it } from 'vitest';
import {
  encodeMessage,
  MessageReader,
} from '../../../../client/harness/lsp/framing';

const dec = new TextDecoder();
const enc = new TextEncoder();
const cat = (...a: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(a.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of a) {
    out.set(x, o);
    o += x.length;
  }
  return out;
};

describe('encodeMessage', () => {
  it('counts utf8 bytes', () => {
    const m = dec.decode(encodeMessage('{"a":"é😀"}'));
    const body = '{"a":"é😀"}';
    expect(m).toBe(`Content-Length: ${enc.encode(body).length}\r\n\r\n${body}`);
  });
});

describe('MessageReader', () => {
  it('reads two messages in one chunk', () => {
    const r = new MessageReader();
    expect(
      r.push(cat(encodeMessage('{"a":1}'), encodeMessage('{"b":2}'))),
    ).toEqual(['{"a":1}', '{"b":2}']);
  });
  it('reassembles a message split at every byte offset', () => {
    const all = cat(encodeMessage('{"t":"é😀x"}'), encodeMessage('{"n":2}'));
    for (let i = 0; i <= all.length; i++) {
      const r = new MessageReader();
      const got = [...r.push(all.slice(0, i)), ...r.push(all.slice(i))];
      expect(got).toEqual(['{"t":"é😀x"}', '{"n":2}']);
    }
  });
  it('reads one byte at a time', () => {
    const r = new MessageReader();
    const got: string[] = [];
    for (const b of encodeMessage('{"é":"😀"}'))
      got.push(...r.push(Uint8Array.of(b)));
    expect(got).toEqual(['{"é":"😀"}']);
  });
  it('ignores other headers', () => {
    const body = '{"x":"é"}';
    const n = enc.encode(body).length;
    const raw = enc.encode(
      `Content-Type: application/vscode-jsonrpc; charset=utf-8\r\ncontent-length: ${n}\r\n\r\n${body}`,
    );
    expect(new MessageReader().push(raw)).toEqual([body]);
  });
  it('returns nothing for an empty chunk', () => {
    expect(new MessageReader().push(new Uint8Array())).toEqual([]);
  });
});
