import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ymdInTijdzone } from '../common/date.util';
import { CRON_FACTUREN_STANDAARD } from './factuur-moment';
import { FacturenWorkflowService } from './facturen-workflow.service';

@Injectable()
export class FacturenScheduler {
  private readonly logger = new Logger(FacturenScheduler.name);

  constructor(private readonly workflow: FacturenWorkflowService) {
    this.logger.log(`Cron expression: ${process.env.CRON_FACTUREN || CRON_FACTUREN_STANDAARD}`);
  }

  @Cron(process.env.CRON_FACTUREN || CRON_FACTUREN_STANDAARD, {
    timeZone: process.env.CRON_TIMEZONE || 'Europe/Amsterdam'
  })
  async handleCron(): Promise<void> {
    this.logger.log('Aanroepen DDWV facturen cron');
    try {
      await this.workflow.run(ymdInTijdzone(new Date()));
    } catch (error: any) {
      // een mislukte aanroep van Helios.js is al gelogd en gemaild door de APIService
      this.logger.error(`DDWV facturen workflow gestopt: ${error?.message ?? error}`, error?.stack);
    }
  }
}
