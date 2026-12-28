import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { EmailSendQuotaPolicy } from '../../integrations/adapter.contracts';

export type EmailSendReservation = { granted: true } | { granted: false; retryAt: Date };

/**
 * The persistent, account-wide send quota (ADR 0033). There is no read,
 * reset or release on purpose: the runtime role can only reserve, through
 * `reserve_email_send()`, and no endpoint reaches this class.
 */
@Injectable()
export class EmailSendQuotaRepository {
  constructor(private readonly prismaService: PrismaService) {}

  /** Throws when the database cannot answer; callers must then not send. */
  async reserve(provider: string, policy: EmailSendQuotaPolicy): Promise<EmailSendReservation> {
    const [row] = await this.prismaService.scoped.$queryRaw<
      Array<{ granted: boolean; retryAt: Date | null }>
    >`SELECT granted, "retryAt" FROM reserve_email_send(${provider}, ${policy.limit}::int, ${policy.windowSeconds}::int)`;
    if (row === undefined) throw new Error('Email send quota returned no answer');
    if (row.granted) return { granted: true };
    if (!(row.retryAt instanceof Date)) throw new Error('Email send quota returned no retry time');
    return { granted: false, retryAt: row.retryAt };
  }
}
