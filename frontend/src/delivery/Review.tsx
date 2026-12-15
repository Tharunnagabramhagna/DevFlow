import { NoteSummary } from './NoteSummary';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Check,
  ClipboardList,
  Clock3,
  ReceiptText,
  FileText,
  GitCommitHorizontal,
  Link2,
  Paperclip,
  RotateCcw,
  Send,
  TriangleAlert,
} from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import type { Actions } from './DeliveryWorkspace';
import type { Amount, Delivery, Preview, Proof, Revision } from './api';

const labels: Record<string, string> = {
  PENDING: 'Awaiting evidence',
  IN_PROGRESS: 'In progress',
  EVIDENCE_SUBMITTED: 'In review',
  REJECTED: 'Changes requested',
  APPROVED: 'Approved',
  PAID: 'Paid',
};
export function Status({ status }: { status: string }) {
  return <span className={'df-pill df-' + status}>{labels[status] || status}</span>;
}
export function money(item: Amount) {
  return (
    item.currency +
    ' ' +
    Number(item.paymentAmount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  );
}
const date = (s: string) =>
  new Date(s).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

function EvidenceItem({ item, remove, number }: { item: Proof; number?: number; remove?: () => void }) {
  const Icon = item.githubCommitSha ? GitCommitHorizontal : item.externalUrl ? Link2 : FileText;
  return (
    <li className="df-proof">
      <Icon />
      <div>
        <strong>{item.title}</strong>
        {item.externalUrl && /^https?:\/\//i.test(item.externalUrl) && (
          <a href={item.externalUrl} target="_blank" rel="noopener noreferrer">
            {item.externalUrl}
          </a>
        )}
        {item.githubCommitSha && <code>{item.githubCommitSha}</code>}
        {item.githubPrNumber && <p>Pull request #{item.githubPrNumber}</p>}
        {item.fileName && <p>File · {item.fileName}</p>}
        {(item.textNote || item.description) && <p>{item.textNote || item.description}</p>}
        {number && item.textNote && <NoteSummary number={number} item={item} />}
        {remove && (
          <button className="df-link" onClick={remove}>
            Remove from draft
          </button>
        )}
      </div>
    </li>
  );
}

function Feedback({ revision: r }: { revision: Revision }) {
  const a = r.approval;
  if (!a) return null;
  return (
    <section className={'df-feedback df-' + a.decision}>
      <strong>
        {labels[a.decision]} · Revision {r.number}
      </strong>
      <small>
        {a.approvedBy.name} · {date(a.createdAt)}
      </small>
      {a.feedback && <p>{a.feedback}</p>}
    </section>
  );
}

function Draft({ data: d, api, run, busy }: Actions & { data: Delivery }) {
  const [type, setType] = useState('TEXT_NOTE');
  const number = (d.revisions[0]?.number || 0) + 1;
  return (
    <section className="df-panel df-block">
      <h2>Prepare revision {number}</h2>
      <form
        className="df-form"
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          run(() => api.save(d.id, form), 'Evidence saved to this draft.');
        }}
      >
        <div className="df-fields">
          <label>
            Evidence type
            <select name="type" value={type} onChange={(e) => setType(e.target.value)}>
              <option value="TEXT_NOTE">Delivery note</option>
              <option value="URL">Link or pull request</option>
              <option value="GITHUB_COMMIT">Git commit</option>
            </select>
          </label>
          <label>
            Evidence title
            <input name="title" minLength={3} maxLength={150} required />
          </label>
        </div>
        {type === 'TEXT_NOTE' ? (
          <label>
            Delivery note
            <textarea rows={2} name="value" required maxLength={10000} />
          </label>
        ) : type === 'URL' ? (
          <label>
            Evidence URL
            <input type="url" required name="value" placeholder="https://" />
          </label>
        ) : (
          <label>
            Commit SHA
            <input required pattern="[0-9a-fA-F]{7,40}" name="value" />
            {!d.project.githubRepoOwner && (
              <small>
                No repository linked to this project yet. Link an authorized repo in{' '}
                <Link to={'/integrations?project=' + encodeURIComponent(d.projectId)}>Integrations</Link> to sync commits automatically, or paste a commit SHA here.
              </small>
            )}
          </label>
        )}
        <div className="df-actions">
          <button disabled={busy}>
            <Paperclip />
            Save evidence
          </button>
          <span>Save each item before submitting.</span>
        </div>
      </form>
      <div className="df-footer">
        <p>
          The client will receive {d.evidence.length} saved {d.evidence.length === 1 ? 'item' : 'items'}.
        </p>
        <button
          className="df-primary"
          disabled={busy || !d.evidence.length}
          onClick={() => run(() => api.submit(d), 'Revision submitted for client review.')}
        >
          <Send /> Submit revision {number}
        </button>
      </div>
    </section>
  );
}

function Decide({ data, revision, api, run, busy }: Actions & { data: Delivery; revision: Revision }) {
  const [feedback, setFeedback] = useState('');
  return (
    <section className="df-panel df-block df-decision">
      <h2>Client decision</h2>
      <p>
        Review revision {revision.number} against each criterion. Approval locks this delivery and unlocks an
        internal preview.
      </p>
      <label>
        Feedback
        <textarea
          rows={2}
          value={feedback}
          maxLength={2000}
          aria-describedby="feedback-hint"
          onChange={(e) => setFeedback(e.target.value)}
          placeholder="Describe any changes needed, or leave an optional approval note."
        />
      </label>
      <div className="df-footer">
        <small id="feedback-hint">Changes require at least 5 characters of feedback.</small>
        <div className="df-actions">
          <button
            disabled={busy || feedback.trim().length < 5}
            onClick={() =>
              run(() => api.decide(data.id, revision.id, 'REJECTED', feedback), 'Changes requested.')
            }
          >
            <RotateCcw /> Request changes
          </button>
          <button
            className="df-primary"
            disabled={busy}
            onClick={() =>
              run(
                () => api.decide(data.id, revision.id, 'APPROVED', feedback),
                'Revision approved. No invoice was sent.',
              )
            }
          >
            <Check /> Approve revision {revision.number}
          </button>
        </div>
      </div>
    </section>
  );
}

export function Review(props: Actions & { data: Delivery }) {
  const { data: d, api, run, busy } = props;
  const { isClient, isDeveloper, user } = useAuth();
  const [selected, setSelected] = useState<string>();
  const isPersonal = d.project.clientId === null && !d.project.leadDeveloperId && (d.project.budget === null || d.project.budget === undefined);
  if (isPersonal) {
    return (
      <section className="df-panel df-block">
        <span className="df-kicker"><ClipboardList aria-hidden="true" /> Personal planning</span>
        <h1>{d.title}</h1>
        <p>Private planning milestone. Evidence submission, client approval, and invoice previews only apply to client projects.</p>
        <div className="df-actions">
          <Link className="df-primary" to={`/milestones?project=${encodeURIComponent(d.projectId)}&milestone=${encodeURIComponent(d.id)}`}>
            Open in Milestones <ArrowRight />
          </Link>
        </div>
      </section>
    );
  }
  const current = d.revisions[0];
  const editing =
    isDeveloper &&
    (!d.assignedDeveloperId || d.assignedDeveloperId === user?.id) &&
    ['PENDING', 'IN_PROGRESS', 'REJECTED'].includes(d.status);
  const revision = selected ? d.revisions.find((r) => r.id === selected) : editing ? undefined : current;
  const terms = revision || d;
  const viewingPast = !!selected && (editing || selected !== current?.id);
  const decision =
    isClient &&
    user?.id === d.project.clientId &&
    d.status === 'EVIDENCE_SUBMITTED' &&
    current &&
    !viewingPast;
  const approved = current?.approval?.decision === 'APPROVED' && d.status === 'APPROVED';
  const previous = revision ? d.revisions.find((r) => r.number === revision.number - 1) : current;
  return (
    <>
      <div className="df-heading df-review-title">
        <div>
          <span className="df-kicker"><ClipboardList aria-hidden="true" /> Delivery review</span>
          <h1>{terms.title}</h1>
          <div className="df-actions">
            <Status status={revision?.approval?.decision || d.status} />
            <span>
              {revision
                ? 'Revision ' +
                  revision.number +
                  ' · ' +
                  revision.developerName +
                  ' · ' +
                  date(revision.submittedAt)
                : ['APPROVED', 'PAID', 'EVIDENCE_SUBMITTED'].includes(d.status)
                  ? 'Historical record · No revision snapshot'
                  : 'Draft · Revision ' + ((current?.number || 0) + 1)}
            </span>
          </div>
        </div>
        <div className="df-price">
          <small>Agreed amount</small>
          <strong>{money(terms)}</strong>
        </div>
      </div>
      {!!current && (
        <div className="df-history" role="group" aria-label="Delivery history">
          <span className="df-history-label"><Clock3 aria-hidden="true" /> Revisions</span>
          {editing && (
            <button aria-pressed={!revision} onClick={() => setSelected(undefined)}>
              Current draft
            </button>
          )}
          {d.revisions.map((r) => (
            <button key={r.id} aria-pressed={revision?.id === r.id} onClick={() => setSelected(r.id)}>
              Revision {r.number}
              {r.id === current.id && !editing ? ' · Current' : ''}
            </button>
          ))}
        </div>
      )}
      {viewingPast && (
        <p className="df-info df-context">
          Read-only history.{' '}
          <button className="df-link" onClick={() => setSelected(undefined)}>
            Return to current delivery
          </button>
        </p>
      )}
      {revision?.approval ? <Feedback revision={revision} /> : previous && <Feedback revision={previous} />}
      <section className="df-panel df-compare">
        <div>
          <h2>
            <ClipboardList /> Acceptance criteria <span>{terms.requirements.length}</span>
          </h2>
          <ol>
            {terms.requirements.map((r, i) => (
              <li key={i}>
                <span className="df-number" aria-hidden="true">{i + 1}</span>
                {r}
              </li>
            ))}
          </ol>
        </div>
        <div>
          <h2>
            <Paperclip /> {revision ? 'Submitted evidence' : 'Saved evidence'}{' '}
            <span>{terms.evidence.length}</span>
          </h2>
          <ul>
            {terms.evidence.map((item) => (
              <EvidenceItem
                key={(revision?.id || 'draft') + item.id}
                number={revision?.number}
                item={item}
                remove={
                  !revision && editing && !busy && item.uploadedById === user?.id
                    ? () => run(() => api.remove(item.id), 'Evidence removed from draft.')
                    : undefined
                }
              />
            ))}
          </ul>
          {!terms.evidence.length && <p>No saved evidence yet.</p>}
        </div>
      </section>
      {revision && (
        <p className="df-info">
          <TriangleAlert /> Review evidence manually. Optional note summaries run on this device. Only the
          client can approve.
        </p>
      )}
      {!viewingPast &&
        (approved ? (
          <div className="df-panel df-row df-preview-ready">
            <div><h2><Check aria-hidden="true" /> Ready for internal preview</h2><p>Revision {current.number} was approved by the client.</p></div>
            <Link className="df-primary" to={'/delivery/' + d.projectId + '/' + d.id + '/preview'}>
              Preview invoice <ArrowRight />
            </Link>
          </div>
        ) : editing ? (
          <Draft {...props} />
        ) : decision ? (
          <Decide {...props} revision={current} />
        ) : (
          <p className="df-info">
            {d.status === 'EVIDENCE_SUBMITTED'
              ? current
                ? 'Waiting for the client’s decision.'
                : 'Legacy submission without a snapshot. Review is locked.'
              : d.status === 'APPROVED' || d.status === 'PAID'
                ? 'Historical record. No eligible revision for preview.'
                : 'Waiting for the developer to submit evidence.'}
          </p>
        ))}
    </>
  );
}

export function Invoice({ data: p }: { data: Preview }) {
  return (
    <article className="df-panel df-invoice">
      <div className="df-heading">
        <div>
          <span className="df-kicker"><ReceiptText aria-hidden="true" /> Internal document</span>
          <h1>Invoice preview</h1>
        </div>
        <span className="df-pill">Not sent</span>
      </div>
      <div className="df-fields">
        <div>
          <small>From</small>
          <h2>{p.developerName}</h2>
        </div>
        <div>
          <small>Bill to</small>
          <h2>{p.clientName}</h2>
        </div>
      </div>
      <div className="df-invoice-labels"><span>Deliverable</span><span>Amount</span></div>
      <div className="df-row">
        <div>
          <small>{p.projectTitle}</small>
          <strong>{p.title}</strong>
          <p>Revision {p.number}</p>
        </div>
        <strong>{money(p)}</strong>
      </div>
      <div className="df-total">
        <span>Total</span> <strong>{money(p)}</strong>
      </div>
      <section className="df-feedback df-APPROVED">
        <strong>
          <Check /> Approved by {p.clientName} · Revision {p.number}
        </strong>
        <small>
          {date(p.approval.createdAt)} · Approval {p.approval.id}
        </small>
      </section>
      <p>For internal review only. No invoice has been sent and no payment has been requested.</p>
    </article>
  );
}
