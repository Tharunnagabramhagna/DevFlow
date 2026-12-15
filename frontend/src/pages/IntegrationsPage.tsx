import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ArrowRight, Brain, CheckCircle2, ChevronRight, KeyRound, LockKeyhole, MonitorCheck, RefreshCw, Sparkles, Trash2 } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { aiChatApi, paypalSandboxApi, type AiStarterAllowanceStatus, type PayPalSetupState } from '@/services/api';
import { ConnectGitHub, githubAccess, GitHubControls, type GitHubState } from './workspace/GitHubControls';
import { GitHubLogo, PayPalLogo } from './workspace/ProviderIcons';
import { ReadState, ReportFrame, useWorkspaceRead } from './workspace/ReportFrame';
import { useInvoicePreview } from './workspace/useInvoicePreview';
import './workspace/connections.css';

type GeminiSummary = {
  serverConfigured: boolean;
  model: string;
  providerHealthVerified?: boolean;
  sharedQuotaUnavailable?: boolean;
  starterAllowance?: AiStarterAllowanceStatus;
  byokAllowed: boolean;
  sessionKeyActive: boolean;
  sessionKeyExpiresAt: string | null;
  activeKeySource: 'server' | 'session' | 'none';
};

type Connections = {
  github: GitHubState;
  paypal: 'sandbox' | 'configured' | 'not-configured';
  paypalSetup?: PayPalSetupState;
  ai: 'configured' | 'simulation' | 'disabled';
  gemini?: GeminiSummary;
};

function validConnections({ github, paypal, ai, gemini }: Connections) {
  const geminiValid = !gemini || (
    typeof gemini.serverConfigured === 'boolean' &&
    typeof gemini.model === 'string' &&
    typeof gemini.byokAllowed === 'boolean' &&
    typeof gemini.sessionKeyActive === 'boolean' &&
    ['server', 'session', 'none'].includes(gemini.activeKeySource)
  );
  return geminiValid &&
    ['sandbox', 'configured', 'not-configured'].includes(paypal) &&
    ['configured', 'simulation', 'disabled'].includes(ai) &&
    ['installed', 'suspended', 'not-installed'].includes(github.app) &&
    [github.oauthLinked, github.oauthConfigured, github.appConfigured].every(v => typeof v === 'boolean') &&
    Array.isArray(github.projects) && github.projects.every(p =>
      p.id && p.title && (p.repository === null || typeof p.repository === 'string') &&
      (p.syncedAt === null || Number.isFinite(Date.parse(p.syncedAt))) &&
      typeof p.canManage === 'boolean' && [null, 'app', 'oauth', 'public'].includes(p.syncMethod));
}

type ServiceId = 'github' | 'paypal' | 'ai';
const compact = '(max-width: 1050px)';

function useDeviceStatus() {
  const [state, setState] = useState('Not checked on this device');
  const [busy, setBusy] = useState(false);
  async function check() {
    if (busy) return;
    setBusy(true);
    setState('Checking this device…');
    try {
      const api = (window as Window & { Summarizer?: { availability(): Promise<string> } }).Summarizer;
      const result = await api?.availability();
      setState(!api || result === 'unavailable' ? 'Unavailable on this device'
        : result === 'available' ? 'Available on this device'
        : result === 'downloadable' ? 'Download required'
        : result === 'downloading' ? 'Download in progress' : 'Couldn’t check this device');
    } catch {
      setState('Couldn’t check this device');
    } finally {
      setBusy(false);
    }
  }
  return { state, busy, check };
}

function GeminiCloudSection({
  gemini,
  ai,
  refresh,
}: {
  gemini?: GeminiSummary;
  ai: Connections['ai'];
  refresh: () => void;
}) {
  const [sessionKey, setSessionKey] = useState('');
  const [showKeyForm, setShowKeyForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  const modelName = gemini?.model || 'gemini-3.5-flash';
  const serverConfigured = gemini ? gemini.serverConfigured : ai === 'configured';
  const sessionKeyActive = Boolean(gemini?.sessionKeyActive);
  const byokAllowed = Boolean(gemini?.byokAllowed);
  const starter = gemini?.starterAllowance;
  const sharedQuotaUnavailable = Boolean(gemini?.sharedQuotaUnavailable || starter?.globalExhausted);
  const starterExhausted = Boolean(starter?.userExhausted);
  const providerVerified = Boolean(gemini?.providerHealthVerified);

  const setupLabel = serverConfigured
    ? `App-managed key configured (${modelName})`
    : sessionKeyActive
      ? `Personal session key active (${modelName})`
      : byokAllowed
        ? `App-managed key not configured (${modelName})`
        : ai === 'simulation'
          ? 'Cloud chat unavailable in mock mode'
          : 'Cloud chat not configured';

  const verificationLabel = serverConfigured
    ? sharedQuotaUnavailable
      ? "DevFlow's shared Gemini quota is unavailable"
      : providerVerified
        ? 'Verified by live Gemini request'
        : 'Configured but unverified'
    : sessionKeyActive
      ? 'Personal key active (verifies on send)'
      : 'Not verified';

  const activeSourceLabel =
    gemini?.activeKeySource === 'session' || sessionKeyActive
      ? 'Your session key'
      : gemini?.activeKeySource === 'server'
        ? 'App-managed server key'
        : 'None';

  async function handleSaveSessionKey(event: FormEvent) {
    event.preventDefault();
    const trimmed = sessionKey.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setErrorMessage('');
    setStatusMessage('');
    try {
      await aiChatApi.saveSessionKey(trimmed);
      setSessionKey('');
      setShowKeyForm(false);
      setStatusMessage('Personal Gemini key stored in server session memory only.');
      refresh();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not store your session Gemini key.');
    } finally {
      setBusy(false);
    }
  }

  async function handleClearSessionKey() {
    if (busy) return;
    setBusy(true);
    setErrorMessage('');
    setStatusMessage('');
    try {
      await aiChatApi.clearSessionKey();
      setSessionKey('');
      setStatusMessage('Session Gemini key removed.');
      refresh();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not remove session Gemini key.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="connection-stack connection-divider">
      <h3>Gemini cloud chat</h3>
      <p>
        Server-mediated assistant powered by Google Gemini. Requests go through DevFlow&apos;s backend only;
        private repository content stays excluded unless you opt in on the chat page.
      </p>
      <dl>
        <div><dt>Gemini setup</dt><dd>{setupLabel}</dd></div>
        <div><dt>Provider check</dt><dd>{verificationLabel}</dd></div>
        <div>
          <dt>Active key source</dt>
          <dd>{activeSourceLabel}</dd>
        </div>
        {starter?.enabled && starter.perUserLimit > 0 && (
          <div>
            <dt>One-time starter allowance</dt>
            <dd>
              {starter.userExhausted
                ? `Your starter allowance is used up (0 of ${starter.perUserLimit} remaining)`
                : `${starter.remaining ?? 0} of ${starter.perUserLimit} remaining`}
            </dd>
          </div>
        )}
      </dl>

      {starter?.blockedReason && <p className="connection-note">{starter.blockedReason}</p>}
      {serverConfigured && starterExhausted && !sessionKeyActive && (
        <p className="connection-inline-warn" role="status">
          Your starter allowance is used up. Supply a personal Gemini key below to continue for this session.
        </p>
      )}
      {serverConfigured && sharedQuotaUnavailable && !starterExhausted && !sessionKeyActive && (
        <p className="connection-inline-warn" role="status">
          DevFlow&apos;s shared Gemini quota is unavailable. Supply a personal Gemini key below to continue for this session.
        </p>
      )}

      {statusMessage && <p className="connection-inline-status" role="status"><CheckCircle2 size={15} aria-hidden="true" />{statusMessage}</p>}
      {errorMessage && <p role="alert">{errorMessage}</p>}

      {byokAllowed && (
        <div className="connection-byok-box">
          {sessionKeyActive ? (
            <>
              <p className="connection-inline-status">
                <KeyRound size={15} aria-hidden="true" />
                Personal Gemini key active for this session
                {gemini?.sessionKeyExpiresAt
                  ? ` (expires ${new Date(gemini.sessionKeyExpiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`
                  : ''}
              </p>
              <p className="connection-note">
                Stored only in single-instance server memory for your current browser session (cleared on logout, removal, restart, or routing to another server instance). Google may apply usage charges to your personal key.
              </p>
              <div className="report-tools">
                <button type="button" className="connection-action" disabled={busy} onClick={handleClearSessionKey}>
                  <Trash2 size={15} />Remove session key
                </button>
              </div>
            </>
          ) : showKeyForm ? (
            <form className="connection-form" onSubmit={handleSaveSessionKey}>
              <p className="connection-note">
                <strong>Provider &amp; billing notice:</strong> Your key and AI chat messages are sent only from DevFlow&apos;s backend to the Google Gemini API.
                Google may apply usage charges directly to your personal API key. DevFlow never switches to your key silently, keeps it in single-instance server memory only, and clears it on logout, expiry, removal, or restart.
              </p>
              <label htmlFor="gemini-session-key-input">
                Personal Gemini API key (session only)
                <input
                  id="gemini-session-key-input"
                  name="gemini-session-key"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Paste your Gemini API key (e.g. AIza...)"
                  value={sessionKey}
                  onChange={e => setSessionKey(e.target.value)}
                  disabled={busy}
                />
              </label>
              <div className="report-tools">
                <button type="submit" className="report-btn primary" disabled={busy || sessionKey.trim().length < 20}>
                  {busy ? 'Saving…' : 'Use key for this session'}
                </button>
                <button type="button" className="connection-action" disabled={busy} onClick={() => { setShowKeyForm(false); setSessionKey(''); setErrorMessage(''); }}>
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <>
              <p className="connection-note">
                {starterExhausted
                  ? 'Your DevFlow starter allowance is used up. You can optionally use your own Google Gemini key for this session (Google may apply usage charges).'
                  : sharedQuotaUnavailable
                    ? "DevFlow's shared Gemini quota is currently unavailable. You can optionally use your own Google Gemini key for this session (Google may apply usage charges)."
                    : 'You can supply your own Google Gemini key for this session (Google may apply usage charges).'}
              </p>
              <button type="button" className="connection-action" onClick={() => { setShowKeyForm(true); setErrorMessage(''); }}>
                <KeyRound size={15} />Use my Gemini key for this session
              </button>
            </>
          )}
        </div>
      )}

      <div className="report-tools">
        <Link className="connection-action" to="/ai-chat">
          <Sparkles size={15} />Open AI chat <ArrowRight />
        </Link>
      </div>
    </div>
  );
}

function PayPalPanel({
  paypal,
  paypalSetup,
  preview,
  isAdmin,
  refresh,
}: {
  paypal: Connections['paypal'];
  paypalSetup?: PayPalSetupState;
  preview: ReturnType<typeof useInvoicePreview>['preview'];
  isAdmin: boolean;
  refresh: () => void;
}) {
  const [testing, setTesting] = useState(false);
  const [testNotice, setTestNotice] = useState('');
  const [testError, setTestError] = useState('');

  const fallbackLabel =
    paypal === 'sandbox' || paypal === 'configured'
      ? 'Configured but unverified'
      : 'Not configured';
  const statusLabel = paypalSetup?.label || fallbackLabel;
  const diagnostic = testError || paypalSetup?.diagnostic;
  const checklist = isAdmin ? paypalSetup?.adminChecklist : null;

  async function handleTestSandbox() {
    if (testing) return;
    setTesting(true);
    setTestNotice('');
    setTestError('');
    try {
      const result = await paypalSandboxApi.testConnection();
      setTestNotice(`Sandbox check passed: ${result.label}. Invoice sending stays disabled.`);
      refresh();
    } catch (err) {
      setTestError(err instanceof Error ? err.message : 'PayPal Sandbox verification failed.');
      refresh();
    } finally {
      setTesting(false);
    }
  }

  return (
    <>
      <div className="connection-stack">
        <h3>PayPal Sandbox setup</h3>
        <p className="connection-lock">
          <LockKeyhole size={15} aria-hidden="true" />{' '}
          {paypalSetup?.simulated
            ? 'Built-in PayPal Sandbox Simulator active across invoices & checkout'
            : 'Invoice sending disabled across every workspace state'}
        </p>
        <dl>
          <div><dt>Setup status</dt><dd>{paypalSetup?.simulated ? 'Sandbox Simulator Active' : statusLabel}</dd></div>
          {paypalSetup?.verifiedAt && (
            <div><dt>Last verified</dt><dd>{new Date(paypalSetup.verifiedAt).toLocaleString()}</dd></div>
          )}
          <div>
            <dt>Mode restriction</dt>
            <dd>{paypalSetup?.simulated ? 'Simulated Sandbox Checkout, Captures & Refunds' : 'Sandbox preview & verification only'}</dd>
          </div>
        </dl>
        {paypalSetup?.simulated && (
          <Link className="connection-action" to="/invoices">
            Open Sandbox Invoices &amp; Checkout <ArrowRight />
          </Link>
        )}

        {testNotice && (
          <p className="connection-inline-status" role="status">
            <CheckCircle2 size={15} aria-hidden="true" />{testNotice}
          </p>
        )}
        {diagnostic && (
          <p role="alert">{diagnostic}</p>
        )}

        {isAdmin ? (
          <div className="connection-byok-box">
            <div className="report-tools">
              <button
                type="button"
                className="report-btn primary"
                disabled={testing}
                onClick={handleTestSandbox}
              >
                <RefreshCw size={15} />
                {testing ? 'Testing Sandbox…' : 'Test Sandbox connection'}
              </button>
            </div>
            <p className="connection-note">
              Verifies Sandbox OAuth credentials only against <code>api-m.sandbox.paypal.com</code>. Live endpoints are refused, and no invoices or payouts are created.
            </p>
            {checklist && (
              <details className="connection-access" open={paypalSetup?.status !== 'verified'}>
                <summary>Admin Sandbox setup checklist</summary>
                <ol className="connection-note" style={{ margin: '8px 0 0', paddingLeft: '18px', display: 'grid', gap: '4px' }}>
                  <li>
                    Open the{' '}
                    <a href={checklist.portalUrl} target="_blank" rel="noreferrer">
                      PayPal Developer Sandbox Dashboard
                    </a>{' '}
                    and create or open a Sandbox REST app.
                  </li>
                  <li>
                    Add placeholders only on the server in <code>{checklist.envFiles[0]}</code> (checked first by the backend) or <code>{checklist.envFiles[1]}</code>:{' '}
                    <code>{checklist.variables.join(', ')}</code>. Keep <code>PAYPAL_BASE_URL={checklist.sandboxBaseUrl}</code>.
                  </li>
                  <li>
                    Restart DevFlow backend (<code>{checklist.restartCommand}</code>), then select <strong>Test Sandbox connection</strong> above.
                  </li>
                </ol>
              </details>
            )}
          </div>
        ) : (
          <p className="connection-note">
            Workspace admins configure server credentials in <code>backend/.env</code> and run Sandbox checks. Approved milestones still unlock read-only invoice previews below.
          </p>
        )}
      </div>

      <div className="connection-stack connection-divider">
        <h3>Invoice preview</h3>
        {preview ? (
          <div className="connection-stack">
            <p>Most recently updated eligible delivery</p>
            <strong>{preview.milestone}</strong>
            <p>{preview.project} · Revision {preview.revision}</p>
            <Link className="connection-action" to={preview.path}>Open read-only preview <ArrowRight /></Link>
          </div>
        ) : (
          <p>
            Only a delivery approved by the current project client can be previewed. A new submission needs its own approval.
          </p>
        )}
        <p>Opening a preview creates no payment and sends no invoice.</p>
        <Link className="connection-action" to="/projects">View projects <ArrowRight /></Link>
      </div>
    </>
  );
}

function Services({ data, refresh, approvalPending }: {
  data: Connections;
  refresh: () => void;
  approvalPending: boolean;
}) {
  const { github, paypal, paypalSetup, ai, gemini } = data;
  const { isDeveloper, isAdmin } = useAuth();
  const access = githubAccess(github, isDeveloper, approvalPending);
  const { preview, failed, retry } = useInvoicePreview();
  const device = useDeviceStatus();
  const project = new URLSearchParams(useLocation().search).get('project');
  const installReturnPath = project
    ? `/integrations?project=${encodeURIComponent(project)}`
    : '/integrations';
  const [selected, setSelected] = useState<ServiceId | null>(() => !project && matchMedia(compact).matches ? null : 'github');
  useEffect(() => {
    if (project && access.app) document.getElementById('connection-project')?.focus();
  }, [project, access.app]);
  useEffect(() => {
    const media = matchMedia(compact);
    const resize = () => { if (!media.matches) setSelected(active => active ?? 'github'); };
    media.addEventListener('change', resize);
    return () => media.removeEventListener('change', resize);
  }, []);

  function service(id: ServiceId, name: string, icon: ReactNode, status: ReactNode, action: ReactNode, body: ReactNode) {
    const active = selected === id;
    return (
      <section className={'connection-item connection-' + id} aria-label={name}>
        <div className="connection-summary">
          <button className="connection-select" aria-expanded={active} aria-controls={id + '-panel'}
            onClick={() => setSelected(active && matchMedia(compact).matches ? null : id)}>
            <span className="connection-icon" aria-hidden="true">{icon}</span>
            <strong>{name}</strong>
            <ChevronRight size={18} aria-hidden="true" />
          </button>
          <div className="connection-info">{status}{action}</div>
        </div>
        <div className="connection-panel" id={id + '-panel'} hidden={!active}
          onKeyDown={event => {
            if (event.key === 'Escape' && matchMedia(compact).matches) {
              setSelected(null);
              document.querySelector<HTMLButtonElement>('.connection-' + id + ' .connection-select')?.focus();
            }
          }}>
          {body}
        </div>
      </section>
    );
  }

  const provider = { configured: 'Provider configured', simulation: 'Simulation mode', disabled: 'Remote provider disabled' };
  const githubAction = !isDeveloper ? (
    <p>{access.guidance}</p>
  ) : access.canLink ? (
    <ConnectGitHub
      github={github}
      label="Link GitHub repository"
      returnPath={installReturnPath}
    />
  ) : (
    <p>{access.guidance}</p>
  );

  const paypalStatusLabel =
    paypalSetup?.label ||
    (paypal === 'sandbox' || paypal === 'configured' ? 'Configured but unverified' : 'Not configured');

  const previewAction = failed ? (
    <div role="alert"><p>Couldn’t check invoice previews.</p>
      <button className="connection-action" onClick={retry}><RefreshCw />Retry</button></div>
  ) : preview === undefined ? <p role="status">Checking approved deliveries…</p>
    : preview ? <>
      <p className="connection-target">{preview.project} · {preview.milestone}</p>
      <Link className="connection-action" to={preview.path}>Preview invoice <ArrowRight /></Link>
    </>
    : <p>Client approval of the latest revision unlocks a read-only preview.</p>;

  const paypalCardInfo = (
    <>
      <p>{paypalStatusLabel}</p>
      <strong className="connection-lock"><LockKeyhole size={15} /> Invoice sending disabled</strong>
    </>
  );

  const paypalCardAction = preview ? (
    previewAction
  ) : isAdmin ? (
    <button type="button" className="connection-action" onClick={() => setSelected('paypal')}>
      PayPal Sandbox setup <ArrowRight />
    </button>
  ) : previewAction;

  return (
    <div className="connections">
      <div className="report-subhead">
        <h2>Service connections</h2>
        <button className="report-btn" onClick={() => { refresh(); retry(); }}><RefreshCw size={15} />Refresh</button>
      </div>
      <div className="connection-grid">
        {service('github', 'GitHub', <GitHubLogo />,
          <p>{access.summary}</p>, githubAction,
          <GitHubControls github={github} access={access} refresh={refresh} approvalPending={approvalPending} />)}
        {service('paypal', 'PayPal', <PayPalLogo />,
          paypalCardInfo,
          paypalCardAction,
          <PayPalPanel
            paypal={paypal}
            paypalSetup={paypalSetup}
            preview={preview}
            isAdmin={isAdmin}
            refresh={refresh}
          />)}
        {service('ai', 'AI summaries', <Brain />,
          <>
            <p role="status">{device.state}</p>
            {gemini?.starterAllowance?.blockedReason && <p className="connection-target">Shared Gemini unavailable</p>}
            {gemini?.starterAllowance?.enabled && gemini.starterAllowance.perUserLimit > 0 && (
              <p className="connection-target">
                One-time allowance: {gemini.starterAllowance.remaining ?? 0}/{gemini.starterAllowance.perUserLimit}
              </p>
            )}
          </>,
          <div className="report-tools">
            <button className="connection-action" aria-disabled={device.busy} onClick={device.check}>
              Check this device <MonitorCheck />
            </button>
            <Link className="connection-action" to="/ai-chat">
              Gemini chat <ArrowRight />
            </Link>
          </div>,
          <>
            <h3>On-device summaries</h3>
            <p>Delivery notes can be summarized locally when your browser has a compatible model.</p>
            <p>Checking availability starts no download and sends no notes to a provider.</p>
            <dl>
              <div><dt>This browser</dt><dd>{device.state}</dd></div>
              <div><dt>Remote setup</dt><dd>{provider[ai]}</dd></div>
              <div><dt>Remote availability</dt><dd>{gemini?.providerHealthVerified ? 'Verified' : 'Unverified'}</dd></div>
            </dl>
            <GeminiCloudSection gemini={gemini} ai={ai} refresh={refresh} />
          </>)}
      </div>
    </div>
  );
}

function githubBannerText(search: string): { kind: 'error' | 'status'; text: string } | null {
  const params = new URLSearchParams(search);
  const error = params.get('github_error');
  if (error) {
    if (error === 'access_denied' || error === 'canceled') {
      return { kind: 'error', text: 'GitHub authorization was canceled. No credentials were saved.' };
    }
    if (
      error === 'session_mismatch' ||
      error === 'invalid_state' ||
      error === 'UNAUTHORIZED' ||
      error === 'GITHUB_APP_STATE_MISMATCH' ||
      error === 'GITHUB_APP_STATE_INVALID' ||
      error === 'GITHUB_APP_STATE_REUSED' ||
      error === 'GITHUB_APP_STATE_EXPIRED'
    ) {
      return { kind: 'error', text: 'GitHub authorization expired or did not match your signed-in session. Try again below.' };
    }
    if (error === 'github_account_in_use' || error === 'GITHUB_APP_INSTALLATION_CONFLICT') {
      return { kind: 'error', text: 'That GitHub App installation is already connected to a different DevFlow user. No changes were saved.' };
    }
    if (error === 'GITHUB_APP_ACCOUNT_MISMATCH' || error === 'GITHUB_APP_ACCOUNT_NOT_ALLOWED') {
      return { kind: 'error', text: 'That GitHub account is not permitted for this DevFlow installation.' };
    }
    if (error === 'GITHUB_APP_WRITE_PERMISSION_REJECTED') {
      return { kind: 'error', text: 'DevFlow requires read-only repository permissions. Remove write or admin permissions on GitHub and retry.' };
    }
    if (error === 'GITHUB_APP_SUSPENDED') {
      return { kind: 'error', text: 'This GitHub App installation is currently suspended on GitHub. Restore access and try again.' };
    }
    if (error === 'GITHUB_APP_INSTALL_PENDING_APPROVAL') {
      return { kind: 'status', text: 'Approval pending: Organization admin approval is required on GitHub before repository access becomes active.' };
    }
    if (error === 'github_not_configured' || error === 'GITHUB_NOT_CONFIGURED' || error === 'GITHUB_APP_NOT_CONFIGURED') {
      return { kind: 'error', text: 'GitHub App isn’t configured on this server yet.' };
    }
    if (error === 'GITHUB_APP_RESTRICTED') {
      return { kind: 'error', text: 'GitHub restricted this application. The application owner must contact GitHub Support before retrying.' };
    }
    return { kind: 'error', text: 'GitHub authorization did not finish. Check your saved access below.' };
  }
  const appState = params.get('github_app');
  if (appState === 'connected') {
    return { kind: 'status', text: 'GitHub repository access verified and saved (read-only).' };
  }
  if (appState === 'pending') {
    return { kind: 'status', text: 'Approval pending: Organization admin approval is required on GitHub before repository access becomes active.' };
  }
  return null;
}

export function IntegrationsPage() {
  const { isGuest } = useAuth();
  const { data, failed, retry } = useWorkspaceRead<Connections>('connections', validConnections);
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const approvalPending =
    params.get('github_app') === 'pending' ||
    params.get('github_error') === 'GITHUB_APP_INSTALL_PENDING_APPROVAL';
  const banner = githubBannerText(location.search);
  return (
    <ReportFrame title="Integrations" settings>
      {isGuest ? (
        <div className="report-message">
          <div><h2>Guest demo</h2><p>Sign in to see saved GitHub, PayPal and AI settings.</p></div>
          <Link className="report-btn" to="/login">Sign in</Link>
        </div>
      ) : <>
        {banner?.kind === 'error' && <p role="alert">{banner.text}</p>}
        {banner?.kind === 'status' && <p role="status">{banner.text}</p>}
        {data ? <Services data={data} refresh={retry} approvalPending={approvalPending} /> :
          <ReadState name="integrations" failed={failed} retry={retry} />}
      </>}
    </ReportFrame>
  );
}
