import { Router } from 'express';
import { authenticate, requireNonGuest } from '../../middleware/auth';
import { invitationsController } from './invitations.controller';

const router = Router();
router.use(authenticate, requireNonGuest);

// Retrieve all pending invitations for currently authenticated user
router.get(
  '/me',
  authenticate,
  invitationsController.getUserInvitations
);

// The service checks the authenticated account's email for both invitation paths.
router.post('/mine/:invitationId/accept', invitationsController.acceptInvitation);

// Accept invitation
router.post(
  '/:token/accept',
  authenticate,
  invitationsController.acceptInvitation
);

// Decline invitation
router.post(
  '/:token/decline',
  authenticate,
  invitationsController.declineInvitation
);

export const invitationsRouter = router;

