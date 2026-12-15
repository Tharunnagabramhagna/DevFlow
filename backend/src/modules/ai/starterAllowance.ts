import { env } from '../../config/env';
import { prisma } from '../../config/database';
import { AppError } from '../../utils/errors';

export class StarterAccessError extends AppError {}

export const starterDisabled = 'Shared Gemini is off. Both the one-time per-user allowance and the global cap must be positive.';
export const counterUnavailable = 'Shared Gemini is unavailable because the usage counters could not be accessed.';

export function starterLimits() {
  const perUserLimit = env.AI_STARTER_ALLOWANCE_PER_USER;
  const globalLimit = env.AI_GLOBAL_STARTER_CAP;
  if (![perUserLimit, globalLimit].every(n => Number.isSafeInteger(n) && n > 0 && n <= 2147483647)) {
    return null;
  }
  return { perUserLimit, globalLimit };
}

export function starterBlocked(reason: string) {
  return new StarterAccessError(503, reason === starterDisabled ? 'AI_STARTER_DISABLED' : 'AI_COUNTER_UNAVAILABLE', reason);
}

// Every shared dispatch, including each structured agent attempt, needs both slots.
// Always lock the global row first. Throwing rolls back both updates together.
export async function reserveStarterSlot(userId: string | undefined): Promise<void> {
  const limits = starterLimits();
  if (!limits) throw starterBlocked(starterDisabled);
  if (!userId) throw new StarterAccessError(403, 'AI_ACCOUNT_REQUIRED', 'Shared Gemini requires an account.');

  try {
    await prisma.$transaction(async tx => {
      for (const [scope, limit] of [['global', limits.globalLimit], [`user:${userId}`, limits.perUserLimit]] as const) {
        await tx.$executeRaw`
          INSERT INTO "ai_usage_counters" ("scope", "usedCount", "updatedAt")
          VALUES (${scope}, 0, NOW()) ON CONFLICT ("scope") DO NOTHING
        `;
        const updated = await tx.$queryRaw<Array<{ usedCount: number }>>`
          UPDATE "ai_usage_counters"
          SET "usedCount" = "usedCount" + 1, "updatedAt" = NOW()
          WHERE "scope" = ${scope} AND "usedCount" < ${limit}
          RETURNING "usedCount"
        `;
        if (!updated.length) {
          throw scope === 'global'
            ? new StarterAccessError(429, 'AI_GLOBAL_CAP_EXCEEDED', 'The shared Gemini cap has been reached.')
            : new StarterAccessError(429, 'AI_STARTER_EXHAUSTED', 'Your one-time starter allowance is used up.');
        }
      }
    });
  } catch (error) {
    if (error instanceof StarterAccessError) throw error;
    throw starterBlocked(counterUnavailable);
  }
}

export async function releaseStarterSlot(userId: string): Promise<void> {
  await prisma.$transaction(async tx => {
    for (const scope of ['global', `user:${userId}`]) {
      await tx.$executeRaw`
        UPDATE "ai_usage_counters"
        SET "usedCount" = GREATEST(0, "usedCount" - 1), "updatedAt" = NOW()
        WHERE "scope" = ${scope}
      `;
    }
  }).catch(() => {
    // Failed refunds leave capacity consumed. Preserve the original request error.
  });
}
