import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, ChevronRight, Download, FolderOpen, ListChecks } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { ReadState, ReportFrame, useWorkspaceRead } from './ReportFrame';

const statuses = {
  APPROVED: 'Approved', PAID: 'Paid', EVIDENCE_SUBMITTED: 'In review',
  REJECTED: 'Changes requested', IN_PROGRESS: 'In progress', PENDING: 'Pending',
};
type Status = keyof typeof statuses;
type Entry = {
  id: string; title: string; project: { id: string; title: string };
  createdAt: string; updatedAt: string; status: Status;
  revision: number | null; decision: 'APPROVED' | 'REJECTED' | null;
};

function validReport(rows: Entry[]) {
  return Array.isArray(rows) && rows.every(row =>
    row.id && row.title && row.project?.id && row.project.title &&
    Object.prototype.hasOwnProperty.call(statuses, row.status) && Number.isFinite(Date.parse(row.createdAt)) &&
    Number.isFinite(Date.parse(row.updatedAt)) && (row.revision === null || Number.isInteger(row.revision)) &&
    [null, 'APPROVED', 'REJECTED'].includes(row.decision)
  );
}

function exportMetrics(rows: Entry[]) {
  if (!rows.length) return;
  const records = [
    ['Project', 'Project ID', 'Milestone', 'Milestone ID', 'Status', 'Latest revision', 'Client decision', 'Created', 'Updated'],
    ...rows.map(row => [row.project.title, row.project.id, row.title, row.id, statuses[row.status],
      String(row.revision ?? ''), row.decision ? statuses[row.decision] : '', row.createdAt, row.updatedAt]),
  ];
  // Quote delimiters and neutralize formulas in user-entered titles.
  const cell = (text: string) => '"' + (/^[\s]*[=+@-]/.test(text) ? "'" : '') + text.replace(/"/g, '""') + '"';
  const csv = records.map(record => record.map(cell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const download = document.createElement('a');
  download.href = url;
  download.download = 'devflow-milestones.csv';
  download.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const date = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

function Breakdown({ entries }: { entries: Entry[] }) {
  const counts = (Object.keys(statuses) as Status[]).map(status => ({
    status, count: entries.filter(row => row.status === status).length,
  })).filter(group => group.count > 0);
  const decided = entries.filter(row => row.decision !== null);
  const approved = decided.filter(row => row.decision === 'APPROVED').length;
  return (
    <section className="report-progress" aria-label="Current milestone status" aria-live="polite">
      <div>
        <h2>Milestone progress</h2>
        <div className="report-bar" aria-hidden="true">
          {counts.map(({ status, count }) =>
            <span key={status} className={'report-' + status} style={{ flex: count }} />)}
        </div>
        <ul className="report-legend">
          {counts.map(({ status, count }) =>
            <li key={status}><i className={'report-' + status} />{statuses[status]} <strong>{count}</strong></li>)}
        </ul>
      </div>
      <div className="report-rate">
        <h3>Approval rate</h3>
        {decided.length ? <>
          <strong>{Math.round(100 * approved / decided.length)}%</strong>
          <p>{approved} of {decided.length} approved. Only decisions on the latest revision count.</p>
        </> : <p>Not enough data</p>}
      </div>
    </section>
  );
}

export function DevelopmentReport() {
  const { isGuest } = useAuth();
  const { data, failed, retry } = useWorkspaceRead<Entry[]>('delivery', validReport);
  const [project, setProject] = useState('');
  const [days, setDays] = useState('all');
  const projects = new Map(data?.map(row => [row.project.id, row.project.title]));
  const since = days === 'all' ? -Infinity : Date.now() - Number(days) * 86400000;
  const entries = data?.filter(row => (!project || row.project.id === project) && Date.parse(row.createdAt) >= since) ?? [];
  return (
    <ReportFrame title="Development Analytics">
      {isGuest || data?.length === 0 ? (
        <section className="report-message">
          <span className="report-symbol"><FolderOpen /></span>
          <div>
            <h2>{isGuest ? 'Guest demo' : 'No milestones yet'}</h2>
            <p>{isGuest ? 'Sign in to see your delivery report or explore the sample projects.'
              : 'Once a project has milestones, you can track progress and client feedback here.'}</p>
          </div>
          <Link className="report-btn primary" to="/projects">View projects <ArrowRight size={16} /></Link>
        </section>
      ) : !data ? <ReadState name="analytics" failed={failed} retry={retry} /> : <>
        <div className="report-toolbar">
          <label>Project
            <select value={project} onChange={event => setProject(event.target.value)}>
              <option value="">All projects</option>
              {Array.from(projects, ([id, title]) => <option key={id} value={id}>{title}</option>)}
            </select>
          </label>
          <label>Created
            <select value={days} onChange={event => setDays(event.target.value)}>
              <option value="all">All time</option>
              {[7, 30, 90].map(n => <option key={n} value={n}>Last {n} days</option>)}
            </select>
          </label>
          <button className="report-btn" disabled={!entries.length} onClick={() => exportMetrics(entries)}>
            <Download size={16} /> Export metrics
          </button>
        </div>
        {!entries.length ? (
          <section className="report-message" role="status">
            <ListChecks />
            <h2>No milestones created in this period</h2>
            <button className="report-btn" onClick={() => setDays('all')}>Show all time</button>
          </section>
        ) : <>
          <Breakdown entries={entries} />
          <section aria-labelledby="milestone-activity">
            <div className="report-subhead">
              <h2 id="milestone-activity">Milestones <span>({entries.length})</span></h2>
              <small>Active projects · Most recently updated first</small>
            </div>
            <div className="report-list">
              {entries.map(row => (
                <Link key={row.id} className="milestone-row" to={'/delivery/' + row.project.id + '/' + row.id}>
                  <div><strong>{row.title}</strong><p>{row.project.title}{row.revision && ' · Revision ' + row.revision}</p></div>
                  <span><i className={'report-' + row.status} />{statuses[row.status]}</span>
                  <time dateTime={row.updatedAt}>{date.format(new Date(row.updatedAt))}</time>
                  <ChevronRight size={17} aria-hidden="true" />
                </Link>
              ))}
            </div>
          </section>
        </>}
      </>}
    </ReportFrame>
  );
}
