import { Module } from '@nestjs/common';
import { TransactiesScheduler } from './transacties.scheduler';
import { TransactiesWorkflowService } from './transacties-workflow.service';
import { TransactiesMailBuilder } from './transacties-mail.builder';
import { HeliosModule } from '../helios/helios.module';
import { GoogleModule } from '../google/google.module';

@Module({
  imports: [HeliosModule, GoogleModule],
  providers: [TransactiesScheduler, TransactiesWorkflowService, TransactiesMailBuilder]
})
export class TransactiesModule {}
