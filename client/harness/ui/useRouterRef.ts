import * as React from 'react';
import { useRouter } from '../../router';

/**
 * The router, for effects that navigate. The framework makes a new router object on every
 * URL change, at once, while a page's params only change after the next page loads. An effect
 * with `router` in its deps that replaces the URL therefore fires again with its old params,
 * thousands of times, and each replace restarts the load. A ref is not a dep.
 */
export function useRouterRef(): React.RefObject<ReturnType<typeof useRouter>> {
  const router = useRouter();
  const ref = React.useRef(router);
  ref.current = router;
  return ref;
}
