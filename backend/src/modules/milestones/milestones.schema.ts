import { z } from 'zod';
import { MilestoneStatus } from '@prisma/client';

export const CreateMilestoneSchema = z.object({
  title: z.string().trim().min(3, 'Title must be at least 3 characters').max(150, 'Title cannot exceed 150 characters'),
  description: z.string().trim().max(3000, 'Description cannot exceed 3000 characters').optional(),
  requirements: z.array(z.string().trim().min(1, 'Requirement cannot be empty').max(2000)).min(1, 'At least one requirement is required').max(100),
  paymentAmount: z.coerce.number().positive('Payment amount must be greater than zero').max(9999999999.99).multipleOf(0.01),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'Currency must be a 3-letter code').default('USD'),
  dueDate: z.coerce.date().optional(),
  assignedDeveloperId: z.string().uuid('Invalid developer ID').optional(),
  orderIndex: z.coerce.number().int().min(0).default(0),
});

export const PlanningMilestoneSchema = CreateMilestoneSchema.pick({
  title: true, description: true, requirements: true, dueDate: true, orderIndex: true,
}).strict();

export const UpdateMilestoneSchema = z.object({
  title: z.string().trim().min(3).max(150).optional(),
  description: z.string().trim().max(3000).optional(),
  requirements: CreateMilestoneSchema.shape.requirements.optional(),
  paymentAmount: CreateMilestoneSchema.shape.paymentAmount.optional(),
  currency: CreateMilestoneSchema.shape.currency.optional(),
  dueDate: z.coerce.date().nullable().optional(),
  assignedDeveloperId: z.string().uuid().nullable().optional(),
  orderIndex: z.coerce.number().int().min(0).optional(),
  isPubliclyVisible: z.boolean().optional(),
}).strict();

export const SubmitMilestoneSchema = z.object({
  previousRevision: z.number().int().nonnegative(),
  evidenceIds: z.array(z.string().uuid()).min(1).max(200),
}).strict();

export type SubmitMilestoneInput = z.infer<typeof SubmitMilestoneSchema>;

export const ReviewMilestoneSchema = z.object({
  revisionId: z.string().uuid(),
  decision: z.enum(['APPROVED', 'REJECTED']),
  feedback: z.string().trim().max(2000).optional(),
}).refine(
  (data) => data.decision !== 'REJECTED' || (data.feedback && data.feedback.length >= 5),
  {
    message: 'Feedback of at least 5 characters is required when rejecting a milestone',
    path: ['feedback'],
  }
);

export const MilestoneQuerySchema = z.object({
  status: z.nativeEnum(MilestoneStatus).optional(),
  assignedDeveloperId: z.string().uuid().optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(50),
});

export type CreateMilestoneInput = z.infer<typeof CreateMilestoneSchema>;
export type UpdateMilestoneInput = z.infer<typeof UpdateMilestoneSchema>;
export type ReviewMilestoneInput = z.infer<typeof ReviewMilestoneSchema>;
export type MilestoneQueryInput = z.infer<typeof MilestoneQuerySchema>;

