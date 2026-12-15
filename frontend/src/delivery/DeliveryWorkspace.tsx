import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, matchPath, useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, ChevronRight, CircleAlert, CheckCircle2, ClipboardList, Folder, FolderKanban, Plus, RefreshCw, UsersRound } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useSidebar } from '@/contexts/SidebarContext';
import { MobileMenuTrigger } from '@/components/layout/Sidebar';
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
  const { token } = useAuth();
  const { openMobileSidebar } = useSidebar();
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
  const actionOrigin = useRef<HTMLElement | null>(null);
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
    actionOrigin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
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
  const projectTitle = screen?.kind === 'project' ? screen.data.title
    : screen?.kind === 'delivery' ? screen.data.project.title
    : screen?.kind === 'preview' ? screen.data.projectTitle : 'Project';
  return (
    <div className="df">
      <header className="df-nav">
        <nav className="df-crumb" aria-label="Breadcrumb" data-depth={preview ? "preview" : milestoneId ? "review" : undefined}>
          <MobileMenuTrigger onClick={openMobileSidebar} />
          <Link className="df-root-crumb" to={home} aria-current={!projectId ? "page" : undefined}>Projects</Link>
          {projectId && (
            <>
              <ChevronRight className="df-project-separator" aria-hidden="true" />
              <Link className="df-project-crumb" to={projectPath(projectId)} aria-current={!milestoneId ? "page" : undefined}>
                {projectTitle}
              </Link>
            </>
          )}
          {milestoneId && (
            <>
              <ChevronRight className="df-review-separator" aria-hidden="true" />
              <Link to={projectPath(projectId) + "/" + milestoneId} aria-current={!preview ? "page" : undefined}>
                Delivery review
              </Link>
            </>
          )}
          {preview && <><ChevronRight aria-hidden="true" /><span aria-current="page">Invoice preview</span></>}
          <button className="df-sync" aria-label="Refresh" title="Refresh" disabled={busy} onClick={refresh}>
            <RefreshCw />
          </button>
        </nav>
      </header>
      <main className="df-wrap" id="workspace-main" tabIndex={-1}>
        {notice && (
          <p className="df-success" role="status">
            {notice}
          </p>
        )}
        {(failure || error) && (
          <div role="alert" tabIndex={-1} className="df-error">
            <CircleAlert aria-hidden="true" />
            <div>
            {stale && <strong>Review out of date. </strong>}
            {failure || error}
            </div>
            {failure || stale ? (
              <button onClick={refresh}>{stale ? 'Reload latest' : 'Retry loading'}</button>
            ) : (
              <button onClick={() => {
                setError('');
                actionOrigin.current?.focus();
              }}>Back to form</button>
            )}
          </div>
        )}
        {busy && <p className="df-saving" role="status">Saving changes…</p>}
        {!screen && !failure && <div className="df-panel df-loading" role="status"><span />Loading delivery workspace…</div>}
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
      <div className="df-heading df-intro">
        <div>
          <span className="df-kicker"><FolderKanban aria-hidden="true" /> Workspace</span>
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
        <section key={i.id} className="df-panel df-row df-invite">
          <div>
            <span className="df-kicker">Project invitation</span>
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
      <section className="df-panel df-list df-project-list" aria-labelledby="project-list">
        <div className="df-list-header"><h2 id="project-list">All projects</h2><span className="df-count">{data.projects.length}</span></div>
        {data.projects.map((p) => (
          <Link className="df-row df-project-row" key={p.id} to={projectPath(p.id)}>
            <span className="df-icon-box"><Folder aria-hidden="true" /></span>
            <strong>{p.title}</strong>
            <span className="df-project-meta"><UsersRound aria-hidden="true" /> {p._count.members} {p._count.members === 1 ? "member" : "members"}</span>
            <span className="df-project-meta">{p._count.milestones} {p._count.milestones === 1 ? "milestone" : "milestones"}</span>
            <ChevronRight aria-hidden="true" />
          </Link>
        ))}
        {!data.projects.length && (
          <div className="df-empty">
            <span className="df-icon-box"><Folder aria-hidden="true" /></span>
            <strong>No projects yet</strong>
            <p>{isClient ? "Create a project to invite a developer." : "Invitations sent to your account appear here."}</p>
          </div>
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
      <div className="df-heading df-intro">
        <div>
          <span className="df-kicker"><FolderKanban aria-hidden="true" />{p.personal ? ' Personal project' : ' Project'}</span>
          <h1>{p.title}</h1>
          <p>{p.personal ? 'Personal project · Private planning' : `${p.members.map((m) => m.user.name).join(" · ")}  ·  ${p.currency}`}</p>
        </div>
        <div className="df-actions">
          <Link className="df-primary" to={'/milestones?project=' + encodeURIComponent(p.id)}>
            <ClipboardList aria-hidden="true" /> View milestones
          </Link>
          {owner && p.createdById === user?.id && (
            <button onClick={() => setForm('invite')}>Invite developer</button>
          )}
          {owner && (
            <button className="df-primary" onClick={() => setForm('create')}>
              <Plus /> New milestone
            </button>
          )}
        </div>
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
            <textarea required rows={4} name="requirements" aria-describedby="criteria-hint" />
          </label>
          <small id="criteria-hint">Enter one acceptance criterion per line.</small>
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
      <section className="df-panel df-list df-milestones" aria-labelledby="milestone-list">
        <div className="df-list-header"><h2 id="milestone-list">Milestones</h2><span className="df-count">{p.milestones.length}</span></div>
        {p.milestones.map((m) => (
          <Link key={m.id} className="df-row" to={p.personal ? '/milestones?project=' + p.id + '&milestone=' + m.id : path + '/' + m.id}>
            <span className="df-icon-box">
              {m.status === 'APPROVED' || m.status === 'PAID'
                ? <CheckCircle2 aria-hidden="true" />
                : <ClipboardList aria-hidden="true" />}
            </span>
            <strong>
              {m.title}
              <small>
                {p.personal ? 'Personal plan' : m.revisions[0]
                  ? `Revision ${m.revisions[0].number}`
                  : ['APPROVED', 'PAID', 'EVIDENCE_SUBMITTED'].includes(m.status)
                    ? 'Historical record'
                    : 'Awaiting submission'}
                {!p.personal && !isClient && ['PENDING', 'IN_PROGRESS', 'CHANGES_REQUESTED', 'REJECTED'].includes(m.status)
                  ? ' · Submit evidence'
                  : isClient && ['EVIDENCE_SUBMITTED', 'AI_VERIFIED', 'CLIENT_REVIEW'].includes(m.status)
                    ? ' · Ready for review'
                    : ''}
              </small>
            </strong>
            {p.personal ? <span className="df-pill">Planned</span> : <Status status={m.status} />}
            <span>{p.personal ? 'Planning' : money(m)}</span>
            <ArrowRight />
          </Link>
        ))}
        {!p.milestones.length && (
          <p className="df-empty">
            {owner
              ? 'Add a milestone to agree on the scope and amount.'
              : p.personal ? 'Open Milestones to plan your work.' : 'Waiting for the client to define the first milestone.'}
          </p>
        )}
      </section>
    </>
  );
}
