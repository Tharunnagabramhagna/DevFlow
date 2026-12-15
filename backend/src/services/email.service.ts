import { env } from '../config/env';
import logger from '../utils/logger';

export interface IEmailService {
  sendPasswordResetEmail(email: string, resetToken: string): Promise<void>;
  sendAccountLinkingOtp(email: string, otp: string): Promise<void>;
}

export class EmailService implements IEmailService {
  async sendPasswordResetEmail(email: string, resetToken: string): Promise<void> {
    logger.info('Password reset email delivery unavailable');
  }

  async sendAccountLinkingOtp(email: string, otp: string): Promise<void> {
    logger.info('Account linking email delivery unavailable');
  }
}

export const emailService = new EmailService();

