import { Request, Response, NextFunction } from 'express';
import { invitationsService } from './invitations.service';

export class InvitationsController {
  async getUserInvitations(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const invitations = await invitationsService.getUserInvitations(req.user!.email);
      res.status(200).json(invitations.map(({ id, project, role, invitedBy }) => ({
        id, project: { id: project.id, title: project.title }, role, invitedBy: invitedBy.name,
      })));
    } catch (err) {
      next(err);
    }
  }

  async acceptInvitation(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await invitationsService.acceptInvitation(req.user!.id, req.params.invitationId || req.params.token, Boolean(req.params.invitationId));
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }

  async declineInvitation(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const token = req.params.token;
      const result = await invitationsService.declineInvitation(req.user!.id, token);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }
}

export const invitationsController = new InvitationsController();

