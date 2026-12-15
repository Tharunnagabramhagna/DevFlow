import { assertPersonalProjectOwnerById, isPersonalProject, nonPersonalOrOwnerWhere } from '../projects/personalProject';
import {
  Prisma,
  Milestone,
  MilestoneApproval,
  MilestoneStatus,
  ActivityAction,
  NotificationType,
  Role,
} from '@prisma/client';
import { prisma } from '../../config/database';
import { BadRequestError, NotFoundError, ForbiddenError, ConflictError } from '../../utils/errors';
import { generateSecureToken } from '../../utils/crypto';
import { activityService } from '../../services/activity.service';
import { notificationService } from '../../services/notification.service';
import {
  CreateMilestoneInput,
  UpdateMilestoneInput,
  ReviewMilestoneInput,
  SubmitMilestoneInput,
  MilestoneQueryInput,
} from './milestones.schema';

// Serialize workflow transitions on the same row, then re-read under READ COMMITTED.
async function lockMilestone(tx: Prisma.TransactionClient, id: string) {
  await tx.$queryRaw`SELECT id FROM milestones WHERE id = ${id} FOR UPDATE`;
}

export class MilestonesService {
  /**
   * Creates a new milestone for a project.
   */
  async createMilestone(actorId: string, projectId: string, input: CreateMilestoneInput, planning = false): Promise<Milestone> {
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      include: { members: true },
    });

    if (!project) {
      throw new NotFoundError(`Project with ID ${projectId} not found`);
    }

    if (planning) {
      if (project.isArchived || !isPersonalProject(project) || project.createdById !== actorId) {
        throw new ForbiddenError('Only the personal project owner can plan milestones.');
      }
    } else if (project.isArchived || project.clientId !== actorId) {
      throw new ForbiddenError('Only the active project client can define milestones.');
    }
    // Validate assigned developer is a member if provided
    if (input.assignedDeveloperId) {
      const isMember = project.members.some((m) => m.userId === input.assignedDeveloperId);
      const isCreator = project.createdById === input.assignedDeveloperId;
      if (!isMember && !isCreator) {
        throw new BadRequestError('Assigned developer must be an active member of this project');
      }
    }

    const publicToken = planning ? null : generateSecureToken(16);

    return await prisma.$transaction(async (tx) => {
      const milestone = await tx.milestone.create({
        data: {
          projectId,
          title: input.title,
          description: input.description,
          requirements: input.requirements,
          paymentAmount: new Prisma.Decimal(planning ? 0 : input.paymentAmount),
          currency: planning ? project.currency : input.currency || 'USD',
          dueDate: input.dueDate,
          assignedDeveloperId: input.assignedDeveloperId,
          orderIndex: input.orderIndex,
          publicToken,
          status: MilestoneStatus.PENDING,
        },
      });

      await activityService.logActivity(
        {
          projectId,
          userId: actorId,
          action: ActivityAction.MILESTONE_CREATED,
          entityType: 'MILESTONE',
          entityId: milestone.id,
          details: planning ? { planning: true } : { paymentAmount: input.paymentAmount },
        },
        tx,
      );

      return milestone;
    });
  }

  /**
   * Retrieves all milestones for a project with query filtering.
   */
  async getProjectMilestones(projectId: string, query?: MilestoneQueryInput, actorId?: string) {
    if (actorId) {
      await assertPersonalProjectOwnerById(projectId, actorId);
    }
    const where: Prisma.MilestoneWhereInput = {
      projectId,
      ...(query?.status ? { status: query.status } : {}),
      ...(query?.assignedDeveloperId ? { assignedDeveloperId: query.assignedDeveloperId } : {}),
    };

    const milestones = await prisma.milestone.findMany({
      where,
      orderBy: [{ orderIndex: 'asc' }, { createdAt: 'asc' }],
      include: {
        assignedDeveloper: { select: { id: true, name: true, email: true, avatarUrl: true } },
        submittedBy: { select: { id: true, name: true, email: true, avatarUrl: true } },
        _count: {
          select: {
            evidence: true,
            approvals: true,
          },
        },
      },
    });

    return milestones;
  }

  /**
   * Retrieves all milestones accessible to the user across projects.
   */
  async getUserMilestones(userId: string, role: Role, query?: MilestoneQueryInput) {
    const where: Prisma.MilestoneWhereInput = {
      ...(query?.status ? { status: query.status } : {}),
      ...(query?.assignedDeveloperId ? { assignedDeveloperId: query.assignedDeveloperId } : {}),
    };

    where.project =
      role === Role.ADMIN
        ? {
            isArchived: false,
            ...nonPersonalOrOwnerWhere(userId),
          }
        : {
            isArchived: false,
            OR: [
              { createdById: userId },
              { clientId: userId },
              { leadDeveloperId: userId },
              { members: { some: { userId } } },
            ],
          };

    const milestones = await prisma.milestone.findMany({
      where,
      orderBy: [{ orderIndex: 'asc' }, { createdAt: 'desc' }],
      include: {
        assignedDeveloper: { select: { id: true, name: true, email: true, avatarUrl: true } },
        submittedBy: { select: { id: true, name: true, email: true, avatarUrl: true } },
        _count: {
          select: {
            evidence: true,
            approvals: true,
          },
        },
      },
    });

    return milestones;
  }

  /**
   * Retrieves a single milestone with complete evidence and approval history.
   */
  async getMilestoneById(milestoneId: string) {
    const milestone = await prisma.milestone.findUnique({
      where: { id: milestoneId },
      include: {
        project: {
          select: {
            id: true,
            title: true,
            createdById: true,
            clientId: true,
            leadDeveloperId: true,
            budget: true,
            githubRepoOwner: true,
            githubRepoName: true,
          },
        },
        assignedDeveloper: { select: { id: true, name: true, email: true, avatarUrl: true } },
        submittedBy: { select: { id: true, name: true, email: true, avatarUrl: true } },
        evidence: {
          where: { isDeleted: false },
          orderBy: { createdAt: 'desc' },
          include: {
            uploadedBy: { select: { id: true, name: true, email: true, avatarUrl: true } },
          },
        },
        revisions: {
          orderBy: { number: 'desc' },
          include: { approval: { include: { approvedBy: { select: { name: true } } } } },
        },
        approvals: {
          orderBy: { createdAt: 'desc' },
          include: {
            approvedBy: { select: { id: true, name: true, email: true, avatarUrl: true } },
          },
        },
      },
    });

    if (!milestone) {
      throw new NotFoundError(`Milestone with ID ${milestoneId} not found`);
    }

    return milestone;
  }

  /**
   * Updates milestone attributes.
   */
  async updateMilestone(
    actorId: string,
    milestoneId: string,
    input: UpdateMilestoneInput,
  ): Promise<Milestone> {
    const milestone = await prisma.milestone.findUnique({
      where: { id: milestoneId },
      include: { project: { include: { members: true } } },
    });

    if (!milestone) {
      throw new NotFoundError(`Milestone with ID ${milestoneId} not found`);
    }

    if (milestone.status === MilestoneStatus.PAID) {
      throw new BadRequestError('Cannot modify a milestone that has already been paid');
    }

    if (milestone.status === MilestoneStatus.APPROVED && input.paymentAmount !== undefined) {
      throw new BadRequestError('Cannot change payment amount on an approved milestone');
    }

    // Validate assigned developer if updated
    if (input.assignedDeveloperId) {
      const isMember = milestone.project.members.some((m) => m.userId === input.assignedDeveloperId);
      const isCreator = milestone.project.createdById === input.assignedDeveloperId;
      if (!isMember && !isCreator) {
        throw new BadRequestError('Assigned developer must be a member of the project');
      }
    }

    return await prisma.$transaction(async (tx) => {
      await lockMilestone(tx, milestoneId);
      const current = await tx.milestone.findUniqueOrThrow({
        where: { id: milestoneId },
        include: { project: true },
      });
      if (
        current.project.isArchived ||
        current.project.clientId !== actorId ||
        current.submittedAt ||
        !['PENDING', 'IN_PROGRESS'].includes(current.status)
      ) {
        throw new ConflictError('Only unsubmitted milestones can be edited by the project client.');
      }
      const updated = await tx.milestone.update({
        where: { id: milestoneId },
        data: {
          title: input.title,
          description: input.description,
          requirements: input.requirements,
          paymentAmount:
            input.paymentAmount !== undefined ? new Prisma.Decimal(input.paymentAmount) : undefined,
          currency: input.currency,
          dueDate: input.dueDate,
          assignedDeveloperId: input.assignedDeveloperId,
          orderIndex: input.orderIndex,
          isPubliclyVisible: input.isPubliclyVisible,
        },
      });

      await activityService.logActivity(
        {
          projectId: milestone.projectId,
          userId: actorId,
          action: ActivityAction.MILESTONE_UPDATED,
          entityType: 'MILESTONE',
          entityId: milestoneId,
          details: { fields: Object.keys(input) },
        },
        tx,
      );

      return updated;
    });
  }

  /**
   * Deletes a milestone.
   */
  async deleteMilestone(actorId: string, milestoneId: string): Promise<{ success: boolean }> {
    const milestone = await prisma.milestone.findUnique({
      where: { id: milestoneId },
      include: { payments: true },
    });

    if (!milestone) {
      throw new NotFoundError(`Milestone with ID ${milestoneId} not found`);
    }

    if (milestone.status === MilestoneStatus.PAID || milestone.payments.length > 0) {
      throw new BadRequestError('Cannot delete a milestone with associated financial records');
    }

    await prisma.$transaction(async (tx) => {
      await lockMilestone(tx, milestoneId);
      const current = await tx.milestone.findUniqueOrThrow({
        where: { id: milestoneId },
        include: { project: true },
      });
      if (
        current.project.clientId !== actorId ||
        current.submittedAt ||
        !['PENDING', 'IN_PROGRESS'].includes(current.status)
      ) {
        throw new ConflictError('Delivery history cannot be deleted.');
      }
      await tx.evidence.deleteMany({ where: { milestoneId } });
      await tx.milestone.delete({ where: { id: milestoneId } });
    });

    return { success: true };
  }

  /** Only the latest immutable approval can produce a preview. No side effects. */
  async preview(milestoneId: string) {
    const milestone = await prisma.milestone.findUnique({
      where: { id: milestoneId },
      select: {
        status: true,
        projectId: true,
        project: { select: { isArchived: true, clientId: true, leadDeveloperId: true, budget: true } },
        revisions: {
          orderBy: { number: 'desc' },
          take: 1,
          select: {
            id: true,
            number: true,
            projectTitle: true,
            title: true,
            developerName: true,
            clientName: true,
            clientId: true,
            paymentAmount: true,
            currency: true,
            approval: { select: { id: true, decision: true, approvedById: true, createdAt: true } },
          },
        },
      },
    });
    const latest = milestone?.revisions[0];
    if (
      !milestone ||
      isPersonalProject(milestone.project) ||
      milestone.project.isArchived ||
      milestone.status !== 'APPROVED' ||
      !latest ||
      milestone.project.clientId !== latest.clientId ||
      latest.approval?.decision !== 'APPROVED' ||
      latest.approval.approvedById !== latest.clientId
    ) {
      throw new ConflictError('Preview requires approval of the current revision.');
    }
    return { ...latest, projectId: milestone.projectId };
  }

  async submitMilestone(actorId: string, milestoneId: string, actorRole: Role, input: SubmitMilestoneInput) {
    if (actorRole !== Role.FREELANCER) throw new ForbiddenError('Only developers can submit work.');
    return prisma.$transaction(async (tx) => {
      await lockMilestone(tx, milestoneId);
      const milestone = await tx.milestone.findUnique({
        where: { id: milestoneId },
        include: {
          project: {
            include: {
              client: { select: { id: true, name: true } },
              members: { where: { userId: actorId, role: { in: ['OWNER', 'MEMBER', 'LEAD_DEVELOPER'] } } },
            },
          },
          revisions: { orderBy: { number: 'desc' }, take: 1, select: { number: true } },
          evidence: {
            where: { isDeleted: false },
            orderBy: { createdAt: 'asc' },
            select: {
              id: true,
              title: true,
              type: true,
              textNote: true,
              description: true,
              externalUrl: true,
              githubCommitSha: true,
              githubPrNumber: true,
              fileName: true,
              githubRepoOwner: true,
              githubRepoName: true,
              uploadedById: true,
            },
          },
        },
      });
      if (!milestone) throw new NotFoundError('Milestone not found');
      if (!milestone.evidence.length) throw new BadRequestError('Cannot submit milestone without evidence');
      const { project } = milestone;
      if (
        !project.client ||
        project.isArchived ||
        project.client.id === actorId ||
        (!project.members.length && project.leadDeveloperId !== actorId) ||
        (milestone.assignedDeveloperId && milestone.assignedDeveloperId !== actorId)
      ) {
        throw new ForbiddenError('An active project, assigned developer and client are required.');
      }
      const previous = milestone.revisions[0]?.number ?? 0;
      const selected = new Set(input.evidenceIds);
      if (
        !['PENDING', 'IN_PROGRESS', 'REJECTED'].includes(milestone.status) ||
        input.previousRevision !== previous ||
        selected.size !== milestone.evidence.length ||
        milestone.evidence.some((e) => !selected.has(e.id))
      ) {
        throw new ConflictError('This delivery changed. Reload before submitting.');
      }
      const developer = await tx.user.findUniqueOrThrow({ where: { id: actorId }, select: { name: true } });
      const revision = await tx.milestoneRevision.create({
        data: {
          milestoneId,
          number: previous + 1,
          submittedById: actorId,
          developerName: developer.name,
          clientId: project.client.id,
          clientName: project.client.name,
          projectTitle: project.title,
          title: milestone.title,
          requirements: milestone.requirements,
          evidence: milestone.evidence,
          paymentAmount: milestone.paymentAmount,
          currency: milestone.currency,
        },
      });
      const updated = await tx.milestone.update({
        where: { id: milestoneId },
        data: {
          status: MilestoneStatus.EVIDENCE_SUBMITTED,
          submittedAt: revision.submittedAt,
          submittedById: actorId,
        },
      });

      // Notify project client or creator
      const recipientId = milestone.project.clientId || milestone.project.createdById;
      if (recipientId && recipientId !== actorId) {
        await notificationService.sendNotification(
          {
            userId: recipientId,
            type: NotificationType.MILESTONE_SUBMITTED,
            title: 'Milestone Submitted for Review',
            message: `Milestone "${milestone.title}" in project "${milestone.project.title}" has been submitted with evidence for your review.`,
            linkUrl: `/delivery/${milestone.projectId}/${milestone.id}`,
          },
          tx,
        );
      }

      await activityService.logActivity(
        {
          projectId: milestone.projectId,
          userId: actorId,
          action: ActivityAction.EVIDENCE_SUBMITTED,
          entityType: 'MILESTONE',
          entityId: milestoneId,
          details: { revisionId: revision.id, evidenceCount: milestone.evidence.length },
        },
        tx,
      );

      return updated;
    });
  }

  /**
   * Reviews and approves or rejects a submitted milestone.
   * ENFORCES STRICT ANTI-SELF-APPROVAL / SEPARATION OF DUTIES.
   */
  async reviewMilestone(
    actorId: string,
    milestoneId: string,
    input: ReviewMilestoneInput,
    actorRole: Role,
  ): Promise<{ milestone: Milestone; approval: MilestoneApproval }> {
    if (actorRole === Role.FREELANCER) {
      throw new ForbiddenError(
        'Developers cannot approve or reject milestone deliverables. An authorized client reviewer is required.',
        undefined,
        'CLIENT_REVIEWER_REQUIRED',
      );
    }

    return prisma.$transaction(async (tx) => {
      await lockMilestone(tx, milestoneId);
      const milestone = await tx.milestone.findUnique({
        where: { id: milestoneId },
        include: {
          project: true,
          revisions: {
            orderBy: { number: 'desc' },
            take: 1,
            select: { id: true, clientId: true, submittedById: true },
          },
        },
      });

      if (!milestone) {
        throw new NotFoundError(`Milestone with ID ${milestoneId} not found`);
      }

      if (milestone.status !== MilestoneStatus.EVIDENCE_SUBMITTED) {
        throw new ConflictError('This delivery has already changed. Reload to see the latest decision.');
      }

      // STRICT ANTI-SELF-APPROVAL ENFORCEMENT
      // A user cannot approve their own submission under any circumstances
      if (actorId === milestone.submittedById) {
        throw new ForbiddenError(
          'Separation of duties violation: You cannot approve or review a milestone that you submitted yourself',
          undefined,
          'SELF_APPROVAL_PROHIBITED',
        );
      }

      if (actorId === milestone.assignedDeveloperId) {
        throw new ForbiddenError(
          'Separation of duties violation: Assigned developer cannot approve their own milestone',
          undefined,
          'SELF_APPROVAL_PROHIBITED',
        );
      }

      if (milestone.project.leadDeveloperId && actorId === milestone.project.leadDeveloperId) {
        throw new ForbiddenError(
          'Separation of duties violation: Project lead developer cannot approve project milestones',
          undefined,
          'SELF_APPROVAL_PROHIBITED',
        );
      }

      const current = milestone.revisions[0];
      if (
        actorRole !== Role.CLIENT ||
        milestone.project.isArchived ||
        milestone.project.clientId !== actorId
      ) {
        throw new ForbiddenError('Only the project client can decide.');
      }
      if (
        !current ||
        current.id !== input.revisionId ||
        current.clientId !== actorId ||
        current.submittedById === actorId
      ) {
        throw new ConflictError('This revision is no longer current. Reload before reviewing.');
      }
      const approval = await tx.milestoneApproval.create({
        data: {
          milestoneId,
          revisionId: current.id,
          approvedById: actorId,
          decision: input.decision,
          feedback: input.feedback,
        },
        include: {
          approvedBy: { select: { id: true, name: true, email: true, avatarUrl: true } },
        },
      });

      const isApproved = input.decision === 'APPROVED';
      const newStatus = isApproved ? MilestoneStatus.APPROVED : MilestoneStatus.REJECTED;

      const updatedMilestone = await tx.milestone.update({
        where: { id: milestoneId },
        data: {
          status: newStatus,
          approvedAt: isApproved ? new Date() : null,
        },
      });

      // Notify submitter and assigned developer
      const targetUserIds = [milestone.submittedById, milestone.assignedDeveloperId].filter(
        (id): id is string => Boolean(id) && id !== actorId,
      );

      const notifType = isApproved
        ? NotificationType.MILESTONE_APPROVED
        : NotificationType.MILESTONE_REJECTED;
      const notifTitle = isApproved ? 'Milestone Approved' : 'Milestone Changes Requested';
      const notifMsg = isApproved
        ? `Milestone "${milestone.title}" has been approved!`
        : `Milestone "${milestone.title}" was reviewed and rejected: ${input.feedback || 'Please review feedback and resubmit.'}`;

      await notificationService.sendBatchNotifications(
        targetUserIds,
        {
          type: notifType,
          title: notifTitle,
          message: notifMsg,
          linkUrl: `/delivery/${milestone.projectId}/${milestone.id}`,
        },
        tx,
      );

      await activityService.logActivity(
        {
          projectId: milestone.projectId,
          userId: actorId,
          action: isApproved ? ActivityAction.MILESTONE_APPROVED : ActivityAction.MILESTONE_REJECTED,
          entityType: 'MILESTONE',
          entityId: milestoneId,
          details: { decision: input.decision, revisionId: current.id },
        },
        tx,
      );

      return {
        milestone: updatedMilestone,
        approval,
      };
    });
  }
}

export const milestonesService = new MilestonesService();
