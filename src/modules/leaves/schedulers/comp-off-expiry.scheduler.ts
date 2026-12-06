import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ATTENDANCE_CONSTANTS } from '../../attendance/constants/attendance.constant';
import { CompOffService } from '../services/comp-off.service';

/**
 * CompOffExpiryScheduler
 *
 * Transitions APPROVED comp-off records whose expiryDate is strictly before
 * the current business date (Asia/Kolkata) to EXPIRED using atomic status transitions
 * inside per-record MongoDB transactions.
 */
@Injectable()
export class CompOffExpiryScheduler {
  private readonly logger = new Logger(CompOffExpiryScheduler.name);

  constructor(private readonly compOffService: CompOffService) {}

  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT, {
    name: 'comp-off-expiry',
    timeZone: ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE,
  })
  async handleDailyCompOffExpiry(): Promise<void> {
    try {
      this.logger.log('Starting daily comp-off expiry check...');
      const result = await this.compOffService.expireApprovedCompOffs();
      this.logger.log(
        `Comp-off expiry run (${result.businessDate}): evaluated=${result.evaluatedCount}, expired=${result.expiredCount}, skipped=${result.skippedCount}, errors=${result.errorCount}.`,
      );
    } catch (err: unknown) {
      this.logger.error(
        `Error during comp-off expiry run: ${err instanceof Error ? err.message : String(err)}`,
        err instanceof Error ? err.stack : undefined,
      );
    }
  }
}
