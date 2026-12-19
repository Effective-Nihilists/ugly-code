import { appendFileSync, copyFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearSubagentCache,
  findSubagent,
  readSubagentItems,
  subagentCacheStats,
} from '../../../client/harness/index/subagentHistory';

const FIX = join(__dirname, 'fixtures');
const TOOL = 'toolu_01MK8fTeH5h2ZnhAr1op7eWW';
const AGENT = 'a9116159d5a28549b';

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'subagents-'));
  copyFileSync(join(FIX, 'subagent-agent.jsonl'), join(dir, `agent-${AGENT}.jsonl`));
  copyFileSync(join(FIX, 'subagent-agent.meta.json'), join(dir, `agent-${AGENT}.meta.json`));
  writeFileSync(join(dir, 'agent-other.meta.json'), JSON.stringify({ description: 'Other', toolUseId: 'toolu_other', requestShape: 'foreground' }));
  writeFileSync(join(dir, 'agent-bad.meta.json'), '{not json');
  return dir;
}

const rec = (o: Record<string, unknown>): string => JSON.stringify({ isSidechain: true, sessionId: 's', ...o }) + '\n';

beforeEach(() => {
  clearSubagentCache();
});

describe('findSubagent', () => {
  it('finds the transcript by toolUseId through meta files', async () => {
    const dir = folder();
    const m = await findSubagent(dir, TOOL);
    expect(m).toEqual({
      agentId: AGENT,
      toolUseId: TOOL,
      description: 'Fix double launch',
      agentType: 'general-purpose',
      model: 'claude-opus-5-5',
      background: true,
      finished: true,
      path: join(dir, `agent-${AGENT}.jsonl`),
    });
  });

  it('uses a known agent id directly', async () => {
    const dir = folder();
    expect((await findSubagent(dir, TOOL, AGENT))?.agentId).toBe(AGENT);
  });

  it('returns null when no meta matches or the folder is missing', async () => {
    expect(await findSubagent(folder(), 'toolu_none')).toBeNull();
    expect(await findSubagent(join(tmpdir(), 'no-such-folder-x'), TOOL)).toBeNull();
  });

  it('rejects an agent id that is not a plain id', async () => {
    expect(await findSubagent(folder(), 'toolu_none', '../../x')).toBeNull();
  });
});

describe('readSubagentItems', () => {
  it('items from the fixture: prompt first, tools, final report last; malformed lines skipped', async () => {
    const dir = folder();
    const r = await readSubagentItems(join(dir, `agent-${AGENT}.jsonl`));
    expect(r.items[0]).toMatchObject({ kind: 'user', text: expect.stringContaining('Fix the double launch') });
    expect(r.items.some((i) => i.kind === 'tool')).toBe(true);
    expect(r.items[r.items.length - 1]).toMatchObject({ kind: 'assistant', text: expect.stringContaining('reuses its open window') });
    expect(r.omitted).toBe(0);
    expect(r.bytes).toBe(readFileSync(join(dir, `agent-${AGENT}.jsonl`)).length);
  });

  it('second read parses only appended lines', async () => {
    const dir = folder();
    const path = join(dir, 'agent-x.jsonl');
    writeFileSync(path, rec({ type: 'user', uuid: 'u1', message: { role: 'user', content: 'Do it' } }));
    const a = await readSubagentItems(path);
    expect(a.items).toHaveLength(1);
    const parsedBefore = subagentCacheStats().linesParsed;
    appendFileSync(path, rec({ type: 'assistant', uuid: 'a1', message: { content: [{ type: 'text', text: 'Done.' }] } }));
    const b = await readSubagentItems(path);
    expect(b.items.map((i) => i.id)).toEqual(['u1', 'a1']);
    expect(subagentCacheStats().linesParsed - parsedBefore).toBe(1);
  });

  it('a partial last line waits for its newline', async () => {
    const dir = folder();
    const path = join(dir, 'agent-y.jsonl');
    const line = rec({ type: 'assistant', uuid: 'a1', message: { content: [{ type: 'text', text: 'Half' }] } });
    writeFileSync(path, rec({ type: 'user', uuid: 'u1', message: { role: 'user', content: 'Go' } }) + line.slice(0, 20));
    expect((await readSubagentItems(path)).items).toHaveLength(1);
    appendFileSync(path, line.slice(20));
    expect((await readSubagentItems(path)).items.map((i) => i.id)).toEqual(['u1', 'a1']);
  });

  it('a file that shrank is read again from the start', async () => {
    const dir = folder();
    const path = join(dir, 'agent-z.jsonl');
    writeFileSync(path, rec({ type: 'user', uuid: 'u1', message: { role: 'user', content: 'One' } }) + rec({ type: 'user', uuid: 'u2', message: { role: 'user', content: 'Two' } }));
    expect((await readSubagentItems(path)).items).toHaveLength(2);
    writeFileSync(path, rec({ type: 'user', uuid: 'u3', message: { role: 'user', content: 'New' } }));
    expect((await readSubagentItems(path)).items.map((i) => i.id)).toEqual(['u3']);
  });

  it('caps items and trims tool inputs and long text', async () => {
    const dir = folder();
    const path = join(dir, 'agent-big.jsonl');
    let body = rec({ type: 'user', uuid: 'u0', message: { role: 'user', content: 'Go' } });
    for (let i = 0; i < 320; i++) {
      body += rec({ type: 'assistant', uuid: `a${i}`, message: { content: [{ type: 'tool_use', id: `t${i}`, name: 'Write', input: { file_path: '/w/f.ts', content: 'x'.repeat(5000) } }] } });
    }
    body += rec({ type: 'assistant', uuid: 'last', message: { content: [{ type: 'text', text: 'y'.repeat(30000) }] } });
    writeFileSync(path, body);
    const r = await readSubagentItems(path);
    expect(r.items).toHaveLength(300);
    expect(r.omitted).toBe(322 - 300);
    const tool = r.items.find((i) => i.kind === 'tool');
    expect(tool?.kind === 'tool' && typeof tool.input['content'] === 'string' && tool.input['content'].length).toBeLessThanOrEqual(401);
    expect(tool?.kind === 'tool' && tool.input['file_path']).toBe('/w/f.ts');
    const last = r.items[r.items.length - 1];
    expect(last?.kind === 'assistant' && last.text.length).toBeLessThanOrEqual(20001);
  });

  it('a missing file reads as empty', async () => {
    const r = await readSubagentItems(join(tmpdir(), 'nope-agent.jsonl'));
    expect(r).toEqual({ items: [], omitted: 0, bytes: 0 });
  });
});
