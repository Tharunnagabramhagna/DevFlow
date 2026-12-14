import { Router, RequestHandler } from 'express';
import { ProjectMemberRole } from '@prisma/client';
import { authenticate, requireNonGuest } from '../../middleware/auth';
import { requireMilestoneRole, requireProjectRole } from '../../middleware/projectAuth';
import { aiController } from './ai.controller';

// No project or repository content leaves this release for model processing.
const manualReview: RequestHandler = (_req, res) => {
  res.status(503).json({ error: { code: 'AI_UNAVAILABLE', message: 'AI unavailable. Review the submitted evidence manually.' } });
};

// Router for Milestone AI Intelligence endpoints (/api/milestones/:id/ai)
const milestoneAIRouter = Router({ mergeParams: true });
milestoneAIRouter.use(authenticate, requireNonGuest);

milestoneAIRouter.post(
  '/pipeline',
  authenticate,
  requireMilestoneRole([
    ProjectMemberRole.OWNER,
    ProjectMemberRole.CLIENT,
    ProjectMemberRole.LEAD_DEVELOPER,
    ProjectMemberRole.MEMBER,
  ]),
  manualReview
);

milestoneAIRouter.post(
  '/evidence-analysis',
  authenticate,
  requireMilestoneRole([
    ProjectMemberRole.OWNER,
    ProjectMemberRole.CLIENT,
    ProjectMemberRole.LEAD_DEVELOPER,
    ProjectMemberRole.MEMBER,
  ]),
  manualReview
);

milestoneAIRouter.post(
  '/verify',
  authenticate,
  requireMilestoneRole([
    ProjectMemberRole.OWNER,
    ProjectMemberRole.CLIENT,
    ProjectMemberRole.LEAD_DEVELOPER,
    ProjectMemberRole.MEMBER,
  ]),
  manualReview
);

milestoneAIRouter.post(
  '/risk-analysis',
  authenticate,
  requireMilestoneRole([
    ProjectMemberRole.OWNER,
    ProjectMemberRole.CLIENT,
    ProjectMemberRole.LEAD_DEVELOPER,
    ProjectMemberRole.MEMBER,
  ]),
  manualReview
);

milestoneAIRouter.post(
  '/payment-readiness',
  authenticate,
  requireMilestoneRole([
    ProjectMemberRole.OWNER,
    ProjectMemberRole.CLIENT,
    ProjectMemberRole.LEAD_DEVELOPER,
    ProjectMemberRole.MEMBER,
  ]),
  manualReview
);

milestoneAIRouter.get(
  '/results',
  authenticate,
  requireMilestoneRole([
    ProjectMemberRole.OWNER,
    ProjectMemberRole.CLIENT,
    ProjectMemberRole.LEAD_DEVELOPER,
    ProjectMemberRole.MEMBER,
    ProjectMemberRole.VIEWER,
  ]),
  aiController.getMilestoneVerificationResults
);

// Router for Project AI Intelligence endpoints (/api/projects/:id/ai)
const projectAIRouter = Router({ mergeParams: true });
projectAIRouter.use(authenticate, requireNonGuest);

projectAIRouter.post(
  '/monitoring',
  authenticate,
  requireProjectRole([
    ProjectMemberRole.OWNER,
    ProjectMemberRole.CLIENT,
    ProjectMemberRole.LEAD_DEVELOPER,
    ProjectMemberRole.MEMBER,
  ]),
  manualReview
);

projectAIRouter.get(
  '/monitoring',
  authenticate,
  requireProjectRole([
    ProjectMemberRole.OWNER,
    ProjectMemberRole.CLIENT,
    ProjectMemberRole.LEAD_DEVELOPER,
    ProjectMemberRole.MEMBER,
    ProjectMemberRole.VIEWER,
  ]),
  aiController.getProjectMonitoringResults
);

export { milestoneAIRouter, projectAIRouter };

// Frontend compatibility router: /api/ai/verify/:milestoneId
export const aiCompatibilityRouter = Router();
aiCompatibilityRouter.use(authenticate, requireNonGuest);

aiCompatibilityRouter.post(
  '/verify/:id',
  authenticate,
  requireMilestoneRole([
    ProjectMemberRole.OWNER,
    ProjectMemberRole.CLIENT,
    ProjectMemberRole.LEAD_DEVELOPER,
    ProjectMemberRole.MEMBER,
  ]),
  manualReview
);

aiCompatibilityRouter.post(
  '/verify/:milestoneId',
  authenticate,
  requireMilestoneRole([
    ProjectMemberRole.OWNER,
    ProjectMemberRole.CLIENT,
    ProjectMemberRole.LEAD_DEVELOPER,
    ProjectMemberRole.MEMBER,
  ]),
  manualReview
);

