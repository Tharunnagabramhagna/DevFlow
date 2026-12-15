import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  Bot,
  KeyRound,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import {
  aiChatApi,
  AiChatRequestError,
  type AiChatContextProject,
  type AiChatMessagePayload,
  type AiChatStatus,
} from '@/services/api';
import { ReadState, ReportFrame } from './workspace/ReportFrame';
import './workspace/ai-chat.css';

interface ChatTurn extends AiChatMessagePayload {
  id: string;
  model?: string;
  keySource?: 'server' | 'session';
  latencyMs?: number;
  contextTitle?: string;
}

const STARTER_PROMPTS = [
  'Help me write clear acceptance criteria for a milestone delivery.',
  'What makes commit and pull request evidence ready for client review?',
  'Explain how DevFlow handles exact-revision approvals and read-only invoice previews.',
];

function formatErrorMessage(err: unknown, activeKeySource?: string): { code: string; message: string } {
  if (err instanceof AiChatRequestError) {
    if (err.code === 'AI_INVALID_KEY') {
      return {
        code: err.code,
        message: 'Gemini rejected the active API key. Update or remove your session key below or in Integrations.',
      };
    }
    if (err.code === 'AI_STARTER_EXHAUSTED') {
      return {
        code: err.code,
        message: 'Your starter allowance is used up. You can use your personal Gemini key for this session below.',
      };
    }
    if (err.code === 'AI_GLOBAL_CAP_EXCEEDED') {
      return {
        code: err.code,
        message: "DevFlow's shared Gemini quota is unavailable right now. You can use your personal Gemini key for this session below.",
      };
    }
    if (err.code === 'AI_QUOTA_EXCEEDED') {
      return {
        code: err.code,
        message:
          activeKeySource === 'session'
            ? 'Your personal Gemini API quota is unavailable or exhausted. Check billing or quota in Google AI Studio.'
            : "DevFlow's shared Gemini quota is unavailable right now. You can use your personal Gemini key for this session below.",
      };
    }
    if (err.code === 'AI_RATE_LIMITED') {
      return {
        code: err.code,
        message: 'Gemini temporary rate limit reached. Wait a moment and click Retry.',
      };
    }
    if (err.code === 'AI_NOT_CONFIGURED') {
      return {
        code: err.code,
        message: 'Gemini is not configured yet. You can supply a personal key for this session.',
      };
    }
    if (err.code === 'AI_TIMEOUT') {
      return {
        code: err.code,
        message: 'Gemini took too long to respond and the request timed out. Retry with a concise prompt.',
      };
    }
    return { code: err.code, message: err.message };
  }
  return {
    code: 'AI_PROVIDER_ERROR',
    message: err instanceof Error ? err.message : 'Unable to reach DevFlow AI service.',
  };
}

function AiChatWorkspace() {
  const [status, setStatus] = useState<AiChatStatus | null>(null);
  const [statusFailed, setStatusFailed] = useState(false);
  const [projects, setProjects] = useState<AiChatContextProject[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [includeMilestones, setIncludeMilestones] = useState(false);
  const [includeRepoSummary, setIncludeRepoSummary] = useState(false);

  const [messages, setMessages] = useState<ChatTurn[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [statusNotice, setStatusNotice] = useState('');
  const [errorState, setErrorState] = useState<{ code: string; message: string } | null>(null);
  const [showInlineByok, setShowInlineByok] = useState(false);
  const [sessionKeyInput, setSessionKeyInput] = useState('');
  const [savingSessionKey, setSavingSessionKey] = useState(false);
  const [sessionKeyError, setSessionKeyError] = useState('');

  const abortRef = useRef<AbortController | null>(null);
  const logRef = useRef<HTMLDivElement | null>(null);

  const loadWorkspace = useCallback(async () => {
    setStatusFailed(false);
    const controller = new AbortController();
    try {
      const [nextStatus, nextProjects] = await Promise.all([
        aiChatApi.getStatus(controller.signal),
        aiChatApi.getContextProjects(controller.signal).catch(() => [] as AiChatContextProject[]),
      ]);
      setStatus(nextStatus);
      setProjects(nextProjects);
    } catch {
      setStatusFailed(true);
    }
  }, []);

  useEffect(() => {
    void loadWorkspace();
    return () => {
      abortRef.current?.abort();
    };
  }, [loadWorkspace]);

  useEffect(() => {
    if (logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [messages, sending, errorState]);

  if (statusFailed) {
    return <ReadState name="AI chat" failed={true} retry={() => void loadWorkspace()} />;
  }

  if (!status) {
    return <ReadState name="AI chat" failed={false} retry={() => void loadWorkspace()} />;
  }

  const maxMessageChars = status.limits?.maxMessageChars || 4000;
  const maxHistoryMessages = status.limits?.maxHistoryMessages || 20;
  const selectedProject = projects.find(p => p.id === selectedProjectId) || null;
  const canChat = status.activeKeySource !== 'none';

  async function runRequest(history: ChatTurn[]) {
    if (!status || status.activeKeySource === 'none' || !history.length || history[history.length - 1].role !== 'user') return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setSending(true);
    setErrorState(null);
    setStatusNotice('');

    const trimmedHistory: AiChatMessagePayload[] = history
      .slice(-maxHistoryMessages)
      .map(m => ({ role: m.role, content: m.content }));

    try {
      const response = await aiChatApi.sendMessage(
        {
          keySource: status.activeKeySource,
          messages: trimmedHistory,
          ...(selectedProject
            ? {
                projectId: selectedProject.id,
                includeContext: {
                  milestones: includeMilestones,
                  repositorySummary: includeRepoSummary,
                },
              }
            : {}),
        },
        controller.signal
      );

      setMessages(prev => [
        ...prev,
        {
          id: `${Date.now()}-assistant`,
          role: 'assistant',
          content: response.reply,
          model: response.model,
          keySource: response.keySource,
          latencyMs: response.latencyMs,
          contextTitle: response.contextIncluded?.projectTitle,
        },
      ]);
      setStatus(prev => {
        if (!prev) return prev;
        const nextStarter = response.starterAllowance ?? prev.starterAllowance;
        const sharedUnavailable = Boolean(prev.sharedQuotaUnavailable || nextStarter?.globalExhausted);
        const userExhausted = Boolean(nextStarter?.userExhausted);
        const byokAllowed = Boolean(!nextStarter?.enabled || userExhausted || sharedUnavailable);
        const activeKeySource: 'server' | 'session' | 'none' =
          prev.sessionKeyActive
            ? 'session'
            : !byokAllowed
              ? 'server'
              : 'none';
        return {
          ...prev,
          providerHealthVerified: response.providerHealthVerified ?? prev.providerHealthVerified,
          starterAllowance: nextStarter,
          sharedQuotaUnavailable: sharedUnavailable,
          byokAllowed,
          activeKeySource,
        };
      });
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        setStatusNotice('Request canceled.');
        if (status.starterAllowance?.enabled) void loadWorkspace();
      } else {
        const formatted = formatErrorMessage(err, status?.activeKeySource);
        setErrorState(formatted);
        if (
          status.starterAllowance?.enabled ||
          formatted.code === 'AI_KEY_SOURCE_CHANGED' ||
          formatted.code === 'AI_STARTER_EXHAUSTED' ||
          formatted.code === 'AI_QUOTA_EXCEEDED' ||
          formatted.code === 'AI_GLOBAL_CAP_EXCEEDED'
        ) {
          void loadWorkspace();
        }
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setSending(false);
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || sending || !canChat) return;
    const nextHistory: ChatTurn[] = [
      ...messages,
      { id: `${Date.now()}-user`, role: 'user', content: trimmed },
    ];
    setMessages(nextHistory);
    setDraft('');
    void runRequest(nextHistory);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (draft.trim() && !sending && canChat) {
        const nextHistory: ChatTurn[] = [
          ...messages,
          { id: `${Date.now()}-user`, role: 'user', content: draft.trim() },
        ];
        setMessages(nextHistory);
        setDraft('');
        void runRequest(nextHistory);
      }
    }
  }

  function handleStop() {
    abortRef.current?.abort();
  }

  function handleRetry() {
    if (sending || !messages.length) return;
    if (messages[messages.length - 1].role !== 'user') return;
    void runRequest(messages);
  }

  function handleProjectChange(projectId: string) {
    setSelectedProjectId(projectId);
    if (!projectId) {
      setIncludeMilestones(false);
      setIncludeRepoSummary(false);
    }
  }

  async function handleSaveInlineSessionKey(event: FormEvent) {
    event.preventDefault();
    const trimmed = sessionKeyInput.trim();
    if (!trimmed || savingSessionKey) return;
    setSavingSessionKey(true);
    setSessionKeyError('');
    try {
      await aiChatApi.saveSessionKey(trimmed);
      setSessionKeyInput('');
      setShowInlineByok(false);
      setErrorState(null);
      setStatusNotice('Personal Gemini key saved for this session only.');
      await loadWorkspace();
    } catch (err) {
      setSessionKeyError(err instanceof Error ? err.message : 'Could not save session Gemini key.');
    } finally {
      setSavingSessionKey(false);
    }
  }

  async function handleClearInlineSessionKey() {
    if (savingSessionKey) return;
    setSavingSessionKey(true);
    setSessionKeyError('');
    try {
      await aiChatApi.clearSessionKey();
      setSessionKeyInput('');
      setStatusNotice('Session Gemini key removed.');
      await loadWorkspace();
    } catch (err) {
      setSessionKeyError(err instanceof Error ? err.message : 'Could not remove session Gemini key.');
    } finally {
      setSavingSessionKey(false);
    }
  }

  const starter = status.starterAllowance;
  const starterExhausted = Boolean(starter?.userExhausted);
  const sharedQuotaUnavailable = Boolean(status.sharedQuotaUnavailable || starter?.globalExhausted);
  const canRetry = canChat && !sending && Boolean(errorState) && messages.length > 0 && messages[messages.length - 1].role === 'user';

  return (
    <div className="ai-chat-shell">
      <aside className="ai-chat-sidebar" aria-label="AI configuration and context">
        <div className="ai-chat-status-box">
          <div className="ai-chat-status-head">
            <KeyRound size={16} aria-hidden="true" />
            <span>
              {status.activeKeySource === 'server'
                ? 'App-managed Gemini key'
                : status.activeKeySource === 'session'
                  ? 'Personal session key active'
                  : starterExhausted
                    ? 'Your starter allowance is used up'
                    : sharedQuotaUnavailable
                      ? "DevFlow's shared Gemini quota is unavailable"
                      : starter?.blockedReason ? 'Shared Gemini unavailable' : 'Gemini not configured'}
            </span>
          </div>
          <p className="ai-chat-muted">
            Model: <strong>{status.model}</strong> ·{' '}
            {status.providerHealthVerified
              ? 'Provider verified in live request'
              : 'Provider health unverified until live send'}
          </p>
          {starter?.blockedReason && <p className="ai-chat-muted">{starter.blockedReason}</p>}
          {starter?.enabled && starter.perUserLimit > 0 && (
            <p className="ai-chat-muted">
              One-time starter allowance:{' '}
              <strong>
                {starter.userExhausted
                  ? `0 of ${starter.perUserLimit} remaining`
                  : `${starter.remaining ?? 0} of ${starter.perUserLimit} remaining`}
              </strong>
            </p>
          )}
          {starter?.enabled && (
            <p className="ai-chat-muted">No automatic reset. Requests canceled or timed out after sending still count.</p>
          )}
          {status.activeKeySource === 'session' && status.sessionKeyExpiresAt && (
            <p className="ai-chat-muted">
              Session key expires {new Date(status.sessionKeyExpiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. Google may apply usage charges to your key.
            </p>
          )}
          {status.activeKeySource === 'session' && (
            <button
              type="button"
              className="connection-action"
              disabled={savingSessionKey}
              onClick={() => void handleClearInlineSessionKey()}
            >
              <Trash2 size={14} />Remove session key
            </button>
          )}
          {status.activeKeySource === 'none' && (
            <p className="ai-chat-muted">
              {status.byokAllowed
                ? 'Supply a temporary personal Gemini key for this session below, or manage settings in Integrations.'
                : 'Remote AI chat is disabled on this server.'}
            </p>
          )}
          {status.byokAllowed && !status.sessionKeyActive && !showInlineByok && (
            <button
              type="button"
              className="connection-action"
              onClick={() => { setShowInlineByok(true); setSessionKeyError(''); }}
            >
              <KeyRound size={14} />Use my Gemini key for this session
            </button>
          )}
          {status.byokAllowed && !status.sessionKeyActive && showInlineByok && (
            <form className="ai-chat-byok-form" onSubmit={e => void handleSaveInlineSessionKey(e)}>
              <p className="ai-chat-muted">
                Google may apply usage charges directly to your key. Kept in server session memory only until logout, removal, or restart.
              </p>
              <label htmlFor="ai-chat-session-key">
                Personal Gemini key (session only)
                <input
                  id="ai-chat-session-key"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Paste your Gemini API key"
                  value={sessionKeyInput}
                  onChange={e => setSessionKeyInput(e.target.value)}
                  disabled={savingSessionKey}
                />
              </label>
              {sessionKeyError && <p className="ai-chat-muted" role="alert">{sessionKeyError}</p>}
              <div className="ai-chat-actions">
                <button
                  type="submit"
                  className="report-btn primary"
                  disabled={savingSessionKey || sessionKeyInput.trim().length < 20}
                >
                  {savingSessionKey ? 'Saving…' : 'Use key for this session'}
                </button>
                <button
                  type="button"
                  className="report-btn"
                  disabled={savingSessionKey}
                  onClick={() => { setShowInlineByok(false); setSessionKeyInput(''); setSessionKeyError(''); }}
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
          <Link className="connection-action" to="/integrations">
            {status.activeKeySource === 'none' ? 'Set up in Integrations' : 'Manage in Integrations'} <ArrowRight size={15} />
          </Link>
        </div>

        <div className="ai-chat-safety-box">
          <div className="ai-chat-status-head">
            <ShieldCheck size={16} aria-hidden="true" />
            <span>Read-only boundaries</span>
          </div>
          <p className="ai-chat-muted">
            AI Chat cannot approve milestone deliveries, write to GitHub, run commands, or trigger PayPal invoices or payments.
            Private repository content is never sent by default.
          </p>
        </div>

        <div className="ai-chat-preview-box">
          <h2>Optional project context</h2>
          <label htmlFor="ai-chat-project">
            Project (verified access)
            <select
              id="ai-chat-project"
              value={selectedProjectId}
              onChange={e => handleProjectChange(e.target.value)}
              disabled={sending}
            >
              <option value="">None (messages only)</option>
              {projects.map(project => (
                <option key={project.id} value={project.id}>
                  {project.title} ({project.milestoneCount} {project.milestoneCount === 1 ? 'milestone' : 'milestones'})
                </option>
              ))}
            </select>
          </label>

          {selectedProject && (
            <>
              <label className="ai-chat-check">
                <input
                  type="checkbox"
                  checked={includeMilestones}
                  onChange={e => setIncludeMilestones(e.target.checked)}
                  disabled={sending}
                />
                <span>Include milestone titles &amp; approval status summary</span>
              </label>
              <label className="ai-chat-check">
                <input
                  type="checkbox"
                  checked={includeRepoSummary}
                  onChange={e => setIncludeRepoSummary(e.target.checked)}
                  disabled={sending || !selectedProject.hasRepository}
                />
                <span>
                  Include synced repository metadata
                  {!selectedProject.hasRepository ? ' (no linked repo)' : ''}
                </span>
              </label>
            </>
          )}

          <div>
            <strong>What will be sent:</strong>
            <ul className="ai-chat-preview-list">
              <li>Your conversation messages ({Math.min(messages.length + 1, maxHistoryMessages)} max turns)</li>
              {selectedProject ? (
                <>
                  <li>Project header for &ldquo;{selectedProject.title}&rdquo; ({selectedProject.status})</li>
                  <li>{includeMilestones ? 'Milestone titles & statuses' : 'Milestones excluded'}</li>
                  <li>
                    {includeRepoSummary && selectedProject.hasRepository
                      ? 'Sanitized repository/branch metadata (not source files)'
                      : 'Private repository content excluded'}
                  </li>
                </>
              ) : (
                <li>No DevFlow project, milestone, or repository data</li>
              )}
            </ul>
          </div>
        </div>
      </aside>

      <section className="ai-chat-main" aria-label="Gemini conversation">
        <div className="ai-chat-head">
          <div>
            <h2>DevFlow AI Assistant</h2>
            <p className="ai-chat-muted">
              Backend-only Gemini chat · Max {maxMessageChars} chars/message
            </p>
          </div>
          {messages.length > 0 && (
            <button
              type="button"
              className="report-btn"
              onClick={() => {
                if (sending) handleStop();
                setMessages([]);
                setErrorState(null);
                setStatusNotice('');
              }}
            >
              <Trash2 size={15} />Clear chat
            </button>
          )}
        </div>

        <div className="ai-chat-log" ref={logRef} role="log" aria-live="polite" aria-label="Chat messages">
          {messages.length === 0 ? (
            <div className="ai-chat-empty">
              <div className="ai-chat-status-head">
                <Sparkles size={17} aria-hidden="true" />
                <span>Start a read-only conversation</span>
              </div>
              <p className="ai-chat-muted">
                Ask for help drafting milestone acceptance criteria, reviewing delivery workflow rules, or organizing project updates.
                {!canChat && ' Add an active Gemini key first to send messages.'}
              </p>
              <div className="ai-chat-prompts">
                {STARTER_PROMPTS.map(prompt => (
                  <button
                    key={prompt}
                    type="button"
                    className="ai-chat-prompt-btn"
                    onClick={() => setDraft(prompt)}
                    disabled={sending}
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map(turn => (
              <article
                key={turn.id}
                className={`ai-chat-msg ${turn.role === 'user' ? 'ai-chat-msg-user' : 'ai-chat-msg-assistant'}`}
              >
                <div className="ai-chat-msg-meta">
                  <strong>{turn.role === 'user' ? 'You' : 'Gemini'}</strong>
                  {turn.model && <span>{turn.model}</span>}
                  {turn.keySource && (
                    <span>{turn.keySource === 'session' ? 'Session key' : 'Server key'}</span>
                  )}
                  {typeof turn.latencyMs === 'number' && <span>{turn.latencyMs} ms</span>}
                  {turn.contextTitle && <span>Context: {turn.contextTitle}</span>}
                </div>
                <p className="ai-chat-msg-body">{turn.content}</p>
              </article>
            ))
          )}

          {sending && (
            <div className="ai-chat-msg ai-chat-msg-assistant" role="status">
              <div className="ai-chat-msg-meta">
                <Bot size={14} aria-hidden="true" />
                <span>Waiting for Gemini backend response…</span>
              </div>
            </div>
          )}
        </div>

        {statusNotice && <p className="ai-chat-muted" role="status">{statusNotice}</p>}

        {errorState && (
          <div className="ai-chat-alert" role="alert">
            <div className="ai-chat-status-head">
              <AlertCircle size={16} aria-hidden="true" />
              <span>{errorState.message}</span>
            </div>
            <div className="ai-chat-actions">
              {canRetry && (
                <button type="button" className="report-btn" onClick={handleRetry}>
                  <RefreshCw size={15} />Retry
                </button>
              )}
              {status.byokAllowed && !status.sessionKeyActive && (
                <button
                  type="button"
                  className="report-btn"
                  onClick={() => { setShowInlineByok(true); setSessionKeyError(''); }}
                >
                  <KeyRound size={15} />Use my Gemini key for this session
                </button>
              )}
              {(errorState.code === 'AI_INVALID_KEY' ||
                errorState.code === 'AI_NOT_CONFIGURED' ||
                errorState.code === 'AI_STARTER_EXHAUSTED' ||
                errorState.code === 'AI_QUOTA_EXCEEDED' ||
                errorState.code === 'AI_GLOBAL_CAP_EXCEEDED') && (
                <Link className="report-btn" to="/integrations">
                  Open Integrations
                </Link>
              )}
            </div>
          </div>
        )}

        <form className="ai-chat-composer" onSubmit={handleSubmit}>
          <label htmlFor="ai-chat-input">Message Gemini</label>
          <textarea
            id="ai-chat-input"
            value={draft}
            onChange={e => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            maxLength={maxMessageChars}
            disabled={sending || !canChat}
            placeholder={
              canChat
                ? 'Ask a question… (Enter to send, Shift+Enter for new line)'
                : 'Gemini key required before sending messages (configure in Integrations)'
            }
          />
          <div className="ai-chat-composer-bar">
            <span className="ai-chat-muted">
              {draft.length} / {maxMessageChars} characters
            </span>
            <div className="ai-chat-actions">
              {sending && (
                <button type="button" className="report-btn" onClick={handleStop}>
                  <Square size={14} />Stop
                </button>
              )}
              <button
                type="submit"
                className="report-btn primary"
                disabled={sending || !canChat || !draft.trim()}
              >
                <Send size={15} />{sending ? 'Sending…' : 'Send'}
              </button>
            </div>
          </div>
        </form>
      </section>
    </div>
  );
}

export function AiChatPage() {
  const { isGuest } = useAuth();
  return (
    <ReportFrame title="AI Chat" settings>
      {isGuest ? (
        <div className="report-message">
          <div>
            <h2>Sign in required</h2>
            <p>AI Chat calls Gemini exclusively through the authenticated backend. Sign in with a DevFlow account to continue.</p>
          </div>
          <Link className="report-btn" to="/login">Sign in</Link>
        </div>
      ) : (
        <AiChatWorkspace />
      )}
    </ReportFrame>
  );
}
