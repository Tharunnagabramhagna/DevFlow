import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowRight, CheckCircle2, ChevronDown, ExternalLink, GitFork, Lock, Plus, RefreshCw, ShieldAlert } from 'lucide-react';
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
    personal?: boolean; canManage: boolean; syncMethod: 'app' | 'oauth' | null;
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
  const canLink = projects.some(project => app || (!project.personal && github.oauthRepoAccess));
  const canAuthorizeOAuth = developer && github.oauthConfigured && (!github.oauthLinked || Boolean(github.oauthReauthRequired));
  const canInstallApp = developer && github.appConfigured && !github.appRestrictedByAllowlist && github.app !== 'installed';
  const canConnect = canInstallApp || canAuthorizeOAuth;
  const installation = { installed: 'App installed', suspended: 'App suspended', 'not-installed': 'App not installed' };
  const summary = installation[github.app] + ' · ' +
    (count ? count + (count === 1 ? ' linked repository' : ' linked repositories') : 'No repositories linked');
  const guidance = !developer ? 'A project developer can link repositories.'
    : github.appRestrictedByAllowlist && !github.oauthRepoAccess ? 'App install restricted to server owner account.'
    : !github.appConfigured && !github.oauthConfigured ? 'Ask your administrator to check GitHub access.'
    : !projects.length ? 'No DevFlow project with repository permission yet.'
    : !canLink && !canConnect && !canAuthorizeOAuth ? 'Ask your administrator to check GitHub access.' : '';
  return { linked, projects, app, canLink, canConnect, canAuthorizeOAuth, canInstallApp, summary, guidance };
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
  const { projects, linked, app, canLink, canAuthorizeOAuth, canInstallApp } = access;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [query] = useSearchParams();
  const requested = projects.find(p => p.id === query.get('project'));
  const [selected, setSelected] = useState(requested?.id ?? '');
  const [restricted, setRestricted] = useState(false);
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
    setRestricted(false);
    try {
      await action();
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'GITHUB_APP_RESTRICTED') {
        setRestricted(true);
        setMessage('GitHub restricted this application. The application owner must contact GitHub Support before retrying.');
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

  const editor = canLink && (app ? (
    <fieldset disabled={busy} className="connection-form">
      <p>Choose a project and a repository authorized for this GitHub App.</p>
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
  ) : (
    <div className="connection-stack">
      <p>Open a project in Repositories, then use GitHub Repository Binding &amp; Sync.</p>
      <Link className="connection-action" to="/repository-projects">Open repositories <ArrowRight /></Link>
    </div>
  ));

  return <>
    <h3>GitHub authorization &amp; repositories</h3>

    {/* 1. Separate Account Authorization state */}
    {isDeveloper && (
      <div className="connection-stack connection-step">
        <strong>1. Account authorization</strong>
        {github.oauthLinked ? (
          <>
            <p className="connection-inline-status">
              <CheckCircle2 size={15} aria-hidden="true" />
              Authorized as {github.oauthUsername ? `@${github.oauthUsername}` : 'GitHub account'}
              {github.oauthRepoAccess ? ' (legacy OAuth repo scope)' : ' (identity only · no broad repo access)'}
            </p>
          </>
        ) : github.oauthReauthRequired ? (
          <>
            <p className="connection-inline-warn" role="status">
              <ShieldAlert size={15} aria-hidden="true" />
              GitHub authorization expired or was revoked. Reconnect via GitHub consent.
            </p>
            {github.oauthConfigured && <ConnectGitHub mode="oauth" label="Reconnect GitHub" />}
          </>
        ) : github.oauthConfigured ? (
          <>
            <p>Verify your GitHub identity first without needing a DevFlow project or granting broad repository access.</p>
            {canAuthorizeOAuth && <ConnectGitHub mode="oauth" label="Authorize GitHub" />}
          </>
        ) : (
          <p>Personal GitHub OAuth is not configured on this server (GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET missing).</p>
        )}
      </div>
    )}

    {/* 2. Separate App Installation & Authorized Repository Access state */}
    <div className="connection-stack connection-step">
      <strong>{isDeveloper ? '2. App installation & repository access' : 'App installation & repository access'}</strong>
      {github.app === 'installed' ? (
        <>
          <p className="connection-inline-status">
            <CheckCircle2 size={15} aria-hidden="true" />
            App installed{github.appAccountLogin ? ` on @${github.appAccountLogin}` : ''}
            {github.appRepositorySelection === 'selected' ? ' · Selected repositories' : github.appRepositorySelection === 'all' ? ' · All repositories' : ''}
          </p>
          {!github.appConfigured && (
            <p>GitHub App credentials or account allowlist are incomplete on this server.</p>
          )}
          {isDeveloper && (
            <>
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
            </>
          )}
        </>
      ) : github.app === 'suspended' ? (
        <>
          <p className="connection-inline-warn" role="status">
            <ShieldAlert size={15} aria-hidden="true" />
            GitHub App installation is suspended. Reconnect or resume it on GitHub.
          </p>
          {canInstallApp && <ConnectGitHub mode="app" label="Reconnect GitHub App" />}
        </>
      ) : (
        <>
          <p>
            {github.appUninstalled
              ? 'The GitHub App installation was removed on GitHub. Reinstall it to authorize repositories.'
              : github.oauthLinked
                ? 'Next, install the DevFlow GitHub App to choose which repositories DevFlow can access.'
                : 'Install the DevFlow GitHub App to authorize specific repositories.'}
          </p>
          {canInstallApp ? (
            <ConnectGitHub mode="app" label="Install GitHub App" />
          ) : isDeveloper && github.appRestrictedByAllowlist ? (
            <p>GitHub App installation is limited by server policy (GITHUB_APP_ALLOWED_ACCOUNT_ID) to the configured owner account. Your GitHub identity authorization above remains independent.</p>
          ) : isDeveloper && !github.appConfigured && (
            <p>GitHub App setup is unavailable (server GitHub App credentials missing).</p>
          )}
        </>
      )}
    </div>

    {/* 3. Project Repository Links */}
    <div className="connection-stack connection-step">
      <strong>{linked.length ? '3. Linked project repositories' : '3. Project repository links'}</strong>
      {linked.map(item => (
        <div className="connection-repo" key={item.id}>
          <strong><GitFork size={16} /> {item.repository}</strong>
          <p>{item.title}</p>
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
      {!isDeveloper && !linked.length && <p>Linked repositories will appear here once a project developer connects a project.</p>}
      {isDeveloper && !app && projects.some(item => item.personal) && (
        <p>Personal projects require the GitHub App. Install or restore the App and select repositories in GitHub settings.</p>
      )}
      {isDeveloper && !projects.length && (
        <div className="connection-stack">
          <p>
            {github.oauthLinked || app
              ? 'Your GitHub access is ready. Create or join a project with repository permission when you want to link one.'
              : 'You do not have a DevFlow project yet. You can still authorize GitHub above first, or create a project later.'}
          </p>
          <Link className="connection-action" to="/repository-projects">Create a personal project <ArrowRight /></Link>
          <Link className="connection-action" to="/projects">View projects <ArrowRight /></Link>
        </div>
      )}
      {isDeveloper && projects.some(item => !item.personal) && !app && !github.oauthRepoAccess && github.oauthConfigured && (
        <div className="connection-stack">
          <p>Legacy OAuth repository linking requires explicit OAuth repository scope when the GitHub App is not installed.</p>
          <ConnectGitHub mode="oauth-repo" label="Grant OAuth repository access" />
        </div>
      )}
      {linked.length && editor ? <details open={requested ? true : undefined}>
        <summary><Plus size={16} />Manage project links</summary>{editor}
      </details> : editor}
    </div>

    {busy && <p role="status">Waiting for GitHub…</p>}
    {message && <p role="alert">{message} {restricted && (
      <a href="https://support.github.com/contact" target="_blank" rel="noopener noreferrer">Contact GitHub Support</a>
    )}</p>}

    <details className="connection-access">
      <summary>Access details <ChevronDown size={16} /></summary>
      <p>Account authorization and app installation apply to your account. Project links belong to projects where you have developer permission.</p>
      <p>
        Personal authorization:{' '}
        {github.oauthLinked
          ? `linked${github.oauthUsername ? ` (@${github.oauthUsername})` : ''}`
          : github.oauthReauthRequired
            ? 'expired or revoked · reconnect required'
            : 'not linked'}
      </p>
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
      ) : <button type="button" className="connection-action" onClick={() => setConfirm(true)}>Disconnect personal authorization</button>)}
    </details>
  </>;
}
