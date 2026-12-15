import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, Bell, RefreshCw, Settings } from 'lucide-react';
import { API_BASE_URL } from '@/config/api';
import { useAuth } from '@/contexts/AuthContext';
import { useSidebar } from '@/contexts/SidebarContext';
import { MobileMenuTrigger } from '@/components/layout/Sidebar';
import './reports.css';

// Keep a failed read distinct from an empty result. Discard pending responses on account changes.
export function useWorkspaceRead<T>(path: string, validate: (value: T) => boolean) {
  const { token, isGuest } = useAuth();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ token: string; attempt: number; data?: T }>();
  useEffect(() => {
    if (!token || isGuest) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 12000);
    let active = true;
    fetch(API_BASE_URL + '/telemetry/' + path, {
      headers: { Authorization: 'Bearer ' + token }, credentials: 'include', signal: controller.signal, cache: 'no-store',
    }).then(async response => {
      if (!response.ok) throw new Error('Read failed');
      const data: T = await response.json();
      if (!validate(data)) throw new Error('Invalid response');
      if (active) setResult({ token, attempt, data });
    }).catch(() => {
      if (active) setResult({ token, attempt });
    }).finally(() => clearTimeout(timer));
    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [token, isGuest, path, attempt, validate]);
  const current = result?.token === token ? result : undefined;
  return {
    data: current?.data,
    failed: !isGuest && (!token || Boolean(current && current.attempt === attempt && !current.data)),
    retry: () => setAttempt(n => n + 1),
  };
}

export function ReportFrame({ title, children, settings }: {
  title: string; children: ReactNode; settings?: boolean;
}) {
  const { openMobileSidebar } = useSidebar();
  return (
    <div className="report-shell">
      <header className="report-head">
        <MobileMenuTrigger onClick={openMobileSidebar} />
        <h1>{title}</h1>
        {settings && <Link to="/settings" aria-label="Settings"><Settings size={18} /></Link>}
        <Link to="/notifications" aria-label="Notifications"><Bell size={18} /></Link>
      </header>
      <main aria-label={title}><div className="report-body">{children}</div></main>
    </div>
  );
}

export function ReadState({ name, failed, retry }: { name: string; failed: boolean; retry: () => void }) {
  return failed ? (
    <div className="report-message" role="alert">
      <AlertCircle aria-hidden="true" />
      <div><h2>Couldn’t load {name}</h2><p>Check your connection and try again.</p></div>
      <button className="report-btn" onClick={retry}><RefreshCw size={15} />Retry</button>
    </div>
  ) : <p role="status">Loading {name}…</p>;
}
