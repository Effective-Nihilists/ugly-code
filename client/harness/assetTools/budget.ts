// Per-session asset budget: one shared card, reservations, settled spend.
import type {
  AssetJob,
  AssetSpendView,
  BudgetCap,
  ChoiceOutcome,
  PaidAssetKind,
  PendingChoice,
} from '../../../shared/harness/types';
import { ASSET_NOUN, formatUsd } from './prices';
import { loadSpend, saveSpend, type SpendFile } from './spendStore';

export const BUDGET_WAIT_MS = 20 * 60_000;

export interface BudgetDeps {
  sessionId: string;
  home?: string;
  ask(c: PendingChoice, signal: AbortSignal): Promise<ChoiceOutcome>;
  publish(v: AssetSpendView): void;
  now(): number;
  newId(): string;
  waitMs?: number;
  /** Shown to the user once when the spend record cannot be used. */
  warn?(text: string): void;
}

export interface Reservation {
  ok: true;
  id: string;
  kind: PaidAssetKind;
  priceUsd: number;
}

export interface Refusal {
  ok: false;
  reason: 'off' | 'cancelled' | 'unanswered';
  message: string;
}

const MESSAGES: Record<Refusal['reason'], string> = {
  off: 'Not generated: the user chose not to generate assets in this session. Tell the user you could not generate it. Do not draw it by hand instead.',
  cancelled:
    'Not generated: the budget question was cancelled because the turn stopped or the session ended.',
  unanswered:
    'Not generated: the user has not answered the budget question yet. Tell the user and try again after they answer.',
};

function refuse(reason: Refusal['reason']): Refusal {
  return { ok: false, reason, message: MESSAGES[reason] };
}

interface Card {
  ctl: AbortController;
  waiters: number;
  settled: boolean;
  done: Promise<'answered' | 'cancelled'>;
}

type WaitResult = 'answered' | 'cancelled' | 'unanswered';

const VIEW_MAX = 50;

export class AssetBudget {
  private readonly reserved = new Map<string, Reservation>();
  private jobs: AssetJob[] = [];
  private card: Card | null = null;
  private saving: Promise<void> = Promise.resolve();

  private constructor(
    private readonly d: BudgetDeps,
    private file: SpendFile,
    /** Set when the spend file could not be used: every paid call is refused with it, nothing is saved. */
    private readonly unusable: string | undefined,
  ) {}

  static async open(d: BudgetDeps): Promise<AssetBudget> {
    const loaded = await loadSpend(d.sessionId, d.home);
    const b = new AssetBudget(
      d,
      loaded.file,
      loaded.ok ? undefined : loaded.message,
    );
    if (!loaded.ok) d.warn?.(loaded.notice);
    d.publish(b.view());
    return b;
  }

  private spent(): number {
    return this.file.entries.reduce((s, e) => s + e.costUsd, 0);
  }

  private reservedUsd(except?: string): number {
    let s = 0;
    for (const r of this.reserved.values())
      if (r.id !== except) s += r.priceUsd;
    return s;
  }

  private fits(price: number): boolean {
    const cap = this.file.cap;
    if (cap.kind === 'unlimited') return true;
    if (cap.kind !== 'usd') return false;
    return this.spent() + this.reservedUsd() + price <= cap.usd + 1e-9;
  }

  view(): AssetSpendView {
    return {
      cap: structuredClone(this.file.cap),
      spentUsd: this.spent(),
      entries: this.file.entries.slice(-VIEW_MAX).reverse(),
      running: structuredClone(this.jobs),
      generated: [
        ...new Set(
          this.file.entries.flatMap((e) =>
            e.ok && e.path !== undefined ? [e.path] : [],
          ),
        ),
      ],
    };
  }

  private changed(): void {
    this.d.publish(this.view());
  }

  private persist(): Promise<void> {
    // Never write over a spend file that could not be read.
    if (this.unusable !== undefined) return this.saving;
    const snapshot = structuredClone(this.file);
    this.saving = this.saving
      .then(() => saveSpend(snapshot, this.d.home))
      .catch((e: unknown) => {
        console.error('asset spend: could not save', e);
      });
    return this.saving;
  }

  async reserve(
    req: { kind: PaidAssetKind; priceUsd: number; label: string },
    signal: AbortSignal,
  ): Promise<Reservation | Refusal> {
    for (;;) {
      if (signal.aborted) return refuse('cancelled');
      if (this.unusable !== undefined)
        return { ok: false, reason: 'off', message: this.unusable };
      const cap = this.file.cap;
      if (cap.kind === 'off') return refuse('off');
      if (cap.kind === 'unset' || !this.fits(req.priceUsd)) {
        const r = await this.waitCard(req, signal);
        if (r === 'answered') continue;
        return refuse(r);
      }
      const res: Reservation = {
        ok: true,
        id: this.d.newId(),
        kind: req.kind,
        priceUsd: req.priceUsd,
      };
      this.reserved.set(res.id, res);
      return res;
    }
  }

  /** The session's id, for the ugly.bot budgetKey. */
  get sessionId(): string {
    return this.d.sessionId;
  }

  /** The session cap in dollars, when it is a dollar cap. */
  capUsd(): number | undefined {
    const cap = this.file.cap;
    return cap.kind === 'usd' ? cap.usd : undefined;
  }

  maxCostUsd(r: Reservation): number | undefined {
    const cap = this.file.cap;
    if (cap.kind !== 'usd') return undefined;
    return Math.max(0, cap.usd - this.spent() - this.reservedUsd(r.id));
  }

  async settle(
    r: Reservation,
    out: {
      costUsd: number;
      estimated: boolean;
      ok: boolean;
      provider: string;
      path?: string;
      /** The provider's job id: an entry already recorded for it is replaced, not added to. */
      key?: string;
    },
  ): Promise<void> {
    this.reserved.delete(r.id);
    const entry = {
      id: r.id,
      kind: r.kind,
      ...(out.path !== undefined ? { path: out.path } : {}),
      costUsd: out.costUsd,
      estimated: out.estimated,
      provider: out.provider,
      at: this.d.now(),
      ok: out.ok,
      ...(out.key !== undefined ? { key: out.key } : {}),
    };
    const same =
      out.key === undefined
        ? -1
        : this.file.entries.findIndex((e) => e.key === out.key);
    if (same === -1) this.file.entries.push(entry);
    else this.file.entries.splice(same, 1, entry);
    this.changed();
    await this.persist();
  }

  release(r: Reservation): void {
    if (this.reserved.delete(r.id)) this.changed();
  }

  wasWritten(absPath: string): boolean {
    return this.file.written.includes(absPath);
  }

  async markWritten(absPath: string): Promise<void> {
    if (this.file.written.includes(absPath)) return;
    this.file.written.push(absPath);
    await this.persist();
  }

  jobStart(j: Omit<AssetJob, 'startedAt'>): void {
    this.jobs.push({ ...j, startedAt: this.d.now() });
    this.changed();
  }

  jobUpdate(id: string, p: { progress?: number; stage?: string }): void {
    const j = this.jobs.find((x) => x.id === id);
    if (!j) return;
    if (p.progress !== undefined) j.progress = p.progress;
    if (p.stage !== undefined) j.stage = p.stage;
    this.changed();
  }

  jobEnd(id: string): void {
    const n = this.jobs.length;
    this.jobs = this.jobs.filter((j) => j.id !== id);
    if (this.jobs.length !== n) this.changed();
  }

  // --- the shared card ---

  private choiceFor(req: {
    kind: PaidAssetKind;
    priceUsd: number;
    label: string;
  }): PendingChoice {
    const noun = ASSET_NOUN[req.kind];
    const cap = this.file.cap;
    if (cap.kind === 'usd') {
      const raiseTo = cap.usd >= 10 ? cap.usd + 10 : 10;
      return {
        title: 'Generated assets',
        body: `This session has spent ${formatUsd(this.spent() + this.reservedUsd())} of ${formatUsd(cap.usd)}. The next ${noun} costs about ${formatUsd(req.priceUsd)}.`,
        options: [
          { id: 'raise', label: `Raise to ${formatUsd(raiseTo)}` },
          { id: 'unlimited', label: 'Unlimited' },
          { id: 'off', label: 'Stop generating' },
        ],
      };
    }
    const label = req.label.slice(0, 80);
    return {
      title: 'Generated assets',
      body: `This session wants to generate a ${noun}: "${label}".\nHow much can it spend on generated assets?`,
      options: [
        { id: 'cap5', label: '$5' },
        { id: 'cap10', label: '$10' },
        { id: 'unlimited', label: 'Unlimited' },
        { id: 'off', label: "Don't generate" },
      ],
    };
  }

  private applyOutcome(o: ChoiceOutcome): boolean {
    const cur = this.file.cap;
    let next: BudgetCap | undefined;
    if (o.kind === 'declined') next = { kind: 'off' };
    else if (o.kind === 'chosen') {
      switch (o.optionId) {
        case 'cap5':
          next = { kind: 'usd', usd: 5 };
          break;
        case 'cap10':
          next = { kind: 'usd', usd: 10 };
          break;
        case 'unlimited':
          next = { kind: 'unlimited' };
          break;
        case 'off':
          next = { kind: 'off' };
          break;
        case 'raise':
          if (cur.kind === 'usd')
            next = { kind: 'usd', usd: cur.usd >= 10 ? cur.usd + 10 : 10 };
          break;
      }
    }
    if (!next) return false;
    this.file.cap = next;
    return true;
  }

  private openCard(req: {
    kind: PaidAssetKind;
    priceUsd: number;
    label: string;
  }): Card {
    const ctl = new AbortController();
    const card: Card = {
      ctl,
      waiters: 0,
      settled: false,
      done: Promise.resolve('cancelled'),
    };
    card.done = this.d.ask(this.choiceFor(req), ctl.signal).then(async (o) => {
      card.settled = true;
      if (this.card === card) this.card = null;
      if (o.kind === 'cancelled') return 'cancelled' as const;
      if (this.applyOutcome(o)) {
        this.changed();
        await this.persist();
        return 'answered' as const;
      }
      return 'cancelled' as const;
    });
    this.card = card;
    return card;
  }

  private waitCard(
    req: { kind: PaidAssetKind; priceUsd: number; label: string },
    signal: AbortSignal,
  ): Promise<WaitResult> {
    const card = this.card ?? this.openCard(req);
    card.waiters += 1;
    const waitMs = this.d.waitMs ?? BUDGET_WAIT_MS;
    return new Promise<WaitResult>((resolve) => {
      let left = false;
      const leave = (r: WaitResult): void => {
        if (left) return;
        left = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        card.waiters -= 1;
        if (card.waiters === 0 && !card.settled) {
          if (this.card === card) this.card = null;
          card.ctl.abort();
        }
        resolve(r);
      };
      const onAbort = (): void => {
        leave('cancelled');
      };
      const timer = setTimeout(() => {
        leave('unanswered');
      }, waitMs);
      signal.addEventListener('abort', onAbort, { once: true });
      void card.done.then((r) => {
        leave(r);
      });
    });
  }
}
