import { GithubAccount } from './GithubAccount';
import React from 'react';
import { Button, Input, Pressable } from 'ugly-app/client';
import {
  GitSearchReply,
  type GitSearchResult,
} from '../../../shared/harness/gitSearch';
import { ActivitySpinner } from '../../ActivitySpinner';
import { call } from '../index/folderClient';
import { pageRelay } from '../remote/remoteClient';
import { callParsed } from '../remote/remoteSources';
import { v } from './theme';

export function GitSearch({
  computerId,
  onSelect,
}: {
  computerId: string | undefined;
  onSelect: (url: string) => void;
}) {
  const [version, refresh] = React.useReducer((n: number) => n + 1, 0);
  const [open, toggle] = React.useState(false);
  return (
    <div>
      <GithubAccount
        key={computerId}
        computerId={computerId}
        onConnected={() => {
          refresh();
          toggle(true);
        }}
      />
      <Button
        data-id="git-search-toggle"
        variant="ghost"
        onClick={() => {
          toggle(!open);
        }}
      >
        {open ? 'Hide GitHub repositories' : 'Browse GitHub'}
      </Button>
      {open && (
        <RepositorySearch
          key={String(computerId) + '-' + String(version)}
          computerId={computerId}
          onSelect={(url) => {
            toggle(false);
            onSelect(url);
          }}
        />
      )}
    </div>
  );
}

function RepositorySearch({
  computerId,
  onSelect,
}: {
  computerId: string | undefined;
  onSelect: (url: string) => void;
}) {
  const [text, setText] = React.useState('');
  const [request, submit] = React.useState({ query: '' });
  const [result, setResult] = React.useState<GitSearchResult>();
  React.useEffect(() => {
    let active = true;
    setResult(undefined);
    const pending = computerId
      ? callParsed(
          pageRelay(),
          computerId,
          'gitSearch',
          { payload: request, timeoutMs: 35000 },
          GitSearchReply,
        )
      : call(GitSearchReply, 'gitSearch', request);
    void pending
      .then((r) => {
        if (active) setResult(r);
      })
      .catch(() => {
        if (active)
          setResult({
            error:
              'Could not reach the computer. Try again or paste a repository URL.',
          });
      });
    return () => {
      active = false;
    };
  }, [request, computerId]);
  return (
    <div style={{ display: 'grid', gap: 8, fontSize: 13 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <Input
            data-id="git-search-query"
            placeholder="Repository or owner/repository"
            value={text}
            onChange={setText}
          />
        </div>
        <Button
          data-id="git-search-submit"
          variant="secondary"
          disabled={!result}
          onClick={() => {
            submit({ query: text.trim() });
          }}
        >
          Search
        </Button>
      </div>
      {!result ? (
        <ActivitySpinner size={16} />
      ) : 'error' in result ? (
        <div role="alert">{result.error}</div>
      ) : (
        <>
          <span style={{ color: v('muted') }}>
            {request.query
              ? 'GitHub results for ' + request.query
              : 'Recently updated repositories'}
          </span>
          <div style={{ maxHeight: 180, overflowY: 'auto' }}>
            {result.items.length === 0 && 'No repositories found.'}
            {result.items.map((r) => (
              <Pressable
                data-id={'git-search-result-' + r.name}
                key={r.name}
                aria-label={'Select ' + r.name}
                onPress={() => {
                  onSelect('https://github.com/' + r.name + '.git');
                }}
                style={{
                  textAlign: 'left',
                  padding: '8px 4px',
                  overflowWrap: 'anywhere',
                  borderBottom: '1px solid ' + v('line'),
                }}
              >
                {r.name}
                {r.private && (
                  <span style={{ color: v('muted') }}> · Private</span>
                )}
              </Pressable>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
