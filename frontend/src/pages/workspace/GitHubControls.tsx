import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowRight, CheckCircle2, ChevronDown, GitFork, Lock, RefreshCw, ShieldAlert } from 'lucide-react';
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
  appAccountType?: string | null;
  appInstallationId?: number | null;
  appManageInstallationId?: number | null;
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

export function githubAccess(github: GitHubState, developer: boolean, approvalPending = false) {
  const linked = github.projects.filter(project => project.repository);
  const count = new Set(linked.map(project => project.repository!.toLowerCase())).size;
  const projects = github.projects.filter(project => developer && project.canManage);
  const authorizedRepos = github.authorizedRepos ?? [];
  const app = github.app === 'installed' && github.appConfigured;
  const singleSelected = app && github.appRepositorySelection === 'selected' && authorizedRepos.length === 1;
  const allReposGrant = app && github.appRepositorySelection === 'all';
  const canLink = developer && github.appConfigured && !github.appRestrictedByAllowlist;

  const repoLabel = count ? count + (count === 1 ? ' linked repository' : ' linked repositories') : 'No repositories linked';
  const summary = !developer
    ? repoLabel
    : approvalPending
      ? 'Approval pending · Waiting for organization admin approval'
      : github.appRestrictedByAllowlist
        ? `Account restricted · ${repoLabel}`
        : github.app === 'suspended'
          ? `App suspended · ${repoLabel}`
          : github.appUninstalled
            ? `Access revoked · ${repoLabel}`
            : !github.appConfigured
              ? `GitHub App isn’t configured · ${repoLabel}`
              : singleSelected
                ? `Connected (Read-only) · ${authorizedRepos[0].fullName}`
                : app && authorizedRepos.length > 1
                  ? `${authorizedRepos.length} repositories authorized · Read-only`
                  : allReposGrant
                    ? 'All repositories authorized (Read-only)'
                    : app
                      ? 'App installed · No repositories selected'
                      : `Not linked · ${repoLabel}`;

  const guidance = !developer
    ? 'A project developer links authorized GitHub repositories.'
    : github.appRestrictedByAllowlist
      ? 'This GitHub account is not permitted for the configured DevFlow GitHub App.'
      : !github.appConfigured
        ? 'GitHub App isn’t configured on this server yet.'
        : !projects.length
          ? 'No DevFlow project with repository permission yet.'
          : '';

  return {
    linked,
    projects,
    authorizedRepos,
    app,
    singleSelected,
    allReposGrant,
    canLink,
    summary,
    guidance,
  };
}

export function ConnectGitHub({
  label = 'Link GitHub repository',
  returnPath = '/integrations',
}: {
  github?: GitHubState;
  label?: string;
  returnPath?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function connect() {
    setBusy(true);
    setFailed(false);
    try {
      const { installUrl } = await devFlowApi.initiateGitHubAppInstall(returnPath);
      if (new URL(installUrl).origin !== 'https://github.com') throw new Error('Invalid destination');
      window.location.assign(installUrl);
    } catch {
      setFailed(true);
      setBusy(false);
    }
  }

  return <>
    <button type="button" className="connection-action" disabled={busy} onClick={connect}>
      {busy ? 'Opening GitHub…' : label} <ArrowRight />
    </button>
    {failed && <p role="alert">Couldn’t open GitHub repository authorization. Check server setup and try again.</p>}
  </>;
}

export function GitHubControls({ github, access, refresh, approvalPending = false }: {
  github: GitHubState;
  access: ReturnType<typeof githubAccess>;
  refresh: () => void;
  approvalPending?: boolean;
}) {
  const { isDeveloper } = useAuth();
  const { projects, linked, authorizedRepos, app, singleSelected, allReposGrant } = access;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [statusNote, setStatusNote] = useState('');
  const [query] = useSearchParams();
  const requested = projects.find(p => p.id === query.get('project'));
  const [selected, setSelected] = useState(requested?.id ?? '');
  const [restricted, setRestricted] = useState(false);
  const project = projects.find(p => p.id === selected);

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
      } else if (code === 'GITHUB_APP_WRITE_PERMISSION_REJECTED') {
        setMessage('DevFlow requires read-only repository permissions. Remove write or admin permissions on GitHub and retry.');
      } else if (['GITHUB_REPO_NOT_AUTHORIZED', 'GITHUB_RESOURCE_NOT_FOUND', 'GITHUB_APP_PERMISSION_DENIED'].includes(code)) {
        setMessage('Repository access is missing. Choose “Only select repositories” on GitHub, then refresh access.');
      } else if (['GITHUB_APP_REAUTH_REQUIRED', 'GITHUB_APP_INSTALLATION_NOT_FOUND', 'GITHUB_APP_NOT_INSTALLED', 'GITHUB_APP_SUSPENDED'].includes(code)) {
        setMessage('GitHub App access expired, was revoked, or was suspended. Restore access on GitHub, then refresh access.');
        refresh();
      } else if (['GITHUB_API_UNAVAILABLE', 'GITHUB_RATE_LIMITED', 'GITHUB_API_ERROR'].includes(code) ||
        err instanceof TypeError || (err instanceof DOMException && err.name === 'TimeoutError')) {
        setMessage('GitHub is temporarily unavailable. Refresh to check saved state, then try again.');
      } else {
        setMessage(err instanceof Error ? err.message : 'Could not complete this GitHub action. Check access and retry.');
      }
    } finally {
      setBusy(false);
    }
  }

  const singleRepo = singleSelected ? authorizedRepos[0] : null;
  const singleRepoAlreadyLinked = singleRepo
    ? linked.some(item => item.repository?.toLowerCase() === singleRepo.fullName.toLowerCase())
    : false;
  const unlinkedProjects = projects.filter(p => !p.repository);
  const attachTarget = project ?? (unlinkedProjects.length === 1 ? unlinkedProjects[0] : null);

  return <>
    <h3>GitHub repository access (Read-only)</h3>

    {approvalPending && (
      <div className="connection-stack connection-step">
        <p className="connection-inline-warn" role="status">
          <ShieldAlert size={15} aria-hidden="true" />
          Approval pending
        </p>
        <p>
          Organization admin approval was requested on GitHub. Repository access remains inactive until an organization owner approves the installation.
        </p>
      </div>
    )}

    {isDeveloper && (
      <div className="connection-stack connection-step">
        {github.appRestrictedByAllowlist ? (
          <p className="connection-inline-warn" role="alert">
            <ShieldAlert size={15} aria-hidden="true" />
            This GitHub account is not permitted for this DevFlow GitHub App installation.
          </p>
        ) : !github.appConfigured ? (
          <p role="status">
            GitHub App isn’t configured on this server yet.
          </p>
        ) : (
          <>
            {github.app === 'suspended' && (
              <p className="connection-inline-warn" role="status">
                <ShieldAlert size={15} aria-hidden="true" />
                GitHub App access is currently suspended. Restore access via GitHub installation settings.
              </p>
            )}
            {github.appUninstalled && (
              <p className="connection-inline-warn" role="status">
                <ShieldAlert size={15} aria-hidden="true" />
                GitHub App access was revoked or uninstalled. Use Link GitHub repository to authorize again.
              </p>
            )}
            {!app && !approvalPending && !github.appUninstalled && github.app !== 'suspended' && (
              <p>
                Use Link GitHub repository to authorize read-only access to selected repositories directly on GitHub.
              </p>
            )}

            {singleRepo && (
              <div className="connection-repo" aria-label="Connected repository">
                <strong>
                  <GitFork size={16} aria-hidden="true" /> {singleRepo.fullName}
                </strong>
                <p className="connection-inline-status">
                  <CheckCircle2 size={15} aria-hidden="true" />
                  Connected · Read-only
                  {singleRepo.isPrivate ? ' · Private' : ' · Public'}
                  {singleRepo.defaultBranch ? ` · ${singleRepo.defaultBranch}` : ''}
                </p>
                {!singleRepoAlreadyLinked && projects.length > 0 && (
                  <div className="connection-form">
                    {projects.length > 1 && !requested && (
                      <label>
                        Attach to project
                        <select
                          id="connection-project"
                          value={selected}
                          onChange={e => { setSelected(e.target.value); setMessage(''); }}
                        >
                          <option value="">Select an eligible project</option>
                          {projects.map(item => (
                            <option key={item.id} value={item.id}>
                              {item.title}{item.personal ? ' · Personal' : ''}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    {attachTarget && (
                      <div className="report-tools">
                        <button
                          type="button"
                          className="report-btn primary"
                          disabled={busy || attachTarget.repository === singleRepo.fullName}
                          onClick={() => run(async () => {
                            await devFlowApi.connectProjectWithApp(attachTarget.id, {
                              repoFullName: singleRepo.fullName,
                              githubRepoId: singleRepo.githubRepoId,
                            });
                            setStatusNote(`Attached ${singleRepo.fullName} (Read-only) to ${attachTarget.title}.`);
                            refresh();
                          })}
                        >
                          Attach to {attachTarget.title}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {app && !singleSelected && (
              <div className="connection-stack">
                {allReposGrant ? (
                  <p className="connection-inline-warn" role="status">
                    <ShieldAlert size={15} aria-hidden="true" />
                    All repositories authorized (Read-only). DevFlow did not attach a project automatically. Choose “Only select repositories” on GitHub to select a single project repository.
                  </p>
                ) : authorizedRepos.length > 1 ? (
                  <p className="connection-inline-status" role="status">
                    <CheckCircle2 size={15} aria-hidden="true" />
                    {authorizedRepos.length} selected repositories authorized (Read-only). No repository was attached automatically; narrow selection on GitHub if you want a single project link.
                  </p>
                ) : (
                  <p role="status">
                    No repositories are currently selected under this installation. Choose “Only select repositories” on GitHub, then refresh access.
                  </p>
                )}

                {authorizedRepos.length > 0 && (
                  <ul className="connection-repo-list" aria-label="Authorized repositories">
                    {authorizedRepos.map(repo => (
                      <li key={repo.githubRepoId}>
                        <span><GitFork size={14} aria-hidden="true" /> {repo.fullName}</span>
                        <small>
                          Read-only
                          {repo.isPrivate && <> · <Lock size={12} aria-hidden="true" />Private</>}
                          {repo.defaultBranch && ` · ${repo.defaultBranch}`}
                        </small>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {app && (
              <div className="report-tools">
                <button
                  type="button"
                  className="connection-action"
                  disabled={busy}
                  onClick={() => run(async () => {
                    await devFlowApi.reconcileGitHubAppInstallation();
                    setStatusNote('Authorized repositories refreshed from GitHub.');
                    refresh();
                  })}
                >
                  <RefreshCw size={15} /> Refresh access
                </button>
              </div>
            )}
          </>
        )}
      </div>
    )}

    <div className="connection-stack connection-step">
      <strong>Linked project repositories</strong>
      {linked.map(item => (
        <div className="connection-repo" key={item.id}>
          <strong><GitFork size={16} /> {item.repository}</strong>
          <p>{item.title} · Read-only</p>
          {item.syncedAt && (
            <p>
              Last successful sync · <time dateTime={item.syncedAt}>{timestamp.format(new Date(item.syncedAt))} UTC</time>
            </p>
          )}
          <div className="report-tools">
            <Link className="connection-action" to={'/delivery/' + item.id}>View project <ArrowRight /></Link>
            {item.canManage && item.syncMethod && (
              <button
                type="button"
                className="connection-action"
                disabled={busy}
                onClick={() => run(async () => {
                  if (item.syncMethod === 'app') await devFlowApi.syncProjectApp(item.id);
                  else await devFlowApi.syncProjectRepo(item.id);
                  refresh();
                })}
              >
                <RefreshCw /> Sync
              </button>
            )}
          </div>
        </div>
      ))}
      {!linked.length && (
        <p>
          {isDeveloper
            ? 'No DevFlow projects have a linked repository yet.'
            : 'Linked repositories will appear here once a project developer links a project.'}
        </p>
      )}
    </div>

    {busy && <p role="status">Waiting for GitHub…</p>}
    {statusNote && (
      <p className="connection-inline-status" role="status">
        <CheckCircle2 size={15} aria-hidden="true" />{statusNote}
      </p>
    )}
    {message && (
      <p role="alert">
        {message}{' '}
        {restricted && (
          <a href="https://support.github.com/contact" target="_blank" rel="noopener noreferrer">
            Contact GitHub Support
          </a>
        )}
      </p>
    )}

    <details className="connection-access">
      <summary>Access details <ChevronDown size={16} /></summary>
      <p>DevFlow requests only read-only GitHub App permissions (Metadata, Contents, and Pull Requests). Write and admin permissions are rejected, and tokens stay server-side.</p>
      <p>Repository access never grants client delivery approval or unlocks invoice dispatch.</p>
      {github.app === 'installed' && (
        <p>
          Installation account: {github.appAccountLogin ? `@${github.appAccountLogin}` : 'Verified account'}
          {github.appRepositorySelection === 'selected'
            ? ' · Only select repositories'
            : github.appRepositorySelection === 'all'
              ? ' · All repositories'
              : ''}
        </p>
      )}
    </details>
  </>;
}
