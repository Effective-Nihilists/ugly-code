import { expect, it } from 'vitest';
import { startOutputStore } from '../../../client/harness/index/outputStore';
import { toolOutput } from '../../../client/harness/toolOutput';
import { OutputChunk, cleanInput } from '../../../shared/harness/richOutput';
import { trimItem } from '../../../shared/harness/remote';

it('retrieves long output in bounded chunks and keeps links after the preview', () => {
  const read = startOutputStore();
  const text = 'a'.repeat(70000) + ' https://example.test/docs';
  const out = toolOutput(text);
  expect(out.links).toEqual(['https://example.test/docs']);
  expect(out.resultText).toHaveLength(2000);
  const ref = out.blocks?.[0].ref;
  const first = OutputChunk.parse(read({ ref, offset: 0 }));
  const bytes = Buffer.from(first.data, 'base64');
  expect(bytes.length).toBeLessThan(65536);
  const last = read({ ref, offset: bytes.length });
  expect(
    Buffer.concat([bytes, Buffer.from(last.data, 'base64')]).toString(),
  ).toEqual(text);
  expect(() => read({ ref: '../../file', offset: 0 })).toThrow();
  expect(() => read({ ref, offset: -4 })).toThrow();
  expect(() => read({ ref, offset: text.length })).toThrow();
  expect(
    trimItem(
      {
        kind: 'tool',
        id: 'a',
        turn: 1,
        input: {},
        status: 'done',
        paths: [],
        name: 'Bash',
        ...out,
      },
      500,
    ).item,
  ).toMatchObject({ clipped: true });
});

it('protects inline media and caps the local cache', () => {
  const read = startOutputStore(6);
  const image = toolOutput([
    { type: 'image', source: { media_type: 'image/png', data: 'YWJjZA==' } },
  ]);
  const ref = image.blocks?.[0].ref;
  expect(JSON.stringify(image)).not.toContain('YWJjZA==');
  expect(read({ ref, offset: 0 })).toEqual({ data: 'YWJjZA==', size: 4 });
  toolOutput([{ type: 'audio', mimeType: 'audio/wav', data: 'YWJjZA==' }]);
  expect(() => read({ ref, offset: 0 })).toThrow(/expired/);
});

it('masks nested credentials and excludes secret link targets', () => {
  const input = cleanInput({
    authorization: 'secret',
    value: {
      secretKey: 'sensitive',
      command:
        'curl -H "Authorization: Bearer private" https://example.org/?token=alsoPrivate',
    },
  });
  expect(JSON.stringify(input)).not.toMatch(/sensitive|private|alsoPrivate/);
  const out = toolOutput(
    'https://example.org/?token=secret https://public.example.org/',
  );
  expect(out.links).toEqual(['https://public.example.org/']);
});
