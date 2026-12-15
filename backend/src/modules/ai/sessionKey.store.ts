import { generateSecureToken } from '../../utils/crypto';

export const AI_SESSION_KEY_COOKIE = 'devflow_ai_session_key';
export const AI_SESSION_KEY_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const MAX_SESSION_KEY_ENTRIES = 500;

interface SessionKeyEntry {
  apiKey: string;
  userId: string;
  createdAt: number;
  expiresAt: number;
}

/**
 * Ephemeral in-memory store for optional user-supplied Gemini API keys.
 * Keys are never written to PostgreSQL, disk, browser storage, or logs, and are
 * strictly bound to the authenticated userId and an HttpOnly session cookie.
 */
class SessionGeminiKeyStore {
  private readonly store = new Map<string, SessionKeyEntry>();

  private pruneExpired(now = Date.now()): void {
    for (const [id, entry] of this.store.entries()) {
      if (entry.expiresAt <= now) {
        this.store.delete(id);
      }
    }
  }

  set(userId: string, apiKey: string, ttlMs = AI_SESSION_KEY_TTL_MS): { sessionId: string; expiresAt: Date } {
    const now = Date.now();
    this.pruneExpired(now);
    this.clearForUser(userId);

    if (this.store.size >= MAX_SESSION_KEY_ENTRIES) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey) {
        this.store.delete(oldestKey);
      }
    }

    const sessionId = generateSecureToken(32);
    const expiresAtMs = now + ttlMs;
    this.store.set(sessionId, {
      apiKey,
      userId,
      createdAt: now,
      expiresAt: expiresAtMs,
    });

    return {
      sessionId,
      expiresAt: new Date(expiresAtMs),
    };
  }

  getStatus(sessionId: string | undefined, userId: string): { active: boolean; expiresAt: string | null } {
    if (!sessionId || typeof sessionId !== 'string') {
      return { active: false, expiresAt: null };
    }
    const entry = this.store.get(sessionId);
    if (!entry) {
      return { active: false, expiresAt: null };
    }
    if (entry.expiresAt <= Date.now()) {
      this.store.delete(sessionId);
      return { active: false, expiresAt: null };
    }
    if (entry.userId !== userId) {
      return { active: false, expiresAt: null };
    }
    return {
      active: true,
      expiresAt: new Date(entry.expiresAt).toISOString(),
    };
  }

  resolve(sessionId: string | undefined, userId: string): string | null {
    if (!sessionId || typeof sessionId !== 'string') {
      return null;
    }
    const entry = this.store.get(sessionId);
    if (!entry) {
      return null;
    }
    if (entry.expiresAt <= Date.now()) {
      this.store.delete(sessionId);
      return null;
    }
    if (entry.userId !== userId) {
      return null;
    }
    return entry.apiKey;
  }

  clear(sessionId: string | undefined, userId?: string): boolean {
    if (!sessionId || typeof sessionId !== 'string') {
      return false;
    }
    const entry = this.store.get(sessionId);
    if (!entry) {
      return false;
    }
    if (userId && entry.userId !== userId) {
      return false;
    }
    return this.store.delete(sessionId);
  }

  clearForUser(userId: string): void {
    for (const [id, entry] of this.store.entries()) {
      if (entry.userId === userId) {
        this.store.delete(id);
      }
    }
  }

  clearAllForTests(): void {
    this.store.clear();
  }
}

export const sessionGeminiKeyStore = new SessionGeminiKeyStore();
