import { useEffect, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { deliveryApi, RequestError } from '@/delivery/api';
import { useWorkspaceRead } from './ReportFrame';

type Candidate = {
  project: { id: string }; id: string; status: string; decision: string | null; revision: number | null;
};
type Destination = { path: string; project: string; milestone: string; revision: number };

function validRows(rows: Candidate[]) {
  return Array.isArray(rows) && rows.every(row => row.id && row.project?.id && row.status &&
    (row.revision === null || Number.isInteger(row.revision)) &&
    [null, 'APPROVED', 'REJECTED'].includes(row.decision));
}

// The report is newest update first. A decision alone cannot establish preview access:
// the current client, exact revision and project role are checked by the preview endpoint.
async function findPreview(rows: Candidate[], token: string, signal: AbortSignal): Promise<Destination | null> {
  const api = deliveryApi(token);
  for (const row of rows) {
    if (row.status !== 'APPROVED' || row.decision !== 'APPROVED' || !row.revision) continue;
    try {
      const screen = await api.load(row.project.id, row.id, true, signal);
      if (screen.kind !== 'preview' || screen.data.number !== row.revision || !screen.data.approval?.id) continue;
      return {
        path: '/delivery/' + row.project.id + '/' + row.id + '/preview',
        project: screen.data.projectTitle, milestone: screen.data.title, revision: screen.data.number,
      };
    } catch (error) {
      // Membership or approval may have changed since the report was loaded.
      if (error instanceof RequestError && [403, 404, 409].includes(error.status)) continue;
      throw error;
    }
  }
  return null;
}

export function useInvoicePreview() {
  const { token } = useAuth();
  const { data, failed, retry } = useWorkspaceRead<Candidate[]>('delivery', validRows);
  const [result, setResult] = useState<{ rows: Candidate[]; preview?: Destination | null }>();
  useEffect(() => {
    if (!data || !token) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 12000);
    let active = true;
    findPreview(data, token, controller.signal).then(preview => {
      if (active) setResult({ rows: data, preview });
    }).catch(() => {
      if (active) setResult({ rows: data });
    }).finally(() => clearTimeout(timer));
    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [data, token]);

  const current = result && result.rows === data ? result : undefined;
  return { preview: current?.preview, failed: failed || (!!current && current.preview === undefined), retry };
}
