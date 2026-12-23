import { definePage, definePages } from 'ugly-app/shared';

// ─── Pages ────────────────────────────────────────────────────────────────────
// Define every route your app supports here. Each key is a URL path segment.
//
// definePage<Params>(options)
//   Params  – TypeScript type for URL params (path + query string)
//   auth    – require authentication? (default: true)
//
// Path params use Express-style syntax:  'user/:userId'
// Query params are declared in the type but not the key: definePage<{ q?: string }>
//
// After adding a page here, map it to a component in client/allPages.ts.
// Navigate to it from anywhere via: useRouter().push('route-key', params)
export const pages = definePages({
  '': definePage<{}>({ auth: false }),
  // Session page (Task 8). `cwd` locates the session; `new=1` starts a fresh one.
  's/:sessionId': definePage<{
    sessionId: string;
    cwd?: string;
    fromUpdate?: string;
    new?: string;
    tab?: string;
    agent?: string;
    /** 'codex' for a Codex session; absent means Claude. */
    h?: string;
  }>({ auth: false }),
  // The previous studio shell, kept reachable.
  'git': definePage<{ path: string; computerId?: string; sha?: string }>({
    auth: false,
  }),
  'classic': definePage<{}>({ auth: false }),
  'auth-demo': definePage<{}>({ auth: false }),
  'user/:userId': definePage<{ userId: string }>(),
  'search': definePage<{ q?: string }>({ auth: false }),
  // Kept as UX-inspection fixtures driven by tests/e2e (scroll + inspect).
  'test/scroll': definePage<{}>({ auth: false }),
  'test/inspect-fixture': definePage<{
    simulate?: 'cls' | 'overlap' | 'safearea' | 'keyboard' | 'jank' | 'popup';
  }>({ auth: false }),
  'test/inspect-fixture-other': definePage<{}>({ auth: false }),
  // Phone access: the user's computers and their sessions.
  'remote': definePage<{}>(),
  // Compare two members of a fork family side by side (`acwd` / `bcwd` locate them).
  'compare/:a/:b': definePage<{
    a: string;
    b: string;
    acwd?: string;
    bcwd?: string;
  }>({ auth: false }),
  // The same, for two sessions on one of the user's computers, from the phone. Four
  // segments with a fixed second one: no other route can match it.
  ':computerId/compare/:a/:b': definePage<{
    computerId: string;
    a: string;
    b: string;
  }>(),
  // A session on one of the user's computers, from any browser. MUST stay last:
  // routes match in order, and this pattern matches every two-segment path.
  ':computerId/:sessionId': definePage<{
    agent?: string;
    computerId: string;
    sessionId: string;
    fromUpdate?: string;
  }>(),
});

export type AppPages = typeof pages;
