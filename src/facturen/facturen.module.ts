import { Module } from '@nestjs/common';
import { GoogleModule } from '../google/google.module';
import { HeliosModule } from '../helios/helios.module';
import { FacturenScheduler } from './facturen.scheduler';
import { FacturenWorkflowService } from './facturen-workflow.service';

@Module({
  imports: [HeliosModule, GoogleModule],
  providers: [FacturenScheduler, FacturenWorkflowService]
})
export class FacturenModule {}
