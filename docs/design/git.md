# Git in Ugly Code

## Using the app

Open **Git repositories** on Home, in the session sidebar, or under a connected computer on the phone. Choose a scanned repository, save a folder with **Add local**, or choose **Clone** and pick the destination parent before entering the URL. Unsaving removes the bookmark. The folder can still appear in scan results. In a coding session, click the repository heading in Code. Closing the repository window returns to the existing session.

Git runs on the selected computer. HTTPS and SSH use its credentials. For GitHub.com, Ugly Code uses Studio’s bundled GitHub CLI when available and otherwise looks for `gh` on the computer’s PATH. Sign in on the selected computer. If the CLI is missing, check Bundled tools in Studio. The app starts on origin when available and otherwise the first remote. Choose a repository remote to change the target of fetch, push, pull, issues and PRs. In Clone, browse GitHub to fill the URL, then confirm the destination. Local and other Git repositories keep Code, Changes, History, and Branches. Push and fast-forward pull use the same branch name on the remote. Commit selects whole files and refuses partially staged selections.

- **Review** opens under Pull requests. Pick a file and use the plus on a line to draft feedback. **Ask in chat** starts a regular agent session with a private, editable prompt. Return through **Preview feedback** and choose **Insert latest agent reply** to edit the response before confirming. Session storage keeps review drafts tied to the exact comparison in this window. An agent still has the permissions configured for that session.
- **Try in worktree** fetches the pull request and checks out the reviewed commit in a separate detached worktree. It does not run tests. **Preview merge** requires a complete preview and a clean GitHub merge state. The app verifies the account, base, and head again before submission.
- **New pull request** uses the current branch. For a fork, push to the fork first. Select the upstream remote, open Pull requests, and choose your fork as the source remote in the creation form. Push first, compare against the intended base, then draft in chat or enter the title and description manually. Confirm the draft or ready state before publication. GitHub accepts branch names when creating a PR, so a concurrent branch update can still race the final request.

The initial implementation bounds history to 40 commits, GitHub lists to the first 50 results, and diff previews to roughly 44,000 characters. Open the GitHub link for the full discussion and large changes. The broader design below includes planned features such as offline computer caching and a persistent split view for chat and reviews.

## Design and interactive prototype

Git is a top-level destination from Home and Sessions on desktop and phone. Keep the existing coding tabs. The [interactive Git demo](github-review.html) opens Home with recent sessions and Git repositories. Search across both lists or narrow them to one computer. The sidebar keeps both groups available while coding or browsing Git, with independent collapse controls. In a PR review, use the sidebar icon next to GitHub to switch between review files and the workspace. Select relay and open #248 for the review workflow. Try inventory for a non-GitHub remote or scratchpad for a local-only checkout. All data and actions are simulated.

## Moving between Code and Git

- In Code, make each repository heading and the selected repository name or path a link to its Git detail page. Reuse the project rows and selection in `SessionCode.tsx`. Keep Commit, file selection and the repository picker independent.
- Open the exact checkout on the selected computer. For a worktree, show its parent repository and active branch. For a historical revision, open that commit in History. In multi-repo sessions each heading opens its own repository.
- Provide Back to session and preserve the tab, selected file, scroll position, draft and uncommitted edits. Opening Git neither stops the agent nor switches branches.
- If the repository is new to Git, open it directly with an option to save it to the list. Link access must work without GitHub sign-in.

## Repository library

Show saved repositories grouped by computer. Each row shows the repository name, branch or detached commit, working tree status, remote host or Local only, and connected sessions. Distinguish duplicate names by path. Support search and a computer picker. Keep unavailable computers visible with their last known status.

**Add local repository** opens the selected computer’s folder picker. Offer recently used session repositories and a preview of repositories found directly under a chosen parent folder. The user selects which to add. Resolve subfolders to their Git root and deduplicate by computer and canonical path. Group worktrees without collapsing distinct checkouts. Adding an existing GitHub clone requires no further clone or remote change. Removing a saved entry leaves its files intact.

**Clone repository** accepts an HTTPS or SSH Git URL from any host. Also offer a searchable GitHub repository picker when connected. Show the destination computer, parent folder, editable directory name and optional branch. Preview the final path and check for collisions before cloning. Show progress, cancel and retry. On success, open the repository and offer Start coding session.

Use the selected computer’s Git credentials or SSH agent. Keep credentials out of URLs, history, logs and prompts. Invoke Git with argument arrays, validate transports and destinations on the computer, and never overwrite an existing directory. Request desktop attention if authentication requires it. Cloning does not run project setup, tests or an AI turn.

## Inside a repository

| Area | Availability | Actions |
| --- | --- | --- |
| Overview | Every repository | See checkout status, worktrees, remotes and linked sessions. Start or resume Codex or Claude here. |
| Changes and history | Every repository | Inspect diffs, stage, commit, browse history and review a commit or branch comparison privately with AI. |
| Branches and remotes | Every repository | Create or switch branches, manage worktrees, configure remotes, and fetch, pull or push when a remote is available. |
| Pull requests and issues | Supported GitHub remotes | Browse issues and PRs, inspect checks, review, comment, create and merge according to permissions. |

Detect providers from configured remotes. Allow an explicit remote selection for forks and multiple hosts. Keep the push remote and PR base distinct. Offer GitHub connection within the relevant repository. A disconnected GitHub account, unsupported forge or local-only repository retains all applicable Git actions. Keep hosting features behind a provider interface so other forges can be added later.

## Coding sessions and pull requests

1. **Review.** Open a PR from its repository. Show the diff alongside a private session, with a switch between them on phones. Bind the review to the repository, PR number, base and head commits. Load discussion, checks and changed files. Ask what is wrong, inspect findings at their lines, and draft selected feedback.
2. **Send feedback.** Let the user edit individual drafts, remove comments and choose Comment, Request changes or Approve. Preview the exact outgoing review and identity. Require confirmation before posting. Preserve manual edits across rewrites. If the head changes, identify outdated comments and recheck their anchors before submission.
3. **Try locally.** Fetch the reviewed revision into a separate worktree. Offer a dedicated coding session and explicit test execution. Keep the current checkout and author’s branch untouched. Show which commit produced each result.
4. **Land.** Recheck the latest commit, approvals, checks, conflicts and repository rules. Show the target branch, supported merge methods and linked issues. Confirm separately and pass the reviewed head SHA to the provider. A stale head requires a fresh review.
5. **Create.** Start from an issue or existing coding session. Choose the repository, working branch and base, inspect the diff and let the agent draft the title, description, test notes and issue link. Preview any push and confirm publication as a draft or ready for review. Link the PR back to the session. For other Git hosts, offer push and a copyable change summary.

## Delivery order

1. Build the repository library, add and clone flows, computer routing and Code links. Verify local-only, SSH, HTTPS, nested folders, worktrees, duplicate names and offline computers.
2. Expose shared Git operations and session launch. Reuse existing repository discovery, change queries, commit history and worktree helpers. Validate dirty checkout protections and concurrent agent activity.
3. Add GitHub connection, remote selection, issues, PR browsing and creation. Test forks, private repositories, missing scopes and read-only collaborators.
4. Connect AI review, local testing, submission, re-review and merge. Test outdated lines, new commits during confirmation, failed checks, merge conflicts and reconnects. Reconcile remote state before retrying writes to avoid duplicate comments or PRs.
