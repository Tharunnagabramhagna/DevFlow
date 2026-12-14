import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, matchPath, useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, ChevronDown, ChevronRight, Folder, Plus, RefreshCw } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { deliveryApi, Index, message, Project, RequestError, Screen } from './api';
import { Invoice, money, Review, Status } from './Review';
import './delivery.css';

export type Actions = {
  api: ReturnType<typeof deliveryApi>;
  run: (action: () => Promise<unknown>, confirmation: string, destination?: (id: string) => string) => void;
  busy: boolean;
};
const home = '/delivery';
const projectPath = (id: string) => home + '/' + id;
export function DeliveryWorkspace() {
  const { token, user, logout, isClient } = useAuth();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const params: { projectId?: string; milestoneId?: string } =
    matchPath('/delivery/:projectId?/:milestoneId?/:view?', pathname)?.params ||
    matchPath('/projects/:projectId/milestones/:milestoneId', pathname)?.params ||
    {};
  const { projectId = '', milestoneId = '' } = params;
  const preview = pathname.endsWith('/preview');
  const api = useMemo(() => deliveryApi(token || ''), [token]);
  const [screen, setScreen] = useState<Screen>();
  const [failure, setFailure] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  const live = useRef(true);
  const lock = useRef(false);
  const refresh = () => {
    setError('');
    setStale(false);
    setNotice('');
    setVersion((v) => v + 1);
  };
  useEffect(() => {
    live.current = true;
    const controller = new AbortController();
    setScreen(undefined);
    setFailure('');
    const timer = window.setTimeout(() => {
      controller.abort();
      setFailure('Loading timed out. Please retry.');
    }, 15000);
    api
      .load(projectId, milestoneId, preview, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setScreen(data);
      })
      .catch((err) => {
        if (live.current && !controller.signal.aborted) setFailure(message(err));
      })
      .finally(() => clearTimeout(timer));
    return () => {
      live.current = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [api, projectId, milestoneId, preview, version]);

  const run: Actions['run'] = async (action, confirmation, destination) => {
    if (lock.current || stale) return;
    lock.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await action();
      if (!live.current) return;
      if (destination) navigate(destination((result as { id: string }).id));
      else {
        setNotice(confirmation);
        setVersion((v) => v + 1);
      }
    } catch (err) {
      if (!live.current) return;
      setError(message(err));
      if (err instanceof RequestError && err.status === 409 && milestoneId) setStale(true);
      requestAnimationFrame(() => document.querySelector<HTMLElement>('.df-error')?.focus());
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const actions = { api, run, busy: busy || stale };
  return (
    <div className="df">
      <header className="df-nav">
        <div className="df-line">
          <Link to={home} className="df-brand">
            <img src="/devflow-symbol.jpg" alt="" width={30} height={30} />
            DevFlow
          </Link>
          <Link className="df-active" to={home}>
            Delivery
          </Link>
          <details className="df-menu">
            <summary>
              Workspace <ChevronDown size={14} />
            </summary>
            <nav>
              <Link to="/overview">Overview</Link>
              <Link to="/notifications">Notifications</Link>
              <Link to="/repository-projects">Repositories</Link>
              <Link to="/integrations">Integrations</Link>
              <Link to="/analytics">Analytics</Link>
              {isClient ? (
                <>
                  <Link to="/find-developers">Find developers</Link>
                  <Link to="/talent-pipeline">Talent pipeline</Link>
                </>
              ) : (
                <>
                  <Link to="/career-profile">Resume studio</Link>
                  <Link to="/opportunities">Opportunities</Link>
                  <Link to="/my-applications">Applications</Link>
                </>
              )}
              <Link to="/settings">Settings</Link>
              <button
                onClick={async () => {
                  await logout();
                  navigate('/login', { replace: true });
                }}
              >
                Sign out
              </button>
            </nav>
          </details>
          <div className="df-person">
            <b>{user?.name?.slice(0, 1)}</b>
            <span>
              {user?.name}
              <small>{isClient ? 'Client' : 'Developer'}</small>
            </span>
          </div>
        </div>
      </header>
      <main className="df-wrap">
        <div className="df-crumb">
          <Link to={home}>Projects</Link>
          {projectId && (
            <>
              <ChevronRight />
              <Link to={projectPath(projectId)}>
                {screen?.kind === 'project'
                  ? screen.data.title
                  : screen?.kind === 'delivery'
                    ? screen.data.project.title
                    : screen?.kind === 'preview'
                      ? screen.data.projectTitle
                      : 'Project'}
              </Link>
            </>
          )}
          {milestoneId && (
            <>
              <ChevronRight />
              <Link to={projectPath(projectId) + '/' + milestoneId}>Delivery review</Link>
            </>
          )}
          <button className="df-sync" aria-label="Refresh" title="Refresh" disabled={busy} onClick={refresh}>
            <RefreshCw />
          </button>
        </div>
        {notice && (
          <p className="df-success" role="status">
            {notice}
          </p>
        )}
        {(failure || error) && (
          <div role="alert" tabIndex={-1} className="df-error">
            {stale && <strong>Review out of date. </strong>}
            {failure || error} <button onClick={refresh}>{stale ? 'Reload latest' : 'Retry loading'}</button>
          </div>
        )}
        {busy && <p role="status">Saving changes…</p>}
        {!screen && !failure && <p role="status">Loading delivery workspace…</p>}
        {screen?.kind === 'index' && <Projects data={screen.data} {...actions} />}
        {screen?.kind === 'project' && <ProjectView project={screen.data} {...actions} />}
        {screen?.kind === 'delivery' && <Review data={screen.data} {...actions} />}
        {screen?.kind === 'preview' && <Invoice data={screen.data} />}
      </main>
    </div>
  );
}

function Projects({ data, api, run, busy }: Actions & { data: Index }) {
  const { isClient } = useAuth();
  const [creating, setCreating] = useState(false);
  return (
    <>
      <div className="df-heading">
        <div>
          <h1>Projects</h1>
          <p>
            {isClient
              ? 'Define milestones, review deliveries and preview invoices.'
              : 'Join a project, share evidence and submit your work.'}
          </p>
        </div>
        {isClient && !creating && (
          <button className="df-primary" onClick={() => setCreating(true)}>
            <Plus /> New project
          </button>
        )}
      </div>
      {creating && (
        <form
          className="df-panel df-form"
          onSubmit={(e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            run(
              () => api.createProject(String(form.get('title')), String(form.get('currency'))),
              '',
              projectPath,
            );
          }}
        >
          <h2>New project</h2>
          <label>
            Project name
            <input autoFocus required minLength={3} maxLength={100} name="title" />
          </label>
          <label>
            Currency
            <select name="currency">
              {['USD', 'EUR', 'INR', 'GBP', 'CAD', 'AUD', 'SGD', 'NZD', 'CHF'].map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          <div className="df-actions">
            <button className="df-primary" disabled={busy}>
              Create project
            </button>
            <button type="button" onClick={() => setCreating(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {data.invitations.map((i) => (
        <section key={i.id} className="df-panel df-row">
          <div>
            <h2>{i.project.title}</h2>
            <p>{i.invitedBy} invited you to collaborate.</p>
          </div>
          <button
            className="df-primary"
            disabled={busy}
            onClick={() =>
              run(
                () => api.join(i.id),
                '',
                () => projectPath(i.project.id),
              )
            }
          >
            Join project
          </button>
        </section>
      ))}
      <section className="df-panel df-list">
        {data.projects.map((p) => (
          <Link className="df-row" key={p.id} to={projectPath(p.id)}>
            <Folder />
            <strong>{p.title}</strong>
            <small>
              {p._count.members} members · {p._count.milestones} milestones
            </small>
            <ChevronRight />
          </Link>
        ))}
        {!data.projects.length && (
          <p className="df-empty">
            {isClient
              ? 'Create your first project to invite a developer.'
              : 'No projects yet. Invitations sent to your account appear here.'}
          </p>
        )}
      </section>
    </>
  );
}

function ProjectView({ project: p, api, run, busy }: Actions & { project: Project }) {
  const { user, isClient } = useAuth();
  const [form, setForm] = useState<'invite' | 'create' | null>(null);
  const owner = isClient && p.clientId === user?.id;
  const path = projectPath(p.id);
  return (
    <>
      <div className="df-heading">
        <div>
          <h1>{p.title}</h1>
          <p>
            {p.members.map((m) => m.user.name).join(' · ')} &nbsp; / &nbsp; {p.currency}
          </p>
        </div>
        {owner && (
          <div className="df-actions">
            {p.createdById === user?.id && (
              <button onClick={() => setForm('invite')}>Invite developer</button>
            )}
            <button className="df-primary" onClick={() => setForm('create')}>
              <Plus /> New milestone
            </button>
          </div>
        )}
      </div>
      {form === 'invite' && (
        <form
          key="invite"
          className="df-panel df-form"
          onSubmit={(e) => {
            e.preventDefault();
            const email = String(new FormData(e.currentTarget).get('email'));
            run(() => api.invite(p.id, email), 'Invitation saved. The developer can join from Projects.');
          }}
        >
          <label>
            Developer email
            <input autoFocus name="email" required type="email" />
          </label>
          <p>Use their DevFlow account email. Invitations appear in the workspace.</p>
          <div className="df-actions">
            <button className="df-primary" disabled={busy}>
              Send invitation
            </button>
            <button type="button" onClick={() => setForm(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {form === 'create' && (
        <form
          key="milestone"
          className="df-panel df-form"
          onSubmit={(e) => {
            e.preventDefault();
            const input = new FormData(e.currentTarget);
            run(
              () => api.create(p, input),
              '',
              (id) => path + '/' + id,
            );
          }}
        >
          <h2>New milestone</h2>
          <label>
            Milestone title
            <input autoFocus name="title" required minLength={3} maxLength={150} />
          </label>
          <label>
            Acceptance criteria
            <textarea required rows={4} name="requirements" placeholder="One requirement per line" />
          </label>
          <div className="df-fields">
            <label>
              Amount ({p.currency})
              <input required type="number" min="0.01" max="9999999999.99" step="0.01" name="amount" />
            </label>
            <label>
              Due date (optional)
              <input type="date" name="dueDate" />
            </label>
          </div>
          <div className="df-actions">
            <button disabled={busy} className="df-primary">
              Create milestone
            </button>
            <button type="button" onClick={() => setForm(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      <section className="df-panel df-list">
        <h2>Milestones</h2>
        {p.milestones.map((m, index) => (
          <Link key={m.id} className="df-row" to={path + '/' + m.id}>
            <span className="df-number">{String(index + 1).padStart(2, '0')}</span>
            <strong>
              {m.title}
              <small>{m.revisions[0] ? 'Revision ' + m.revisions[0].number : 'Awaiting submission'}</small>
            </strong>
            <Status status={m.status} />
            <span>{money(m)}</span>
            <ArrowRight />
          </Link>
        ))}
        {!p.milestones.length && (
          <p className="df-empty">
            {owner
              ? 'Add a milestone to agree on the scope and amount.'
              : 'Waiting for the client to define the first milestone.'}
          </p>
        )}
      </section>
    </>
  );
}
