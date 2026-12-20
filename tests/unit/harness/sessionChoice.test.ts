import { describe, expect, it } from 'vitest';
import {
  choiceSuffix,
  fitChoice,
  flagSettings,
  resolveChoice,
  startOptions,
} from '../../../shared/harness/sessionChoice';
import {
  loadChoice,
  saveChoice,
  startChoice,
  type ChoiceFs,
} from '../../../client/harness/proxy/choiceStore';

function memFs(): ChoiceFs & { files: Map<string, string> } {
  const files = new Map<string, string>();
  return {
    files,
    readFile: async (p) => {
      const v = files.get(p);
      if (v === undefined)
        throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return v;
    },
    writeFile: async (p, d) => {
      files.set(p, d);
    },
    rename: async (a, b) => {
      const v = files.get(a);
      if (v === undefined) throw new Error('no src');
      files.delete(a);
      files.set(b, v);
    },
    mkdir: async () => undefined,
  };
}

const HOME = '/Users/a';
const S1 = '11111111-2222-3333-4444-555555555555';
const S2 = '66666666-7777-8888-9999-000000000000';

describe('session choice', () => {
  it('a session uses its own pick, else the last pick, else Claude Code defaults', () => {
    expect(resolveChoice({ model: 'a' }, { model: 'b' })).toEqual({
      model: 'a',
    });
    expect(resolveChoice(null, { model: 'b' })).toEqual({ model: 'b' });
    expect(resolveChoice(null, null)).toEqual({});
  });
  it('start options carry model, effort and ultracode (as a session flag setting)', () => {
    expect(
      startOptions({
        model: 'claude-opus-5-5',
        effort: 'max',
        ultracode: true,
      }),
    ).toEqual({
      model: 'claude-opus-5-5',
      effort: 'max',
      settings: { ultracode: true },
    });
    expect(startOptions({})).toEqual({});
  });
  it('mid-session flag settings always send effort and ultracode together', () => {
    expect(flagSettings({ effort: 'high' })).toEqual({
      effortLevel: 'high',
      ultracode: false,
    });
    expect(flagSettings({ ultracode: true })).toEqual({
      effortLevel: null,
      ultracode: true,
    });
  });
  it('drops an effort the model does not offer', () => {
    const opt = {
      value: 'haiku',
      displayName: 'Haiku',
      effortLevels: ['low' as const, 'medium' as const, 'high' as const],
    };
    expect(fitChoice({ model: 'haiku', effort: 'max' }, opt)).toEqual({
      model: 'haiku',
    });
    expect(fitChoice({ model: 'haiku', effort: 'low' }, opt)).toEqual({
      model: 'haiku',
      effort: 'low',
    });
  });
  it('chip words', () => {
    expect(choiceSuffix({ effort: 'xhigh', ultracode: true })).toEqual([
      'xhigh',
      'Ultracode',
    ]);
  });
});

describe('choice store', () => {
  it('a pick is kept for the session and becomes the default for a new one', async () => {
    const fs = memFs();
    expect(await loadChoice(fs, HOME, S1)).toEqual({});
    await saveChoice(fs, HOME, S1, {
      model: 'claude-sonnet-5-5',
      effort: 'high',
    });
    // Reopened (reload, idle-stop, resume, phone): the same pick.
    expect(await loadChoice(fs, HOME, S1)).toEqual({
      model: 'claude-sonnet-5-5',
      effort: 'high',
    });
    // A new session starts with the last pick.
    expect(await loadChoice(fs, HOME, S2)).toEqual({
      model: 'claude-sonnet-5-5',
      effort: 'high',
    });
    // A later pick elsewhere does not change a session that has its own.
    await saveChoice(fs, HOME, S2, { model: 'claude-haiku-5-5' });
    expect(await loadChoice(fs, HOME, S1)).toEqual({
      model: 'claude-sonnet-5-5',
      effort: 'high',
    });
  });
  it('a session started with the last pick keeps it when a later pick changes the default', async () => {
    const fs = memFs();
    await saveChoice(fs, HOME, S1, { model: 'claude-opus-5-5' });
    expect(await startChoice(fs, HOME, S2)).toEqual({
      model: 'claude-opus-5-5',
    });
    await saveChoice(fs, HOME, S1, { model: 'claude-haiku-5-5' });
    expect(await startChoice(fs, HOME, S2)).toEqual({
      model: 'claude-opus-5-5',
    });
  });
  it('with no pick anywhere, a session starts on Claude Code defaults and pins nothing', async () => {
    const fs = memFs();
    expect(await startChoice(fs, HOME, S1)).toEqual({});
    expect(fs.files.size).toBe(0);
  });
  it('a corrupt file reads as no pick', async () => {
    const fs = memFs();
    fs.files.set(`${HOME}/.ugly-code/session-choice/${S1}.json`, '{nope');
    expect(await loadChoice(fs, HOME, S1)).toEqual({});
  });
  it('refuses an id that is not a session id', async () => {
    const fs = memFs();
    await expect(saveChoice(fs, HOME, '../x', {})).rejects.toThrow();
  });
});
