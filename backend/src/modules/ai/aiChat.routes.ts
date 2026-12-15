import { Router, Request, Response, NextFunction } from 'express';
import rateLimit from 'express-rate-limit';
import { env } from '../../config/env';
import { authenticate, requireNonGuest, assertVerifiedUser } from '../../middleware/auth';
import { validateTrustedOrigin } from '../../middleware/csrf';
import {
  AI_CHAT_RATE_MAX_REQUESTS,
  AI_CHAT_RATE_WINDOW_MS,
  AiChatRequestSchema,
  aiChatService,
  SessionGeminiKeySchema,
} from './aiChat.service';
import { AI_SESSION_KEY_COOKIE, AI_SESSION_KEY_TTL_MS } from './sessionKey.store';

export const aiChatRouter = Router();

const aiChatRateLimiter = rateLimit({
  windowMs: AI_CHAT_RATE_WINDOW_MS,
  max: AI_CHAT_RATE_MAX_REQUESTS,
  keyGenerator: (req: Request) => req.user?.id || req.ip || 'anonymous',
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: {
      code: 'AI_RATE_LIMITED',
      message: 'Too many AI chat requests. Please wait a minute before sending another message.',
      timestamp: new Date().toISOString(),
    },
  },
});

function getSessionKeyCookieOptions() {
  const isProd = env.NODE_ENV === 'production';
  return {
    httpOnly: true,
    secure: isProd || env.REFRESH_COOKIE_SAME_SITE === 'none',
    sameSite: 'lax' as const,
    path: '/api',
    maxAge: AI_SESSION_KEY_TTL_MS,
  };
}

aiChatRouter.use(authenticate, requireNonGuest);

// GET /api/ai/chat/status — Report Gemini configuration, model, limits, and active key source (never exposes keys)
aiChatRouter.get('/status', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = assertVerifiedUser(req);
    const { staleSessionCookie, ...status } = await aiChatService.getStatus(
      user.id,
      req.cookies?.[AI_SESSION_KEY_COOKIE]
    );
    if (staleSessionCookie) {
      res.clearCookie(AI_SESSION_KEY_COOKIE, {
        path: '/api',
        httpOnly: true,
        secure: env.NODE_ENV === 'production' || env.REFRESH_COOKIE_SAME_SITE === 'none',
        sameSite: 'lax',
      });
    }
    res.set('Cache-Control', 'private, no-store').status(200).json(status);
  } catch (err) {
    next(err);
  }
});

// GET /api/ai/chat/projects — List accessible projects for optional read-only context selection
aiChatRouter.get('/projects', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = assertVerifiedUser(req);
    const projects = await aiChatService.listAccessibleContextProjects(user);
    res.set('Cache-Control', 'private, no-store').status(200).json({ projects });
  } catch (err) {
    next(err);
  }
});

// POST /api/ai/chat/session-key — Store user's optional Gemini API key in short-lived server-side session memory only
aiChatRouter.post('/session-key', validateTrustedOrigin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = assertVerifiedUser(req);
    const { apiKey } = SessionGeminiKeySchema.parse(req.body || {});
    const { sessionId, expiresAt } = await aiChatService.saveSessionKey(user.id, apiKey);
    res.cookie(AI_SESSION_KEY_COOKIE, sessionId, getSessionKeyCookieOptions());
    res.set('Cache-Control', 'private, no-store').status(200).json({
      active: true,
      expiresAt: expiresAt.toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/ai/chat/session-key — Clear any in-memory session Gemini key for this user/cookie
aiChatRouter.delete('/session-key', validateTrustedOrigin, (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = assertVerifiedUser(req);
    const result = aiChatService.clearSessionKey(user.id, req.cookies?.[AI_SESSION_KEY_COOKIE]);
    res.clearCookie(AI_SESSION_KEY_COOKIE, {
      path: '/api',
      httpOnly: true,
      secure: env.NODE_ENV === 'production' || env.REFRESH_COOKIE_SAME_SITE === 'none',
      sameSite: 'lax',
    });
    res.set('Cache-Control', 'private, no-store').status(200).json(result);
  } catch (err) {
    next(err);
  }
});

// POST /api/ai/chat — Send read-only chat turn to Gemini from backend only
aiChatRouter.post('/', aiChatRateLimiter, async (req: Request, res: Response, next: NextFunction) => {
  const abortController = new AbortController();
  const handleClose = () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  };
  res.on('close', handleClose);

  try {
    const user = assertVerifiedUser(req);
    const dto = AiChatRequestSchema.parse(req.body || {});
    const result = await aiChatService.sendMessage(
      user,
      dto,
      req.cookies?.[AI_SESSION_KEY_COOKIE],
      abortController.signal
    );
    if (!res.writableEnded) {
      res.set('Cache-Control', 'private, no-store').status(200).json(result);
    }
  } catch (err) {
    if (!res.writableEnded) {
      next(err);
    }
  } finally {
    res.off('close', handleClose);
  }
});
