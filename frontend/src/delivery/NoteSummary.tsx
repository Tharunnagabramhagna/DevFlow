import { useState } from 'react';
import type { Proof } from './api';

type LocalSummarizer = {
  availability(): Promise<string>;
  create(): Promise<{ summarize(text: string): Promise<string>; destroy(): void }>;
};

// Use an already-installed browser model on explicit request only. No remote
// fallback, URL fetching, downloads, repository context or acceptance decisions.
export function NoteSummary({ item, number }: { item: Proof; number: number }) {
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState('');
  const [failed, setFailed] = useState(false);
  async function summarize() {
    setBusy(true);
    setFailed(false);
    try {
      const local = (window as Window & { Summarizer?: LocalSummarizer }).Summarizer;
      if (!local || (await local.availability()) !== 'available') throw new Error();
      const session = await local.create();
      try {
        const result = (await session.summarize(item.textNote || '')).trim();
        if (!result) throw new Error();
        setSummary(result);
      } finally {
        session.destroy();
      }
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div aria-live="polite">
      {summary ? (
        <div className="df-summary">
          <strong>
            AI summary · Revision {number} · {item.title}
          </strong>
          <p>{summary}</p>
          <small>Generated on this device. Check against the original note.</small>
        </div>
      ) : (
        <>
          {failed && <p>AI unavailable for revision {number}. Review this note manually.</p>}
          <button className="df-link" disabled={busy} onClick={summarize}>
            {busy ? 'Summarizing…' : failed ? 'Retry summary' : 'Summarize on device'}
          </button>
        </>
      )}
    </div>
  );
}
