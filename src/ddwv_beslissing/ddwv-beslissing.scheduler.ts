import { Injectable, Logger } from '@nestjs/common';
import { Cronjob } from '../cron/cronjob';
import { DdwvBeslissingWorkflowService } from './ddwv-beslissing-workflow.service';

@Injectable()
export class DdwvBeslissingScheduler {
  private readonly logger = new Logger(DdwvBeslissingScheduler.name);

  constructor(private readonly workflow: DdwvBeslissingWorkflowService) {
    this.logger.log(`Cron expression: ${process.env.CRON_DDWV_BESLISSING || '0 21 * * *'}`);
  }

  @Cronjob({
    naam: 'beslissing',
    schema: process.env.CRON_DDWV_BESLISSING || '0 21 * * *',
    omschrijving: 'Beslissen of de DDWV dag doorgaat, met mail aan vliegers en crew',
    datum: 'de dag voor de vliegdag'
  }, process.env.CRON_TIMEZONE || 'Europe/Amsterdam')
  async handleCron(datum = new Date()): Promise<void> {
    this.logger.log('Aanroepen DDWV beslissing cron');
    try {
      await this.workflow.run(datum);
    } catch (error: any) {
      // een mislukte aanroep van Helios.js is al gelogd en gemaild door de APIService
      this.logger.error(`DDWV beslissing workflow gestopt: ${error?.message ?? error}`, error?.stack);
    }
  }
}
