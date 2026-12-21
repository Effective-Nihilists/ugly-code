import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AssetBudget,
  type BudgetDeps,
  type Refusal,
  type Reservation,
} from '../../../client/harness/assetTools/budget';
import type {
  AssetSpendView,
  ChoiceOutcome,
  PendingChoice,
} from '../../../shared/harness/types';

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'budget-'));
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(home, { recursive: true, force: true });
});

interface Asked {
  choice: PendingChoice;
  signal: AbortSignal;
  answer(o: ChoiceOutcome): void;
}

function setup(over: Partial<BudgetDeps> = {}) {
  const asked: Asked[] = [];
  const views: AssetSpendView[] = [];
  let n = 0;
  const deps: BudgetDeps = {
    sessionId: 's1',
    home,
    ask: (choice, signal) =>
      new Promise<ChoiceOutcome>((resolve) => {
        asked.push({ choice, signal, answer: resolve });
        signal.addEventListener('abort', () => {
          resolve({ kind: 'cancelled' });
        });
      }),
    publish: (v) => {
      views.push(v);
    },
    now: () => 1000 + n,
    newId: () => `id${String(++n)}`,
    ...over,
  };
  return { deps, asked, views };
}

const req = (
  price = 0.4,
  kind: 'image' | 'music' = 'image',
  label = 'a cat',
) => ({
  kind,
  priceUsd: price,
  label,
});
const sig = () => new AbortController().signal;
const tick = () => new Promise((r) => setTimeout(r, 0));

async function withCap(optionId: string, over: Partial<BudgetDeps> = {}) {
  const s = setup(over);
  const b = await AssetBudget.open(s.deps);
  const p = b.reserve(req(), sig());
  await tick();
  s.asked[0]?.answer({ kind: 'chosen', optionId });
  const r = await p;
  return { ...s, b, r };
}

describe('AssetBudget', () => {
  it('first paid call asks with the exact copy and options', async () => {
    const s = setup();
    const b = await AssetBudget.open(s.deps);
    void b.reserve(req(0.4, 'image', 'x'.repeat(100)), sig());
    await tick();
    expect(s.asked).toHaveLength(1);
    expect(s.asked[0]?.choice).toEqual({
      title: 'Generated assets',
      body: `This session wants to generate a picture: "${'x'.repeat(80)}".\nHow much can it spend on generated assets?`,
      options: [
        { id: 'cap5', label: '$5' },
        { id: 'cap10', label: '$10' },
        { id: 'unlimited', label: 'Unlimited' },
        { id: 'off', label: "Don't generate" },
      ],
    });
  });

  it('cap5 then reserve succeeds', async () => {
    const { r, b } = await withCap('cap5');
    expect(r.ok).toBe(true);
    expect(b.view().cap).toEqual({ kind: 'usd', usd: 5 });
  });

  it('off refuses this and every later call without asking', async () => {
    const { r, b, asked } = await withCap('off');
    expect(r).toMatchObject({ ok: false, reason: 'off' });
    expect((r as Refusal).message).toBe(
      'Not generated: the user chose not to generate assets in this session. Tell the user you could not generate it. Do not draw it by hand instead.',
    );
    expect(await b.reserve(req(), sig())).toMatchObject({ reason: 'off' });
    expect(asked).toHaveLength(1);
  });

  it('declined counts as off', async () => {
    const s = setup();
    const b = await AssetBudget.open(s.deps);
    const p = b.reserve(req(), sig());
    await tick();
    s.asked[0]?.answer({ kind: 'declined' });
    expect(await p).toMatchObject({ ok: false, reason: 'off' });
  });

  it('parallel first calls share one card', async () => {
    const s = setup();
    const b = await AssetBudget.open(s.deps);
    const ps = [1, 2, 3].map(() => b.reserve(req(0.4), sig()));
    await tick();
    expect(s.asked).toHaveLength(1);
    s.asked[0]?.answer({ kind: 'chosen', optionId: 'cap10' });
    const rs = await Promise.all(ps);
    expect(rs.every((r) => r.ok)).toBe(true);
    expect(s.asked).toHaveLength(1);
  });

  it('reservations stop parallel calls passing the cap', async () => {
    const s = setup();
    const b = await AssetBudget.open(s.deps);
    const first = b.reserve(req(2), sig());
    await tick();
    s.asked[0]?.answer({ kind: 'chosen', optionId: 'cap5' });
    expect((await first).ok).toBe(true);
    const second = await b.reserve(req(2), sig());
    expect(second.ok).toBe(true);
    const third = b.reserve(req(2), sig());
    await tick();
    expect(s.asked).toHaveLength(2);
    expect(s.asked[1]?.choice.body).toBe(
      'This session has spent $4 of $5. The next picture costs about $2.',
    );
    s.asked[1]?.signal.dispatchEvent(new Event('abort'));
    s.asked[1]?.answer({ kind: 'cancelled' });
    expect(await third).toMatchObject({ ok: false, reason: 'cancelled' });
  });

  it('cap card copy says spent of cap and the next price', async () => {
    const { b, asked, r: first } = await withCap('cap5');
    b.release(first as Reservation);
    const r = (await b.reserve(req(2), sig())) as Reservation;
    await b.settle(r, {
      costUsd: 4.6,
      estimated: false,
      ok: true,
      provider: 'p',
    });
    void b.reserve(req(1, 'music'), sig());
    await tick();
    expect(asked[1]?.choice).toEqual({
      title: 'Generated assets',
      body: 'This session has spent $4.60 of $5. The next music track costs about $1.',
      options: [
        { id: 'raise', label: 'Raise to $10' },
        { id: 'unlimited', label: 'Unlimited' },
        { id: 'off', label: 'Stop generating' },
      ],
    });
  });

  it('raise label is "Raise to $20" when the cap is $10', async () => {
    const { b, asked } = await withCap('cap10');
    const r = (await b.reserve(req(9.5), sig())) as Reservation;
    expect(r.ok).toBe(true);
    void b.reserve(req(1), sig());
    await tick();
    expect(asked[1]?.choice.options[0]?.label).toBe('Raise to $20');
    asked[1]?.answer({ kind: 'chosen', optionId: 'raise' });
    await tick();
    expect(b.view().cap).toEqual({ kind: 'usd', usd: 20 });
  });

  it('unlimited never asks again', async () => {
    const { b, asked } = await withCap('unlimited');
    const r = (await b.reserve(req(500), sig())) as Reservation;
    expect(r.ok).toBe(true);
    expect(b.maxCostUsd(r)).toBeUndefined();
    expect(asked).toHaveLength(1);
  });

  it('settle records a failed but charged call', async () => {
    const { b, r } = await withCap('cap5');
    await b.settle(r as Reservation, {
      costUsd: 0.8,
      estimated: false,
      ok: false,
      provider: 'p',
    });
    const v = b.view();
    expect(v.spentUsd).toBeCloseTo(0.8);
    expect(v.entries[0]).toMatchObject({ ok: false, costUsd: 0.8 });
  });

  it('settle over the reservation records the real charge', async () => {
    const { b, r } = await withCap('cap5');
    await b.settle(r as Reservation, {
      costUsd: 0.9,
      estimated: false,
      ok: true,
      provider: 'p',
      path: 'a.png',
    });
    expect(b.view().spentUsd).toBeCloseTo(0.9);
    expect(b.view().entries[0]?.path).toBe('a.png');
  });

  it('the view lists every generated file even past the newest 50 entries', async () => {
    const { b } = await withCap('unlimited');
    for (let i = 0; i < 55; i++) {
      const r = (await b.reserve(req(0.08), sig())) as Reservation;
      await b.settle(r, {
        costUsd: 0.08,
        estimated: false,
        ok: true,
        provider: 'p',
        path: `assets/${String(i)}.jpg`,
      });
    }
    const failed = (await b.reserve(req(0.08), sig())) as Reservation;
    await b.settle(failed, {
      costUsd: 0.08,
      estimated: true,
      ok: false,
      provider: 'p',
      path: 'assets/x.jpg',
    });
    const v = b.view();
    expect(v.entries).toHaveLength(50);
    expect(v.generated).toHaveLength(55);
    expect(v.generated).toContain('assets/0.jpg');
    expect(v.generated).not.toContain('assets/x.jpg');
  });

  it('release frees the reservation', async () => {
    const { b, r, asked } = await withCap('cap5');
    b.release(r as Reservation);
    const r2 = (await b.reserve(req(4.5), sig())) as Reservation;
    expect(r2.ok).toBe(true);
    b.release(r2);
    expect((await b.reserve(req(4.5), sig())).ok).toBe(true);
    expect(asked).toHaveLength(1);
  });

  it('maxCostUsd is cap minus spent minus other reservations', async () => {
    const { b, r } = await withCap('cap5');
    const r2 = (await b.reserve(req(2), sig())) as Reservation;
    expect(b.maxCostUsd(r as Reservation)).toBeCloseTo(3);
    expect(b.maxCostUsd(r2)).toBeCloseTo(4.6);
  });

  it('abort of the only waiter cancels the card', async () => {
    const s = setup();
    const b = await AssetBudget.open(s.deps);
    const ctl = new AbortController();
    const p = b.reserve(req(), ctl.signal);
    await tick();
    ctl.abort();
    expect(await p).toMatchObject({ ok: false, reason: 'cancelled' });
    expect(s.asked[0]?.signal.aborted).toBe(true);
  });

  it('abort of one of two waiters keeps the card', async () => {
    const s = setup();
    const b = await AssetBudget.open(s.deps);
    const ctl = new AbortController();
    const p1 = b.reserve(req(), ctl.signal);
    const p2 = b.reserve(req(), sig());
    await tick();
    ctl.abort();
    expect(await p1).toMatchObject({ reason: 'cancelled' });
    expect(s.asked[0]?.signal.aborted).toBe(false);
    s.asked[0]?.answer({ kind: 'chosen', optionId: 'cap5' });
    expect((await p2).ok).toBe(true);
  });

  it('waitMs expiry refuses unanswered and removes the card', async () => {
    const s = setup({ waitMs: 20 });
    const b = await AssetBudget.open(s.deps);
    const r = await b.reserve(req(), sig());
    expect(r).toMatchObject({ ok: false, reason: 'unanswered' });
    expect((r as Refusal).message).toBe(
      'Not generated: the user has not answered the budget question yet. Tell the user and try again after they answer.',
    );
    expect(s.asked[0]?.signal.aborted).toBe(true);
  });

  it('cap and spend persist across AssetBudget.open', async () => {
    const { b, deps, r } = await withCap('cap5');
    await b.settle(r as Reservation, {
      costUsd: 1.5,
      estimated: true,
      ok: true,
      provider: 'p',
    });
    await b.markWritten('/x/y.png');
    const b2 = await AssetBudget.open(deps);
    expect(b2.view().cap).toEqual({ kind: 'usd', usd: 5 });
    expect(b2.view().spentUsd).toBeCloseTo(1.5);
    expect(b2.wasWritten('/x/y.png')).toBe(true);
    expect(b2.wasWritten('/x/z.png')).toBe(false);
  });

  it('view lists newest first, max 50', async () => {
    const { b } = await withCap('unlimited');
    for (let i = 0; i < 55; i++) {
      const r = (await b.reserve(req(0.01), sig())) as Reservation;
      await b.settle(r, {
        costUsd: i,
        estimated: false,
        ok: true,
        provider: 'p',
      });
    }
    const v = b.view();
    expect(v.entries).toHaveLength(50);
    expect(v.entries[0]?.costUsd).toBe(54);
    expect(v.entries[49]?.costUsd).toBe(5);
  });

  it('publishes on every change and tracks jobs', async () => {
    const { b, views } = await withCap('cap5');
    const before = views.length;
    b.jobStart({ id: 'j', kind: 'model3d', label: 'ship' });
    b.jobUpdate('j', { progress: 0.5, stage: 'refine' });
    expect(b.view().running[0]).toMatchObject({
      progress: 0.5,
      stage: 'refine',
    });
    b.jobEnd('j');
    expect(b.view().running).toEqual([]);
    expect(views.length).toBe(before + 3);
  });

  it('an unreadable spend file refuses every paid call and is never written over', async () => {
    const path = join(home, '.ugly-code', 'asset-spend', 's1.json');
    await mkdir(join(home, '.ugly-code', 'asset-spend'), { recursive: true });
    const text = JSON.stringify({ version: 2, sessionId: 's1', cap: 'x' });
    await writeFile(path, text);
    const warn = vi.fn();
    const s = setup({ warn });
    const b = await AssetBudget.open(s.deps);
    expect(b.view().cap).toEqual({ kind: 'off' });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain(path);
    const r = (await b.reserve(req(), sig())) as Refusal;
    expect(r.ok).toBe(false);
    expect(r.message).toContain(path);
    expect(r.message).toContain('asset generation is off for this session');
    expect(s.asked).toHaveLength(0);
    await b.markWritten('/x/y.png');
    expect(await readFile(path, 'utf8')).toBe(text);
  });

  it('a keyed settle replaces the entry with the same key instead of adding one', async () => {
    const { b } = await withCap('unlimited');
    const r1 = (await b.reserve(req(0.6), sig())) as Reservation;
    await b.settle(r1, {
      costUsd: 0.6,
      estimated: true,
      ok: false,
      provider: 'p',
      key: 'meshy:abc',
    });
    const r2 = (await b.reserve(req(0.6), sig())) as Reservation;
    await b.settle(r2, {
      costUsd: 0.4,
      estimated: false,
      ok: true,
      provider: 'p',
      path: '/w/a.glb',
      key: 'meshy:abc',
    });
    const v = b.view();
    expect(v.entries).toHaveLength(1);
    expect(v.entries[0]).toMatchObject({
      costUsd: 0.4,
      estimated: false,
      ok: true,
      key: 'meshy:abc',
    });
    expect(v.spentUsd).toBeCloseTo(0.4);
    // A different key adds.
    const r3 = (await b.reserve(req(0.6), sig())) as Reservation;
    await b.settle(r3, {
      costUsd: 0.6,
      estimated: true,
      ok: false,
      provider: 'p',
      key: 'meshy:def',
    });
    expect(b.view().entries).toHaveLength(2);
  });
});
