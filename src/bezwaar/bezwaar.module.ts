import { Module } from '@nestjs/common';
import { HeliosModule } from '../helios/helios.module';
import { GoogleModule } from '../google/google.module';
import { BezwaarController } from './bezwaar.controller';
import { BezwaarService } from './bezwaar.service';
import { BezwaarPaginaBuilder } from './bezwaar-pagina.builder';

// /bezwaar: een lid betwist zijn DDWV transacties van een vliegdag
@Module({
  imports: [HeliosModule, GoogleModule],
  providers: [BezwaarController, BezwaarService, BezwaarPaginaBuilder],
})
export class BezwaarModule {}
