import { Module } from '@nestjs/common';
import { GoogleService } from './google.service';
import { VerzondenRegister } from './verzonden.register';
import { AfleveringService } from './aflevering.service';

@Module({
  providers: [GoogleService, VerzondenRegister, AfleveringService],
  exports: [GoogleService]
})
export class GoogleModule {}
