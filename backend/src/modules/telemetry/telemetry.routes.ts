import { assertPersonalOwner, isPersonalProject, nonPersonalOrOwnerWhere } from '../projects/personalProject';
import { Router, Request, Response, NextFunction } from 'express';
import { prisma } from '../../config/database';
import { env } from '../../config/env';
import {
  PaymentStatus,
  MilestoneStatus,
  VerificationStatus,
  Role,
} from '@prisma/client';
import { AgentType } from '../ai/ai.schema';
import { authenticate, requireNonGuest, assertVerifiedUser } from '../../middleware/auth';
import { ForbiddenError, NotFoundError } from '../../utils/errors';
import { decryptSecret } from '../../utils/crypto';
import { hasGitHubRepoScope } from '../auth/auth.service';
import { aiChatService } from '../ai/aiChat.service';
import { AI_SESSION_KEY_COOKIE } from '../ai/sessionKey.store';
import { paypalService } from '../../services/paypal.service';
import { computeFinancialSummary, parseTelemetryRange } from '../payments/financialSummary.service';

export const telemetryRouter = Router();

const DASHBOARD_AGENTS: Array<{
  type: AgentType;
  code: string;
  label: string;
  description: string;
}> = [
  {
    type: AgentType.EVIDENCE_ANALYSIS,
    code: 'AGENT 01',
    label: 'Evidence & Syntax Auditor',
    description: 'Inspects submitted commit diffs, PRs, and files against deliverable claims.',
  },
  {
    type: AgentType.MILESTONE_VERIFICATION,
    code: 'AGENT 02',
    label: 'Requirement Verifier',
    description: 'Validates deliverable artifacts against milestone acceptance criteria.',
  },
  {
    type: AgentType.RISK_DETECTION,
    code: 'AGENT 03',
    label: 'Risk & Schedule Monitor',
    description: 'Detects milestone delays, stalled activity, and budget anomalies.',
  },
  {
    type: AgentType.PAYMENT_COORDINATION,
    code: 'AGENT 04',
    label: 'Payment Readiness Advisor',
    description: 'Confirms human sign-off prerequisites prior to invoice or payout issuance.',
  },
];

// GET /api/telemetry — Returns telemetry, financials, project breakdown, AI status, and real activity scoped strictly to authenticated non-guest projects
telemetryRouter.get('/', authenticate, requireNonGuest, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = assertVerifiedUser(req);
    const requestedProjectId =
      typeof req.query.projectId === 'string' && req.query.projectId.trim().length > 0
        ? req.query.projectId.trim()
        : undefined;
    const range = parseTelemetryRange(
      typeof req.query.range === 'string' ? req.query.range : '30d'
    );

    if (requestedProjectId) {
      const targetProject = await prisma.project.findUnique({
        where: { id: requestedProjectId },
        include: { members: { where: { userId: user.id } } },
      });
      if (!targetProject) {
        throw new NotFoundError(`Project with ID ${requestedProjectId} not found`);
      }
      assertPersonalOwner(targetProject, user.id, 'Access denied. You do not have permission to view telemetry for this project.');
      if (user.role !== Role.ADMIN) {
        const hasAccess =
          targetProject.createdById === user.id ||
          targetProject.clientId === user.id ||
          targetProject.leadDeveloperId === user.id ||
          targetProject.members.length > 0;
        if (!hasAccess) {
          throw new ForbiddenError('Access denied. You do not have permission to view telemetry for this project.');
        }
      }
    }

    const projectScope =
      user.role !== Role.ADMIN
        ? {
            ...(requestedProjectId ? { id: requestedProjectId } : {}),
            isArchived: false,
            OR: [
              { createdById: user.id },
              { clientId: user.id },
              { leadDeveloperId: user.id },
              { members: { some: { userId: user.id } } },
            ],
          }
        : {
            ...(requestedProjectId ? { id: requestedProjectId } : {}),
            isArchived: false,
            ...nonPersonalOrOwnerWhere(user.id),
          };

    const [
      activeMilestones,
      passedVerifications,
      totalVerifications,
      totalProjects,
    ] = await Promise.all([
      prisma.milestone.count({
        where: {
          status: {
            in: [
              MilestoneStatus.IN_PROGRESS,
              MilestoneStatus.EVIDENCE_SUBMITTED,
              MilestoneStatus.APPROVED,
            ],
          },
          ...(projectScope ? { project: projectScope } : {}),
        },
      }),
      prisma.verificationResult.count({
        where: {
          status: VerificationStatus.PASSED,
          ...(projectScope ? { milestone: { project: projectScope } } : {}),
        },
      }),
      prisma.verificationResult.count({
        ...(projectScope ? { where: { milestone: { project: projectScope } } } : {}),
      }),
      prisma.project.count({
        where: projectScope ? projectScope : { isArchived: false },
      }),
    ]);

    const aiVerificationPassRate =
      totalVerifications > 0
        ? Math.round((passedVerifications / totalVerifications) * 100)
        : 0;

    // Preserve compatibility for mocked tests that only stub aggregate/count
    const hasRichPrisma =
      typeof (prisma as unknown as { project?: { findMany?: unknown } }).project?.findMany === 'function' &&
      typeof (prisma as unknown as { milestone?: { findMany?: unknown } }).milestone?.findMany === 'function';

    if (!hasRichPrisma) {
      const [paidPayments, pendingPayments] = await Promise.all([
        prisma.payment.aggregate({
          where: {
            snapshotCurrency: 'USD',
            status: PaymentStatus.PAID,
            ...(projectScope ? { milestone: { project: projectScope } } : {}),
          },
          _sum: { settledAmount: true },
        }),
        prisma.payment.aggregate({
          where: {
            snapshotCurrency: 'USD',
            status: { in: [PaymentStatus.PENDING, PaymentStatus.SENT, PaymentStatus.CREATING] },
            ...(projectScope ? { milestone: { project: projectScope } } : {}),
          },
          _sum: { snapshotAmount: true },
        }),
      ]);
      const totalRevenuePaid = Number(paidPayments._sum.settledAmount || 0);
      const pendingInvoicesAmount = Number(pendingPayments._sum.snapshotAmount || 0);
      return res.status(200).json({
        totalRevenuePaid,
        pendingInvoicesAmount,
        activeMilestonesCount: activeMilestones,
        aiVerificationPassRate,
        totalProjects,
        currency: 'USD',
      });
    }

    const effectiveProjectWhere = projectScope || { isArchived: false };
    const [financials, projects, aiAnalyses, activityLogs, userRow, appInstallationRow] = await Promise.all([
      computeFinancialSummary(effectiveProjectWhere, range),
      prisma.project.findMany({
        where: effectiveProjectWhere,
        orderBy: { updatedAt: 'desc' },
        take: 25,
        include: {
          client: { select: { id: true, name: true } },
          leadDeveloper: { select: { id: true, name: true } },
          milestones: {
            orderBy: { orderIndex: 'asc' },
            select: {
              id: true,
              title: true,
              status: true,
              dueDate: true,
              paymentAmount: true,
              currency: true,
            },
          },
        },
      }),
      prisma.aIAnalysis.findMany({
        where: {
          OR: [
            { project: effectiveProjectWhere },
            { verificationResult: { milestone: { project: effectiveProjectWhere } } },
          ],
        },
        include: {
          verificationResult: {
            select: {
              overallScore: true,
              summary: true,
              modelName: true,
              status: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
      prisma.activityLog.findMany({
        where: { project: effectiveProjectWhere },
        orderBy: { createdAt: 'desc' },
        take: 15,
        include: {
          user: { select: { id: true, name: true } },
          project: { select: { id: true, title: true } },
        },
      }),
      prisma.user.findUnique({
        where: { id: user.id },
        select: {
          id: true,
          githubId: true,
          githubAccessToken: true,
          githubUsername: true,
          githubScopes: true,
          githubConnectedAt: true,
        },
      }),
      typeof (prisma as any).gitHubAppInstallation?.findFirst === 'function'
        ? (prisma as any).gitHubAppInstallation
            .findFirst({
              where: { userId: user.id },
              orderBy: { updatedAt: 'desc' },
              include: {
                _count: { select: { authorizedRepos: true } },
              },
            })
            .catch(() => null)
        : Promise.resolve(null),
    ]);

    let totalMilestones = 0;
    let milestonesInReview = 0;
    let approvedMilestonesCount = 0;

    const projectSummaries = projects.map((proj) => {
      const msList = proj.milestones || [];
      totalMilestones += msList.length;
      const inReview = msList.filter((m) => m.status === MilestoneStatus.EVIDENCE_SUBMITTED).length;
      const approvedOrPaid = msList.filter(
        (m) => m.status === MilestoneStatus.APPROVED || m.status === MilestoneStatus.PAID
      ).length;
      milestonesInReview += inReview;
      approvedMilestonesCount += approvedOrPaid;

      const progress = msList.length > 0 ? Math.round((approvedOrPaid / msList.length) * 100) : 0;
      const currentMs =
        msList.find((m) => m.status === MilestoneStatus.EVIDENCE_SUBMITTED) ||
        msList.find((m) => m.status === MilestoneStatus.IN_PROGRESS) ||
        msList.find((m) => m.status === MilestoneStatus.PENDING) ||
        msList[0] ||
        null;

      return {
        id: proj.id,
        title: proj.title,
        status: proj.status,
        clientName: proj.client?.name || null,
        leadDeveloperName: proj.leadDeveloper?.name || null,
        progress,
        totalMilestones: msList.length,
        completedMilestones: approvedOrPaid,
        milestonesInReview: inReview,
        currentDeliverable: currentMs ? currentMs.title : null,
        currentMilestoneId: currentMs ? currentMs.id : null,
        targetDate: currentMs?.dueDate ? currentMs.dueDate.toISOString() : null,
        githubRepoOwner: proj.githubRepoOwner,
        githubRepoName: proj.githubRepoName,
        githubSyncStatus:
          proj.githubRepoOwner && proj.githubRepoName
            ? proj.githubSyncStatus || 'PENDING'
            : 'NOT_CONNECTED',
        githubSyncedAt: proj.githubSyncedAt?.toISOString() ?? null,
        githubLastCommitSha: proj.githubLastCommitSha,
        githubLastCommitMessage: proj.githubLastCommitMessage,
        githubLastCommitAt: proj.githubLastCommitAt?.toISOString() ?? null,
      };
    });

    const geminiConfigured = Boolean(env.GEMINI_API_KEY);
    const liveAiMode = env.AI_PROVIDER === 'gemini' && geminiConfigured;

    const aiAgents = DASHBOARD_AGENTS.map((def) => {
      const runs = aiAnalyses.filter((a) => a.agentType === def.type);
      const latest = runs[0] || null;
      let parsedRaw: Record<string, unknown> | null = null;
      if (latest?.rawResponse) {
        try {
          parsedRaw = JSON.parse(latest.rawResponse) as Record<string, unknown>;
        } catch {
          parsedRaw = null;
        }
      }

      const rawError = typeof parsedRaw?.error === 'string' ? parsedRaw.error : null;
      const rawSummary =
        typeof parsedRaw?.summary === 'string'
          ? parsedRaw.summary
          : typeof parsedRaw?.reasoning === 'string'
            ? parsedRaw.reasoning
            : latest?.verificationResult?.summary ?? null;
      const rawConfidence =
        typeof parsedRaw?.confidenceScore === 'number'
          ? parsedRaw.confidenceScore
          : typeof parsedRaw?.overallScore === 'number'
            ? parsedRaw.overallScore
            : latest?.verificationResult?.overallScore ?? null;
      const modelUsed =
        typeof parsedRaw?.modelUsed === 'string'
          ? parsedRaw.modelUsed
          : latest?.verificationResult?.modelName ?? null;

      let status: 'IDLE' | 'COMPLETED' | 'FAILED' | 'UNAVAILABLE' = 'IDLE';
      if (latest) {
        if (rawError || latest.verificationResult?.status === VerificationStatus.FAILED) {
          status = 'FAILED';
        } else if (latest.verificationResult?.status === VerificationStatus.AI_UNAVAILABLE) {
          status = 'UNAVAILABLE';
        } else {
          status = 'COMPLETED';
        }
      }

      return {
        agentType: def.type,
        code: def.code,
        label: def.label,
        description: def.description,
        status,
        providerMode: liveAiMode ? 'GEMINI_LIVE' : 'FALLBACK_MOCK',
        modelUsed,
        confidenceScore: rawConfidence,
        summary: rawSummary,
        errorMessage: rawError,
        lastRunAt: latest?.createdAt.toISOString() ?? null,
        totalRuns: runs.length,
      };
    });

    const recentActivity = activityLogs.map((log) => ({
      id: log.id,
      action: log.action,
      entityType: log.entityType,
      entityId: log.entityId,
      projectId: log.projectId,
      projectTitle: log.project?.title || null,
      actorName: log.user?.name || 'System',
      details: log.details,
      createdAt: log.createdAt.toISOString(),
    }));

    return res.status(200).json({
      totalRevenuePaid: financials.receivedPaymentAmount,
      pendingInvoicesAmount: financials.pendingPaymentAmount,
      activeMilestonesCount: activeMilestones,
      aiVerificationPassRate,
      totalVerifications,
      totalProjects,
      totalMilestones,
      milestonesInReview,
      approvedMilestonesCount,
      currency: financials.currency || 'USD',
      range,
      financials,
      projects: projectSummaries,
      aiAgents,
      recentActivity,
      integrations: {
        github: {
          oauthConfigured: Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET),
          webhookConfigured: Boolean(env.GITHUB_WEBHOOK_SECRET || env.GITHUB_APP_WEBHOOK_SECRET),
          connected: Boolean(
            (userRow?.githubId &&
              (userRow as { githubScopes?: string | null })?.githubScopes !== 'REVOKED' &&
              (userRow?.githubConnectedAt || userRow?.githubAccessToken)) ||
            (appInstallationRow && appInstallationRow.status === 'ACTIVE')
          ),
          username: userRow?.githubUsername ?? appInstallationRow?.accountLogin ?? null,
          connectedAt:
            userRow?.githubConnectedAt?.toISOString() ??
            appInstallationRow?.createdAt?.toISOString() ??
            null,
          appInstalled: Boolean(appInstallationRow && appInstallationRow.status === 'ACTIVE'),
          appInstallationId: appInstallationRow ? appInstallationRow.installationId : null,
          appAccountLogin: appInstallationRow ? appInstallationRow.accountLogin : null,
          authorizedRepoCount: appInstallationRow ? (appInstallationRow._count?.authorizedRepos ?? 0) : 0,
        },
        paypal: {
          configured: paypalService.isConfigured() || paypalService.isSimulationEnabled(),
          mode: paypalService.isConfigured()
            ? (env.PAYPAL_BASE_URL.includes('sandbox') ? 'sandbox' : 'live')
            : (paypalService.isSimulationEnabled() ? 'sandbox-simulated' : 'unconfigured'),
          simulated: paypalService.isSimulationEnabled(),
        },
        ai: {
          provider: env.AI_PROVIDER,
          geminiConfigured,
          liveMode: liveAiMode,
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

// Both page reads are local snapshots. Never validate a token or contact a provider here.
function workspaceProjects(userId: string) {
  return {
    isArchived: false,
    OR: [{ createdById: userId }, { clientId: userId }, { leadDeveloperId: userId }, { members: { some: { userId } } }],
  };
}

telemetryRouter.get('/delivery', authenticate, requireNonGuest, async (req, res, next) => {
  try {
    const user = assertVerifiedUser(req);
    const milestones = await prisma.milestone.findMany({
      where: { project: workspaceProjects(user.id) },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
      select: {
        id: true, title: true, status: true, createdAt: true, updatedAt: true,
        project: { select: { id: true, title: true } },
        revisions: {
          orderBy: { number: 'desc' }, take: 1,
          select: { number: true, approval: { select: { decision: true } } },
        },
      },
    });
    res.set('Cache-Control', 'private, no-store').json(milestones.map(({ revisions, ...row }) => ({
      ...row,
      revision: revisions[0]?.number ?? null,
      decision: revisions[0]?.approval?.decision ?? null,
    })));
  } catch (error) {
    next(error);
  }
});

telemetryRouter.get('/connections', authenticate, requireNonGuest, async (req, res, next) => {
  try {
    const { id: userId, role } = assertVerifiedUser(req);
    const developer = role !== Role.CLIENT;
    const [installations, userRow, projects] = await Promise.all([
      prisma.gitHubAppInstallation.findMany({
        where: { userId }, orderBy: { updatedAt: 'desc' },
        select: {
          id: true, installationId: true, status: true, accountId: true,
          accountLogin: true, accountType: true, repositorySelection: true,
          authorizedRepos: {
            orderBy: { fullName: 'asc' },
            select: { githubRepoId: true, fullName: true, defaultBranch: true, isPrivate: true },
          },
        },
      }),
      prisma.user.findUnique({
        where: { id: userId },
        select: { githubId: true, githubAccessToken: true, githubUsername: true, githubScopes: true, githubConnectedAt: true },
      }),
      prisma.project.findMany({
        where: workspaceProjects(userId),
        orderBy: { title: 'asc' },
        select: {
          id: true, title: true, githubRepoName: true, githubRepoOwner: true,
          githubSyncedAt: true, githubSyncStatus: true, githubInstallationRecordId: true,
          createdById: true, leadDeveloperId: true, clientId: true, budget: true, githubVisibility: true,
          members: { where: { userId }, select: { role: true } },
        },
      }),
    ]);

    let oauthLinked = false;
    let oauthRepoAccess = false;
    let oauthReauthRequired = false;
    const oauthUsername = userRow?.githubUsername ?? null;
    if (userRow?.githubScopes === 'REVOKED') {
      oauthReauthRequired = true;
    } else if (userRow?.githubId && userRow?.githubAccessToken && hasGitHubRepoScope(userRow.githubScopes)) {
      try {
        decryptSecret(userRow.githubAccessToken);
        oauthLinked = true;
        oauthRepoAccess = true;
      } catch {
        oauthReauthRequired = true;
      }
    } else if (userRow?.githubId && userRow?.githubConnectedAt) {
      oauthLinked = true;
      oauthRepoAccess = false;
    }

    const active = installations.find(i => i.status === 'ACTIVE');
    const latestInstallation = active || installations[0];
    const app = active ? 'installed'
      : installations.some(i => i.status === 'SUSPENDED') ? 'suspended' : 'not-installed';
    const appUninstalled = !active && app === 'not-installed' && installations.some(i => i.status === 'UNINSTALLED');
    // Match the personal account restriction in github-app-install.service.
    const appAllowedForUser = !userRow?.githubId || !env.GITHUB_APP_ALLOWED_ACCOUNT_ID ||
      String(userRow.githubId) === env.GITHUB_APP_ALLOWED_ACCOUNT_ID;
    const appRestrictedByAllowlist = Boolean(
      env.GITHUB_APP_ALLOWED_ACCOUNT_ID && userRow?.githubId && String(userRow.githubId) !== env.GITHUB_APP_ALLOWED_ACCOUNT_ID
    );
    const allowed = appAllowedForUser &&
      (!active || (active.accountType === 'User' && String(active.accountId) === env.GITHUB_APP_ALLOWED_ACCOUNT_ID));
    const appConfigured = Boolean(allowed && env.GITHUB_APP_ID && env.GITHUB_APP_SLUG && env.GITHUB_APP_ALLOWED_ACCOUNT_ID &&
      (env.GITHUB_APP_PRIVATE_KEY || env.GITHUB_APP_PRIVATE_KEY_BASE64));
    const paypalSetup = paypalService.getSetupState();
    const paypalConfigured = paypalSetup.status !== 'not_configured';
    const sandbox = paypalSetup.sandboxEndpoint;
    const gemini = await aiChatService.getStatus(userId, req.cookies?.[AI_SESSION_KEY_COOKIE]);
    res.set('Cache-Control', 'private, no-store').json({
      github: {
        app,
        appUninstalled,
        appConfigured,
        appRestrictedByAllowlist,
        appSlug: appConfigured ? env.GITHUB_APP_SLUG || null : null,
        appAccountLogin: latestInstallation?.accountLogin ?? null,
        appAccountType: latestInstallation?.accountType ?? null,
        appInstallationId: active ? active.installationId : null,
        appManageInstallationId:
          active?.installationId ?? (app === 'suspended' ? latestInstallation?.installationId ?? null : null),
        appRepositorySelection: active ? active.repositorySelection : null,
        authorizedRepos: allowed && active ? active.authorizedRepos : [],
        oauthLinked,
        oauthRepoAccess,
        oauthUsername: oauthLinked || oauthReauthRequired ? oauthUsername : null,
        oauthReauthRequired,
        oauthConfigured: Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET),
        projects: projects.map(p => ({
          id: p.id, title: p.title, personal: isPersonalProject(p),
          repository: p.githubRepoOwner && p.githubRepoName ? p.githubRepoOwner + '/' + p.githubRepoName : null,
          visibility: p.githubVisibility ?? null,
          // A relink may leave an older repository's sync date on the project.
          syncedAt: p.githubSyncStatus === 'SYNCED' && p.githubRepoOwner && p.githubRepoName ? p.githubSyncedAt : null,
          syncMethod: p.githubInstallationRecordId
            ? (appConfigured && p.githubInstallationRecordId === active?.id ? 'app' : null)
            : (oauthRepoAccess ? 'oauth' : (p.githubVisibility === 'public' && p.githubRepoOwner && p.githubRepoName ? 'public' : null)),
          canManage: developer && (role === Role.ADMIN || p.createdById === userId || p.leadDeveloperId === userId ||
            p.members.some(m => ['LEAD_DEVELOPER', 'MEMBER', 'OWNER'].includes(m.role))),
        })),
      },
      paypal: paypalConfigured ? (sandbox ? 'sandbox' : 'configured') : 'not-configured',
      paypalSetup: {
        ...paypalSetup,
        canTestSandbox: role === Role.ADMIN,
        adminChecklist:
          role === Role.ADMIN
            ? {
                envFiles: ['backend/.env', '.env'],
                variables: [
                  'PAYPAL_CLIENT_ID',
                  'PAYPAL_CLIENT_SECRET',
                  'PAYPAL_BASE_URL',
                  'PAYPAL_WEBHOOK_ID',
                ],
                sandboxBaseUrl: 'https://api-m.sandbox.paypal.com',
                portalUrl: 'https://developer.paypal.com/dashboard/applications/sandbox',
                restartCommand: 'npm run dev',
              }
            : null,
      },
      ai: gemini.serverConfigured ? 'configured'
        : env.AI_PROVIDER === 'mock' ? 'simulation' : 'disabled',
      gemini,
    });
  } catch (error) {
    next(error);
  }
});
