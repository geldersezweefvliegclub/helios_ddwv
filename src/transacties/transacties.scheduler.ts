import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { TransactiesWorkflowService } from './transacties-workflow.service';
import { toYmd } from '../common/date.util';

@Injectable()
export class TransactiesScheduler {
  private readonly logger = new Logger(TransactiesScheduler.name);

  constructor(private readonly workflow: TransactiesWorkflowService) {
    this.logger.log(`Cron expression: ${process.env.CRON_TRANSACTIES || '45 23 * 4-9 1-5'}`);
  }

  @Cron(process.env.CRON_TRANSACTIES || '45 23 * 4-9 1-5', {
    timeZone: process.env.CRON_TIMEZONE || 'Europe/Amsterdam'
  })
  async handleCron(): Promise<void> {
    this.logger.log('Aanroepen DDWV transacties cron');
    try {
      await this.workflow.run(toYmd(new Date()));
    } catch (error: any) {
      // een mislukte aanroep van Helios.js is al gelogd en gemaild door de APIService
      this.logger.error(`DDWV transacties workflow gestopt: ${error?.message ?? error}`, error?.stack);
    }
  }
}
