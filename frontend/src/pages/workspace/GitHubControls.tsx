import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowRight, CheckCircle2, ChevronDown, ExternalLink, GitFork, Lock, RefreshCw, ShieldAlert } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { devFlowApi } from '@/services/api';

export type AuthorizedRepoSummary = {
  githubRepoId: number;
  fullName: string;
  defaultBranch: string;
  isPrivate: boolean;
};

export type GitHubState = {
  app: 'installed' | 'suspended' | 'not-installed';
  appUninstalled?: boolean;
  appConfigured: boolean;
  appRestrictedByAllowlist?: boolean;
  appSlug?: string | null;
  appAccountLogin?: string | null;
  appInstallationId?: number | null;
  appRepositorySelection?: string | null;
  authorizedRepos?: AuthorizedRepoSummary[];
  oauthLinked: boolean;
  oauthRepoAccess?: boolean;
  oauthUsername?: string | null;
  oauthReauthRequired?: boolean;
  oauthConfigured: boolean;
  projects: {
    id: string; title: string; repository: string | null; syncedAt: string | null;
    personal?: boolean; visibility?: string | null; canManage: boolean; syncMethod: 'app' | 'oauth' | 'public' | null;
  }[];
};

const timestamp = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC',
});

export function githubAccess(github: GitHubState, developer: boolean) {
  const linked = github.projects.filter(project => project.repository);
  const count = new Set(linked.map(project => project.repository!.toLowerCase())).size;
  const projects = github.projects.filter(project => developer && project.canManage);
  const app = github.app === 'installed' && github.appConfigured;
  const canAuthorizeOAuth = developer && github.oauthConfigured && (!github.oauthLinked || Boolean(github.oauthReauthRequired));
  const canLinkPublic = developer && projects.length > 0;
  const canLink = canLinkPublic || projects.some(project => app || (!project.personal && github.oauthRepoAccess));
  const canInstallApp = false;
  const canConnect = canAuthorizeOAuth;
  const repoLabel = count ? count + (count === 1 ? ' linked repository' : ' linked repositories') : 'No repositories linked';
  const summary = !developer
    ? repoLabel
    : github.oauthLinked
      ? `Connected as ${github.oauthUsername ? '@' + github.oauthUsername : 'GitHub account'} · ${repoLabel}`
      : github.oauthReauthRequired
        ? `GitHub authorization expired · ${repoLabel}`
        : !github.oauthConfigured
          ? `GitHub sign-in isn’t configured · ${repoLabel}`
          : `Not connected · ${repoLabel}`;
  const guidance = !developer ? 'A project developer can connect GitHub and link repositories.'
    : !github.oauthConfigured ? 'GitHub sign-in isn’t configured'
    : !projects.length ? 'No DevFlow project with repository permission yet.'
    : '';
  return { linked, projects, app, canLink, canLinkPublic, canConnect, canAuthorizeOAuth, canInstallApp, summary, guidance };
}

export function ConnectGitHub({
  mode,
  label = 'Connect GitHub',
}: {
  github?: GitHubState;
  mode: 'app' | 'oauth' | 'oauth-repo';
  label?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function connect() {
    setBusy(true);
    setFailed(false);
    try {
      const target = mode === 'app'
        ? (await devFlowApi.initiateGitHubAppInstall('/integrations')).installUrl
        : (await devFlowApi.initiateGitHubConnect('/integrations', mode === 'oauth-repo' ? 'repo' : 'identity')).authorizeUrl;
      if (new URL(target).origin !== 'https://github.com') throw new Error('Invalid destination');
      window.location.assign(target);
    } catch {
      setFailed(true);
      setBusy(false);
    }
  }
  return <>
    <button type="button" className="connection-action" disabled={busy} onClick={connect}>
      {busy ? 'Opening GitHub…' : label} <ArrowRight />
    </button>
    {failed && <p role="alert">Couldn’t start GitHub setup. Try again.</p>}
  </>;
}

export function GitHubControls({ github, access, refresh }: {
  github: GitHubState; access: ReturnType<typeof githubAccess>; refresh: () => void;
}) {
  const { isDeveloper, updateGitHubConnectionState } = useAuth();
  const { projects, linked, app, canAuthorizeOAuth } = access;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [statusNote, setStatusNote] = useState('');
  const [query] = useSearchParams();
  const requested = projects.find(p => p.id === query.get('project'));
  const [selected, setSelected] = useState(requested?.id ?? '');
  const [restricted, setRestricted] = useState(false);
  const [publicRepoInput, setPublicRepoInput] = useState('');
  const [name, setName] = useState('');
  const [repos, setRepos] = useState<AuthorizedRepoSummary[]>();
  const [confirm, setConfirm] = useState(false);
  const project = projects.find(p => p.id === selected);
  const authorizedRepos = github.authorizedRepos ?? [];
  const repoSuggestions = repos ?? authorizedRepos;
  const chosen = repoSuggestions.find(repo => repo.fullName === name);

  const githubInstallManageUrl = github.appInstallationId
    ? `https://github.com/settings/installations/${github.appInstallationId}`
    : github.appSlug
      ? `https://github.com/apps/${encodeURIComponent(github.appSlug)}/installations/new`
      : null;

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    setStatusNote('');
    setRestricted(false);
    try {
      await action();
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'GITHUB_APP_RESTRICTED') {
        setRestricted(true);
        setMessage('GitHub restricted this application. The application owner must contact GitHub Support before retrying.');
      } else if (code === 'GITHUB_PUBLIC_REPO_NOT_FOUND') {
        setMessage('Repository was not found or is not publicly accessible. If it is private, separate repository authorization is required.');
      } else if (code === 'GITHUB_PRIVATE_REPO_REQUIRES_AUTH') {
        setMessage('This repository is private and requires separate repository authorization.');
      } else if (code === 'GITHUB_EXISTING_PRIVATE_OR_APP_LINK') {
        setMessage(err instanceof Error ? err.message : 'This project already has a private or GitHub App repository link.');
      } else if (['GITHUB_REPO_NOT_AUTHORIZED', 'GITHUB_RESOURCE_NOT_FOUND', 'GITHUB_APP_PERMISSION_DENIED'].includes(code)) {
        setMessage('Repository access is missing. Select the repository in the GitHub App installation, then refresh repositories.');
      } else if (['GITHUB_APP_REAUTH_REQUIRED', 'GITHUB_APP_INSTALLATION_NOT_FOUND', 'GITHUB_APP_NOT_INSTALLED', 'GITHUB_APP_SUSPENDED'].includes(code)) {
        setMessage('GitHub App access expired, was revoked or suspended. Restore access in GitHub installation settings, then refresh repositories.');
      } else if (['GITHUB_API_UNAVAILABLE', 'GITHUB_RATE_LIMITED', 'GITHUB_API_ERROR'].includes(code) ||
        err instanceof TypeError || (err instanceof DOMException && err.name === 'TimeoutError')) {
        setMessage('GitHub is temporarily unavailable. Refresh to check the saved link, then try again in a few minutes.');
      } else {
        setMessage(err instanceof Error ? err.message : 'Could not complete this GitHub action. Check access and retry.');
      }
    } finally {
      setBusy(false);
    }
  }

  const appEditor = app && (
    <fieldset disabled={busy} className="connection-form">
      <p>Choose a project and a repository authorized for the installed GitHub App.</p>
      <label>Project
        <select id="connection-project" value={selected} onChange={e => { setSelected(e.target.value); setName(''); }}>
          <option value="">Select a project</option>
          {projects.map(item => <option key={item.id} value={item.id}>{item.title}{item.personal ? ' · Personal' : ''}</option>)}
        </select>
      </label>
      {project?.repository && <p>Currently linked to {project.repository}. Linking another repository replaces it.</p>}
      <label>Repository
        <select id="connection-repo" value={name} onChange={event => { setName(event.target.value); setMessage(''); }}>
          <option value="">Select a repository</option>
          {repoSuggestions.map(repo => <option key={repo.githubRepoId} value={repo.fullName}>{repo.fullName}</option>)}
        </select>
      </label>
      <div className="report-tools">
        <button type="button" className="report-btn primary" disabled={!project || !chosen || project.repository === chosen.fullName}
          onClick={() => run(async () => {
            if (!project || !chosen) return;
            await devFlowApi.connectProjectWithApp(project.id, { repoFullName: chosen.fullName, githubRepoId: chosen.githubRepoId });
            setName('');
            refresh();
          })}>{project?.repository ? 'Replace repository' : 'Link repository'}</button>
        <button type="button" className="connection-action" onClick={() => run(async () => {
          const result = await devFlowApi.getGitHubAppRepositories({ perPage: 100 });
          if (result.error) throw Object.assign(new Error(result.error), { code: result.code });
          setName('');
          setRepos(result.data.map(repo => ({ githubRepoId: repo.id, fullName: repo.fullName, defaultBranch: repo.defaultBranch, isPrivate: repo.private })));
          requestAnimationFrame(() => document.getElementById('connection-repo')?.focus());
        })}>Load repositories</button>
      </div>
      {!chosen && <p role="status">{repoSuggestions.length ? 'Select a repository to link it.' : 'No repositories selected. Select repositories on GitHub, then refresh repositories.'}</p>}
    </fieldset>
  );

  return <>
    <h3>GitHub connection &amp; repositories</h3>

    {/* 1. Separate Account Connection state */}
    {isDeveloper && (
      <div className="connection-stack connection-step">
        <strong>1. Account connection</strong>
        {github.oauthLinked ? (
          <>
            <p className="connection-inline-status">
              <CheckCircle2 size={15} aria-hidden="true" />
              Connected as {github.oauthUsername ? `@${github.oauthUsername}` : 'GitHub account'}
            </p>
            <p>GitHub identity verified without requesting broad private repository access. Repository linking below is separate.</p>
          </>
        ) : github.oauthReauthRequired ? (
          <>
            <p className="connection-inline-warn" role="status">
              <ShieldAlert size={15} aria-hidden="true" />
              GitHub connection expired or was revoked. Reconnect via GitHub consent.
            </p>
            {github.oauthConfigured
              ? <ConnectGitHub mode="oauth" label="Reconnect GitHub" />
              : <p role="status">GitHub sign-in isn’t configured on this server yet.</p>}
          </>
        ) : github.oauthConfigured ? (
          <>
            <p>Connect your GitHub identity via GitHub’s consent screen without needing a project, client, budget, or GitHub App installation.</p>
            {canAuthorizeOAuth && <ConnectGitHub mode="oauth" label="Connect GitHub" />}
          </>
        ) : (
          <p role="status">GitHub sign-in isn’t configured on this server yet.</p>
        )}
      </div>
    )}

    {/* 2. Separate Public Repository Linking (does not prove ownership; private repos need separate auth) */}
    <div className="connection-stack connection-step">
      <strong>{isDeveloper ? '2. Public repository linking' : 'Project repository links'}</strong>
      {isDeveloper && (
        <>
          <p>
            Link a public GitHub repository to an eligible project using public metadata only. Linking a public repository does not prove repository ownership.
          </p>
          <p>Private repositories require separate repository authorization.</p>
          {projects.length > 0 ? (
            <fieldset disabled={busy} className="connection-form">
              <label>Project
                <select id="connection-public-project" value={selected} onChange={e => { setSelected(e.target.value); setMessage(''); }}>
                  <option value="">Select an eligible project</option>
                  {projects.map(item => <option key={item.id} value={item.id}>{item.title}{item.personal ? ' · Personal' : ''}</option>)}
                </select>
              </label>
              {project?.repository && (
                <p>Currently linked to {project.repository}. Linking another repository replaces it.</p>
              )}
              <label>Public repository
                <input
                  id="connection-public-repo"
                  type="text"
                  placeholder="owner/repository"
                  value={publicRepoInput}
                  onChange={e => { setPublicRepoInput(e.target.value); setMessage(''); }}
                />
              </label>
              <div className="report-tools">
                <button
                  type="button"
                  className="report-btn primary"
                  disabled={!project || !publicRepoInput.trim()}
                  onClick={() => run(async () => {
                    if (!project || !publicRepoInput.trim()) return;
                    const result = await devFlowApi.connectPublicProjectRepo(project.id, publicRepoInput.trim());
                    setPublicRepoInput('');
                    setStatusNote(
                      `Linked public metadata for ${result.repository?.fullName || publicRepoInput.trim()} (ownership not verified).`
                    );
                    refresh();
                  })}
                >
                  Link a public repository
                </button>
              </div>
            </fieldset>
          ) : (
            <div className="connection-stack">
              <p>
                {github.oauthLinked
                  ? 'Your GitHub account is connected. Create or join an eligible project when you want to link a public repository.'
                  : 'You do not have an eligible DevFlow project yet. Connect GitHub above first, or create a project below.'}
              </p>
              <Link className="connection-action" to="/repository-projects">Create a personal project <ArrowRight /></Link>
              <Link className="connection-action" to="/projects">View projects <ArrowRight /></Link>
            </div>
          )}
        </>
      )}

      {linked.map(item => (
        <div className="connection-repo" key={item.id}>
          <strong><GitFork size={16} /> {item.repository}</strong>
          <p>{item.title}</p>
          {item.syncMethod === 'public' && <p>Public metadata link · Ownership not verified</p>}
          {item.syncedAt && <p>Last successful sync · <time dateTime={item.syncedAt}>{timestamp.format(new Date(item.syncedAt))} UTC</time></p>}
          <div className="report-tools">
            <Link className="connection-action" to={'/delivery/' + item.id}>View project <ArrowRight /></Link>
            {item.canManage && item.syncMethod && <button type="button" className="connection-action" disabled={busy} onClick={() => run(async () => {
              if (item.syncMethod === 'app') await devFlowApi.syncProjectApp(item.id);
              else await devFlowApi.syncProjectRepo(item.id);
              refresh();
            })}><RefreshCw />Sync</button>}
          </div>
        </div>
      ))}
      {!isDeveloper && !linked.length && <p>Linked repositories will appear here once a project developer links a project.</p>}
    </div>

    {busy && <p role="status">Waiting for GitHub…</p>}
    {statusNote && <p className="connection-inline-status" role="status"><CheckCircle2 size={15} aria-hidden="true" />{statusNote}</p>}
    {message && <p role="alert">{message} {restricted && (
      <a href="https://support.github.com/contact" target="_blank" rel="noopener noreferrer">Contact GitHub Support</a>
    )}</p>}

    <details className="connection-access" open={isDeveloper && app && Boolean(requested) ? true : undefined}>
      <summary>Access details <ChevronDown size={16} /></summary>
      <p>Account sign-in and repository linking are separate. Public repository links read public GitHub metadata only and never prove ownership or unlock private repositories.</p>
      <p>Private repositories require separate authorization (such as an installed GitHub App with selected-repository permission).</p>
      <p>
        Account connection:{' '}
        {github.oauthLinked
          ? `Connected as ${github.oauthUsername ? `@${github.oauthUsername}` : 'GitHub account'}`
          : github.oauthReauthRequired
            ? 'expired or revoked · reconnect required'
            : !github.oauthConfigured
              ? 'not configured on this server'
              : 'not connected'}
      </p>
      {isDeveloper && app && (
        <div className="connection-stack">
          <p className="connection-inline-status">
            <CheckCircle2 size={15} aria-hidden="true" />
            GitHub App installed{github.appAccountLogin ? ` on @${github.appAccountLogin}` : ''}
            {github.appRepositorySelection === 'selected' ? ' · Selected repositories' : github.appRepositorySelection === 'all' ? ' · All repositories' : ''}
          </p>
          {authorizedRepos.length > 0 ? (
            <ul className="connection-repo-list" aria-label="Authorized repositories">
              {authorizedRepos.map(repo => (
                <li key={repo.githubRepoId}>
                  <span><GitFork size={14} aria-hidden="true" /> {repo.fullName}</span>
                  <small>{repo.isPrivate && <Lock size={12} aria-hidden="true" />}{repo.defaultBranch}</small>
                </li>
              ))}
            </ul>
          ) : (
            <p>No repositories are authorized under this installation yet. Select repositories on GitHub, then refresh.</p>
          )}
          <div className="report-tools">
            {github.appConfigured && (
              <button type="button" className="connection-action" disabled={busy} onClick={() => run(async () => {
                await devFlowApi.reconcileGitHubAppInstallation();
                setRepos(undefined);
                setName('');
                refresh();
              })}><RefreshCw />Refresh repositories</button>
            )}
            {githubInstallManageUrl && (
              <a className="connection-action" href={githubInstallManageUrl} target="_blank" rel="noopener noreferrer">
                Select repositories on GitHub <ExternalLink />
              </a>
            )}
          </div>
          {projects.length > 0 && appEditor}
        </div>
      )}
      {isDeveloper && (github.oauthLinked || github.oauthReauthRequired) && (confirm ? (
        <div className="report-tools">
          <button type="button" className="report-btn" disabled={busy} onClick={() => run(async () => {
            await devFlowApi.disconnectGitHub();
            updateGitHubConnectionState(github.app === 'installed', null, null);
            setConfirm(false);
            refresh();
          })}>Confirm disconnect</button>
          <button type="button" className="report-btn" disabled={busy} onClick={() => setConfirm(false)}>Cancel</button>
        </div>
      ) : <button type="button" className="connection-action" onClick={() => setConfirm(true)}>Disconnect GitHub account</button>)}
    </details>
  </>;
}
