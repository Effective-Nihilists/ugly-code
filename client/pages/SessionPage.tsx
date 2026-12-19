import React from 'react';
import { useRouter } from '../router';

// Placeholder: Task 8 replaces this with the real session page. It exists so
// Home can navigate to 's/:sessionId' now.
export default function SessionPage(): React.ReactElement {
  const { current } = useRouter();
  const params = current.params as { sessionId?: string; cwd?: string; new?: string };
  return (
    <div data-id="session-page-placeholder" style={{ padding: 32 }}>
      Session {params.sessionId ?? ''}
    </div>
  );
}
