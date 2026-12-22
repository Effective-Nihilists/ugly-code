import { beforeEach, expect, it, vi } from 'vitest';
import { gitSearch } from '../../../client/harness/index/gitSearch';
import { run } from '../../../client/harness/index/gitRun';
vi.mock('../../../client/harness/index/gitRun', async (original) => ({
  ...(await original<typeof import('../../../client/harness/index/gitRun')>()),
  run: vi.fn(),
}));
beforeEach(() => {
  vi.mocked(run).mockReset();
});
const repo = {
  full_name: 'example/project',
  private: true,
  clone_url: 'https://unsafe.example',
  url: 'redacted',
};
const expected = { items: [{ name: 'example/project', private: true }] };
it('lists recently updated repositories and drops raw remote URLs', async () => {
  vi.mocked(run).mockResolvedValue(JSON.stringify([repo]));
  expect(await gitSearch({ query: ' ' })).toEqual(expected);
  expect(run).toHaveBeenCalledWith(expect.any(String), 'gh', [
    'api',
    '--hostname',
    'github.com',
    '--method',
    'GET',
    'user/repos?sort=updated&per_page=30',
  ]);
});
it('searches explicitly for repositories by name and owner', async () => {
  vi.mocked(run).mockResolvedValue(JSON.stringify({ items: [repo] }));
  expect(await gitSearch({ query: 'example/project' })).toEqual(expected);
  expect(decodeURIComponent(vi.mocked(run).mock.calls[0][2].at(-1) ?? '')).toBe(
    'search/repositories?per_page=30&q=project in:name user:example fork:true',
  );
});
it('rejects URL and arbitrary search parameters before sending requests', async () => {
  for (const query of [
    'https://user:secret@example.com',
    'name&token=secret',
    'a/b/c',
    'x'.repeat(161),
  ])
    expect(await gitSearch({ query })).toHaveProperty('error');
  expect(run).not.toHaveBeenCalled();
});
it('rejects malformed names and hides raw CLI errors', async () => {
  vi.mocked(run)
    .mockResolvedValueOnce(
      JSON.stringify([{ ...repo, full_name: 'example/..' }]),
    )
    .mockRejectedValueOnce(new Error('secret'));
  expect(await gitSearch({ query: '' })).toHaveProperty('error');
  expect(JSON.stringify(await gitSearch({ query: '' }))).not.toContain(
    'secret',
  );
});
