import type { Prisma, Project } from '@prisma/client';
import { prisma } from '../../config/database';
import { ForbiddenError } from '../../utils/errors';

export const PERSONAL_PROJECT_FIELDS = {
  clientId: null,
  leadDeveloperId: null,
  budget: null,
} as const;

// Personal projects have only a creator with an OWNER membership. Ordinary
// creation always records the creator as either the client or lead developer.
export function isPersonalProject(project: Pick<Project, 'clientId' | 'leadDeveloperId' | 'budget'>) {
  return project.clientId === null && project.leadDeveloperId === null && project.budget === null;
}

// Excludes private personal projects created by other users while allowing shared projects for ADMIN filters.
export function nonPersonalOrOwnerWhere(userId: string): Prisma.ProjectWhereInput {
  return {
    OR: [
      { createdById: userId },
      { NOT: PERSONAL_PROJECT_FIELDS },
    ],
  };
}

export function assertPersonalOwner(
  project: Pick<Project, 'createdById' | 'clientId' | 'leadDeveloperId' | 'budget'>,
  userId: string,
  message = 'Personal projects are private to their owner.'
) {
  if (isPersonalProject(project) && project.createdById !== userId) {
    throw new ForbiddenError(message, undefined, 'PERSONAL_PROJECT_PRIVATE');
  }
}

export async function assertPersonalProjectOwnerById(
  projectId: string,
  userId: string,
  message = 'Personal projects are private to their owner.'
) {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { createdById: true, clientId: true, leadDeveloperId: true, budget: true },
  });
  if (project) {
    assertPersonalOwner(project, userId, message);
  }
}
