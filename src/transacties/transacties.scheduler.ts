import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { TransactiesWorkflowService } from './transacties-workflow.service';
import { toYmd, yesterday } from '../common/date.util';

// 23:45 de dag na de vliegdag (dinsdag t/m zaterdag), van april tot en met oktober: de crew heeft een dag extra om de
// startlijst en de aanmeldingen te laten kloppen. 1 april boekt 31 maart en een oktoberdag na 1 oktober boekt een dag
// in oktober: geen DDWV dag volgens het rooster, dan boekt de workflow niets
export const CRON_TRANSACTIES_STANDAARD = '45 23 * 4-10 2-6';

@Injectable()
export class TransactiesScheduler {
  private readonly logger = new Logger(TransactiesScheduler.name);

  constructor(private readonly workflow: TransactiesWorkflowService) {
    this.logger.log(`Cron expression: ${process.env.CRON_TRANSACTIES || CRON_TRANSACTIES_STANDAARD}`);
  }

  @Cron(process.env.CRON_TRANSACTIES || CRON_TRANSACTIES_STANDAARD, {
    timeZone: process.env.CRON_TIMEZONE || 'Europe/Amsterdam'
  })
  async handleCron(): Promise<void> {
    this.logger.log('Aanroepen DDWV transacties cron');
    try {
      // de transacties van gisteren
      await this.workflow.run(toYmd(yesterday()));
    } catch (error: any) {
      // een mislukte aanroep van Helios.js is al gelogd en gemaild door de APIService
      this.logger.error(`DDWV transacties workflow gestopt: ${error?.message ?? error}`, error?.stack);
    }
  }
}
