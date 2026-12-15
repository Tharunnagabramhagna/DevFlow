import { API_BASE_URL } from '@/config/api';

export type Amount = { paymentAmount: string; currency: string };
type Item = { id: string; title: string };
type Milestone = Item &
  Amount & { status: 'PENDING' | 'IN_PROGRESS' | 'EVIDENCE_SUBMITTED' | 'APPROVED' | 'REJECTED' | 'PAID' };
export type Member = { user: { id: string; name: string }; role: string };
export type Project = Item & {
  personal?: boolean;
  currency: string;
  clientId: string;
  createdById: string;
  members: Member[];
  milestones: (Milestone & { revisions: { number: number }[] })[];
};
export type Proof = Item & {
  uploadedById: string;
  type: string;
  textNote?: string;
  externalUrl?: string;
  fileName?: string;
  description?: string;
  githubCommitSha?: string;
  githubPrNumber?: number;
};
type Decision = {
  id: string;
  decision: 'APPROVED' | 'REJECTED';
  feedback?: string;
  createdAt: string;
  approvedBy: { name: string };
};
type Terms = Amount & { title: string; requirements: string[]; evidence: Proof[] };
export type Revision = Terms & {
  id: string;
  number: number;
  projectTitle: string;
  submittedAt: string;
  developerName: string;
  clientName: string;
  approval: Decision | null;
};
export type Delivery = Milestone &
  Terms & {
    project: Item & {
      clientId: string | null;
      leadDeveloperId?: string | null;
      budget?: string | number | null;
      githubRepoOwner?: string | null;
      githubRepoName?: string | null;
    };
    projectId: string;
    assignedDeveloperId?: string;
    revisions: Revision[];
  };
export type Preview = { projectId: string } & Amount &
  Pick<Revision, 'id' | 'number' | 'projectTitle' | 'title' | 'developerName' | 'clientName'> & {
    approval: Pick<Decision, 'id' | 'createdAt'>;
  };
export type Index = {
  projects: (Item & { _count: { milestones: number; members: number } })[];
  invitations: { id: string; project: Item; invitedBy: string }[];
};
export type Screen =
  | { kind: 'index'; data: Index }
  | { kind: 'project'; data: Project }
  | { kind: 'delivery'; data: Delivery }
  | { kind: 'preview'; data: Preview };

export class RequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
export function message(error: unknown) {
  return error instanceof RequestError
    ? error.message
    : 'Connection interrupted. Refresh to check the latest saved state.';
}

export function milestoneInput(form: FormData, project: Project) {
  return {
    title: String(form.get('title')).trim(),
    requirements: String(form.get('requirements'))
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean),
    paymentAmount: Number(form.get('amount')),
    currency: project.currency,
    orderIndex: project.milestones.length,
    dueDate: form.get('dueDate') || undefined,
  };
}

export function deliveryApi(token: string) {
  async function request<T>(
    path: string,
    body?: object,
    signal?: AbortSignal,
    method = body ? 'POST' : 'GET',
  ): Promise<T> {
    const res = await fetch(API_BASE_URL + path, {
      method,
      signal: signal || AbortSignal.timeout(15000),
      headers: { Authorization: 'Bearer ' + token, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    const payload = await res.json();
    if (!res.ok) {
      const error = payload.error;
      const detail = Array.isArray(error?.details) ? error.details[0]?.message : null;
      throw new RequestError(detail || error?.message || 'Request failed. Please retry.', res.status);
    }
    return payload;
  }
  return {
    async load(project: string, milestone: string, preview: boolean, signal: AbortSignal): Promise<Screen> {
      if (preview && milestone) {
        const data = await request<Preview>('/milestones/' + milestone + '/preview', undefined, signal);
        if (data.projectId !== project)
          throw new RequestError('This preview belongs to another project.', 409);
        return { kind: 'preview', data };
      }
      if (milestone) {
        const data = await request<Delivery>('/milestones/' + milestone, undefined, signal);
        if (data.projectId !== project)
          throw new RequestError('This milestone belongs to another project.', 409);
        return { kind: 'delivery', data };
      }
      if (project)
        return {
          kind: 'project',
          data: await request<Project>('/projects/' + project + '/delivery', undefined, signal),
        };
      const [projects, invitations] = await Promise.all([
        request<Index['projects']>('/projects/delivery', undefined, signal),
        request<Index['invitations']>('/invitations/me', undefined, signal),
      ]);
      return { kind: 'index', data: { projects, invitations } };
    },
    createProject: (title: string, currency: string) => request<Item>('/projects', { title, currency }),
    invite: (id: string, email: string) =>
      request('/projects/' + id + '/invitations', { email, role: 'MEMBER' }),
    join: (id: string) => request('/invitations/mine/' + id + '/accept', {}),
    create: (p: Project, form: FormData) =>
      request<Item>('/projects/' + p.id + '/milestones', milestoneInput(form, p)),
    save: (id: string, form: FormData) => {
      const type = form.get('type');
      const value = String(form.get('value')).trim();
      const field =
        type === 'URL' ? 'externalUrl' : type === 'GITHUB_COMMIT' ? 'githubCommitSha' : 'textNote';
      return request('/milestones/' + id + '/evidence', { type, title: form.get('title'), [field]: value });
    },
    remove: (id: string) => request('/evidence/' + id, undefined, undefined, 'DELETE'),
    submit: (d: Delivery) =>
      request('/milestones/' + d.id + '/submit', {
        previousRevision: d.revisions[0]?.number ?? 0,
        evidenceIds: d.evidence.map((e) => e.id),
      }),
    decide: (id: string, revisionId: string, decision: Decision['decision'], feedback: string) =>
      request('/milestones/' + id + '/review', { revisionId, decision, feedback }),
  };
}
