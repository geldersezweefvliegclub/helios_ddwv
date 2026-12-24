import { Injectable, Logger } from '@nestjs/common';
import { Cronjob } from '../cron/cronjob';
import { ymdInTijdzone } from '../common/date.util';
import { CRON_FACTUREN_STANDAARD } from './factuur-moment';
import { FacturenWorkflowService } from './facturen-workflow.service';

@Injectable()
export class FacturenScheduler {
  private readonly logger = new Logger(FacturenScheduler.name);

  constructor(private readonly workflow: FacturenWorkflowService) {
    this.logger.log(`Cron expression: ${process.env.CRON_FACTUREN || CRON_FACTUREN_STANDAARD}`);
  }

  @Cronjob({
    naam: 'facturen',
    schema: process.env.CRON_FACTUREN || CRON_FACTUREN_STANDAARD,
    omschrijving: 'DDWV transacties factureren in e-Boekhouden',
    datum: 'de peildatum: gefactureerd wordt wat dan drie dagen geleden gemaild is'
  }, process.env.CRON_TIMEZONE || 'Europe/Amsterdam')
  async handleCron(datum = new Date()): Promise<void> {
    this.logger.log('Aanroepen DDWV facturen cron');
    try {
      await this.workflow.run(ymdInTijdzone(datum));
    } catch (error: any) {
      // een mislukte aanroep van Helios.js is al gelogd en gemaild door de APIService
      this.logger.error(`DDWV facturen workflow gestopt: ${error?.message ?? error}`, error?.stack);
    }
  }
}
