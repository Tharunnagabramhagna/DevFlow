import { Router } from 'express';
import { ProjectMemberRole, Role } from '@prisma/client';
import { authenticate, requireNonGuest, requireRole } from '../../middleware/auth';
import { requireProjectRole, requireMilestoneRole } from '../../middleware/projectAuth';
import { validateBody, validateQuery } from '../../middleware/validate';
import { milestonesController } from './milestones.controller';
import {
  CreateMilestoneSchema,
  PlanningMilestoneSchema,
  UpdateMilestoneSchema,
  ReviewMilestoneSchema,
  SubmitMilestoneSchema,
  MilestoneQuerySchema,
} from './milestones.schema';

// Router for /api/milestones
const milestonesRouter = Router();
milestonesRouter.use(authenticate, requireNonGuest);

// List user accessible milestones across projects (frontend compatibility)
milestonesRouter.get(
  '/',
  authenticate,
  validateQuery(MilestoneQuerySchema),
  milestonesController.getUserMilestones
);

milestonesRouter.get(
  '/:id',
  authenticate,
  requireMilestoneRole([
    ProjectMemberRole.OWNER,
    ProjectMemberRole.CLIENT,
    ProjectMemberRole.LEAD_DEVELOPER,
    ProjectMemberRole.MEMBER,
    ProjectMemberRole.VIEWER,
  ]),
  milestonesController.getMilestoneById
);

milestonesRouter.patch(
  '/:id',
  authenticate,
  requireMilestoneRole([ProjectMemberRole.OWNER, ProjectMemberRole.CLIENT]),
  requireRole([Role.CLIENT]),
  validateBody(UpdateMilestoneSchema),
  milestonesController.updateMilestone
);

milestonesRouter.delete(
  '/:id',
  authenticate,
  requireMilestoneRole([ProjectMemberRole.OWNER]),
  milestonesController.deleteMilestone
);

milestonesRouter.post(
  '/:id/submit',
  authenticate,
  requireRole([Role.FREELANCER]),
  requireMilestoneRole([
    ProjectMemberRole.OWNER,
    ProjectMemberRole.LEAD_DEVELOPER,
    ProjectMemberRole.MEMBER,
  ]),
  validateBody(SubmitMilestoneSchema),
  milestonesController.submitMilestone
);

milestonesRouter.post(
  '/:id/review',
  authenticate,
  requireRole([Role.CLIENT]),
  requireMilestoneRole([ProjectMemberRole.OWNER, ProjectMemberRole.CLIENT]),
  validateBody(ReviewMilestoneSchema),
  milestonesController.reviewMilestone
);

// Frontend compatibility alias: POST /api/milestones/:id/approval
milestonesRouter.post(
  '/:id/approval',
  authenticate,
  requireRole([Role.CLIENT]),
  requireMilestoneRole([ProjectMemberRole.OWNER, ProjectMemberRole.CLIENT]),
  validateBody(ReviewMilestoneSchema),
  milestonesController.reviewMilestone
);

milestonesRouter.get('/:id/preview',
  requireMilestoneRole([ProjectMemberRole.OWNER, ProjectMemberRole.CLIENT, ProjectMemberRole.LEAD_DEVELOPER, ProjectMemberRole.MEMBER]),
  milestonesController.preview
);

// Router for /api/projects/:projectId/milestones (mounted in app or nested)
const projectMilestonesRouter = Router({ mergeParams: true });
projectMilestonesRouter.use(authenticate, requireNonGuest);

projectMilestonesRouter.post(
  '/planning',
  requireRole([Role.FREELANCER]),
  requireProjectRole([ProjectMemberRole.OWNER]),
  validateBody(PlanningMilestoneSchema),
  milestonesController.createPlanningMilestone
);

projectMilestonesRouter.post(
  '/',
  authenticate,
  requireProjectRole([ProjectMemberRole.OWNER, ProjectMemberRole.CLIENT]),
  requireRole([Role.CLIENT]),
  validateBody(CreateMilestoneSchema),
  milestonesController.createMilestone
);

projectMilestonesRouter.get(
  '/',
  authenticate,
  requireProjectRole([
    ProjectMemberRole.OWNER,
    ProjectMemberRole.CLIENT,
    ProjectMemberRole.LEAD_DEVELOPER,
    ProjectMemberRole.MEMBER,
    ProjectMemberRole.VIEWER,
  ]),
  validateQuery(MilestoneQuerySchema),
  milestonesController.getProjectMilestones
);

export { milestonesRouter, projectMilestonesRouter };

