import { describe, expect, it } from 'vitest';
import {
  CLAUDE_EFFORT_LEVELS,
  choiceSuffix,
  claudeEffort,
  fitChoice,
  flagSettings,
  modelPendingNote,
  pickerModel,
  resolveChoice,
  SessionChoiceSchema,
  startOptions,
} from '../../../shared/harness/sessionChoice';
import {
  claudeLimitStore,
  loadChoice,
  loadPermission,
  savePermission,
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
  it("efforts include Codex's none and minimal; Claude Code gets only its own", () => {
    expect(SessionChoiceSchema.parse({ effort: 'none' })).toEqual({
      effort: 'none',
    });
    expect(SessionChoiceSchema.parse({ effort: 'minimal' })).toEqual({
      effort: 'minimal',
    });
    expect(CLAUDE_EFFORT_LEVELS).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
    expect(claudeEffort('minimal')).toBeUndefined();
    expect(claudeEffort('xhigh')).toBe('xhigh');
    expect(startOptions({ model: 'm', effort: 'none' })).toEqual({
      model: 'm',
    });
    expect(flagSettings({ effort: 'minimal' })).toEqual({
      effortLevel: null,
      ultracode: false,
    });
  });
  it('chip words', () => {
    expect(choiceSuffix({ effort: 'xhigh', ultracode: true })).toEqual([
      'xhigh',
      'Ultracode',
    ]);
    expect(
      choiceSuffix({ effort: 'minimal', ultracode: true }, 'codex'),
    ).toEqual(['minimal']);
  });
});

describe('choice store', () => {
  it('keeps Claude limits separate from model defaults and rejects corrupt or invalid limits', async () => {
    const fs = memFs();
    const limit = claudeLimitStore(fs, HOME, S1);
    expect(await limit.read()).toBeNull();
    await limit.save(1.25);
    await saveChoice(fs, HOME, 'claude', S1, { model: 'opus' });
    expect(await claudeLimitStore(fs, HOME, S1).read()).toBe(1.25);
    expect(await claudeLimitStore(fs, HOME, S2).read()).toBeNull();
    await expect(limit.save(-1)).rejects.toThrow();
    await limit.save(null);
    expect(await limit.read()).toBeNull();
    for (const file of fs.files.keys())
      if (file.endsWith('.claude-limit')) fs.files.set(file, 'invalid');
    await expect(limit.read()).rejects.toThrow(/spending limit/);
  });
  it('remembers permissions separately by agent and computer and honors revocation', async () => {
    const fs = memFs();
    expect(await loadPermission(fs, HOME, 'claude')).toBeNull();
    await savePermission(fs, HOME, { harness: 'claude', mode: 'acceptEdits' });
    await savePermission(fs, HOME, { harness: 'codex', fullAccess: true });
    expect(await loadPermission(fs, HOME, 'claude')).toEqual({
      harness: 'claude',
      mode: 'acceptEdits',
    });
    expect(await loadPermission(fs, HOME, 'codex')).toEqual({
      harness: 'codex',
      fullAccess: true,
    });
    expect(await loadPermission(fs, '/Users/b', 'codex')).toBeNull();
    await savePermission(fs, HOME, { harness: 'codex', fullAccess: false });
    expect(await loadPermission(fs, HOME, 'codex')).toMatchObject({
      fullAccess: false,
    });
    await savePermission(fs, HOME, {
      harness: 'codex',
      fullAccess: false,
      mode: 'readOnly',
    });
    expect(await loadPermission(fs, HOME, 'codex')).toMatchObject({
      mode: 'readOnly',
      fullAccess: false,
    });
    for (const path of fs.files.keys())
      fs.files.set(path, '{"harness":"codex","fullAccess":"yes"}');
    expect(await loadPermission(fs, HOME, 'codex')).toBeNull();
    expect(await loadPermission(fs, HOME, 'claude')).toBeNull();
  });
  it('a pick is kept for the session and becomes the default for a new one', async () => {
    const fs = memFs();
    expect(await loadChoice(fs, HOME, 'claude', S1)).toEqual({});
    await saveChoice(fs, HOME, 'claude', S1, {
      model: 'claude-sonnet-5-5',
      effort: 'high',
    });
    // Reopened (reload, idle-stop, resume, phone): the same pick.
    expect(await loadChoice(fs, HOME, 'claude', S1)).toEqual({
      model: 'claude-sonnet-5-5',
      effort: 'high',
    });
    // A new session starts with the last pick.
    expect(await loadChoice(fs, HOME, 'claude', S2)).toEqual({
      model: 'claude-sonnet-5-5',
      effort: 'high',
    });
    // A later pick elsewhere does not change a session that has its own.
    await saveChoice(fs, HOME, 'claude', S2, { model: 'claude-haiku-5-5' });
    expect(await loadChoice(fs, HOME, 'claude', S1)).toEqual({
      model: 'claude-sonnet-5-5',
      effort: 'high',
    });
  });
  it('a session started with the last pick keeps it when a later pick changes the default', async () => {
    const fs = memFs();
    await saveChoice(fs, HOME, 'claude', S1, { model: 'claude-opus-5-5' });
    expect(await startChoice(fs, HOME, 'claude', S2)).toEqual({
      model: 'claude-opus-5-5',
    });
    await saveChoice(fs, HOME, 'claude', S1, { model: 'claude-haiku-5-5' });
    expect(await startChoice(fs, HOME, 'claude', S2)).toEqual({
      model: 'claude-opus-5-5',
    });
  });
  it('with no pick anywhere, a session starts on Claude Code defaults and pins nothing', async () => {
    const fs = memFs();
    expect(await startChoice(fs, HOME, 'claude', S1)).toEqual({});
    expect(fs.files.size).toBe(0);
  });
  it('a corrupt file reads as no pick', async () => {
    const fs = memFs();
    fs.files.set(`${HOME}/.ugly-code/session-choice/${S1}.json`, '{nope');
    expect(await loadChoice(fs, HOME, 'claude', S1)).toEqual({});
  });
  it('keeps the default for new sessions per harness', async () => {
    const fs = memFs();
    await saveChoice(fs, HOME, 'codex', S1, {
      model: 'gpt-5.5',
      effort: 'minimal',
    });
    expect(
      fs.files.has(`${HOME}/.ugly-code/session-choice/last-codex.json`),
    ).toBe(true);
    expect(fs.files.has(`${HOME}/.ugly-code/session-choice/last.json`)).toBe(
      false,
    );
    // A new Claude session does not take the Codex pick, a new Codex one does.
    expect(await startChoice(fs, HOME, 'claude', S2)).toEqual({});
    expect(await loadChoice(fs, HOME, 'codex', S2)).toEqual({
      model: 'gpt-5.5',
      effort: 'minimal',
    });
    await saveChoice(fs, HOME, 'claude', S2, { model: 'claude-opus-5-5' });
    expect(
      await loadChoice(
        fs,
        HOME,
        'codex',
        '77777777-7777-7777-7777-777777777777',
      ),
    ).toEqual({
      model: 'gpt-5.5',
      effort: 'minimal',
    });
  });
  it('refuses an id that is not a session id', async () => {
    const fs = memFs();
    await expect(saveChoice(fs, HOME, 'claude', '../x', {})).rejects.toThrow();
  });
});

describe('modelPendingNote (the pick vs the model the CLI reports)', () => {
  const old = [
    {
      value: 'default',
      displayName: 'Default',
      resolvedModel: 'claude-opus-4-7',
      effortLevels: [],
    },
    { value: 'haiku', displayName: 'Haiku', effortLevels: [] },
  ];
  it('says the running CLI lacks the picked model, and that a restart applies it', () => {
    expect(
      modelPendingNote(
        { model: 'claude-opus-5-5' },
        'claude-opus-4-7',
        '2.1.119',
        old,
      ),
    ).toBe(
      "This session runs Claude Code 2.1.119, which doesn't have Opus 5.5. Restart the session to use it.",
    );
  });
  it('says the pick was not applied when the CLI offers it but runs another', () => {
    expect(
      modelPendingNote({ model: 'opus' }, 'claude-opus-4-7', '2.1.353', [
        {
          value: 'opus',
          displayName: 'Opus',
          resolvedModel: 'claude-opus-5-5',
          effortLevels: [],
        },
      ]),
    ).toBe(
      'This session still runs claude-opus-4-7, not Opus. Restart the session to use it.',
    );
  });
  it('is null when the CLI runs the pick, by id, variant or alias', () => {
    expect(
      modelPendingNote(
        { model: 'claude-opus-5-5' },
        'claude-opus-5-5',
        '2',
        [],
      ),
    ).toBeNull();
    expect(
      modelPendingNote(
        { model: 'claude-opus-5-5' },
        'claude-opus-5-5[1m]',
        '2',
        [],
      ),
    ).toBeNull();
    expect(
      modelPendingNote({ model: 'opus' }, 'claude-opus-5-5', '2', [
        {
          value: 'opus',
          displayName: 'Opus',
          resolvedModel: 'claude-opus-5-5',
          effortLevels: [],
        },
      ]),
    ).toBeNull();
  });
  it('claims nothing it cannot tell: no model list, or an alias with no resolved id', () => {
    expect(
      modelPendingNote({ model: 'sonnet' }, 'claude-opus-4-7', '2', []),
    ).toBeNull();
    expect(
      modelPendingNote({ model: 'opus' }, 'claude-opus-5-5', '2', [
        { value: 'opus', displayName: 'Opus', effortLevels: [] },
      ]),
    ).toBeNull();
  });
  it('counts a dated id as the pick', () => {
    expect(
      modelPendingNote(
        { model: 'claude-haiku-4-5' },
        'claude-haiku-4-5-20251001',
        '2',
        [{ value: 'haiku', displayName: 'Haiku', effortLevels: [] }],
      ),
    ).toBeNull();
  });
  it('is null with no pick or before the CLI reports a model', () => {
    expect(modelPendingNote({}, 'claude-opus-4-7', '2', old)).toBeNull();
    expect(
      modelPendingNote({ model: 'claude-opus-5-5' }, '', '2', old),
    ).toBeNull();
  });
});

describe('pickerModel (the row the picker marks)', () => {
  const opts = [
    {
      value: 'default',
      displayName: 'Default',
      resolvedModel: 'claude-opus-4-7',
      effortLevels: [],
    },
    {
      value: 'haiku',
      displayName: 'Haiku',
      resolvedModel: 'claude-haiku-4-5',
      effortLevels: [],
    },
  ];
  it('marks the model the CLI runs while the pick is not applied', () => {
    expect(
      pickerModel({ model: 'claude-opus-5-5' }, 'claude-opus-4-7', true, opts),
    ).toBe('default');
  });
  it('marks the pick when it is applied', () => {
    expect(
      pickerModel({ model: 'haiku' }, 'claude-haiku-4-5', false, opts),
    ).toBe('haiku');
    expect(pickerModel({}, 'claude-opus-4-7', false, opts)).toBe('default');
  });
});
