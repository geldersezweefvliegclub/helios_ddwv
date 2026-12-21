import 'reflect-metadata';
import { writeFileSync } from 'node:fs';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { HeliosModule } from './helios/helios.module';
import { GoogleModule } from './google/google.module';
import { TypesService } from './helios/services/types.service';
import { TransactiesWorkflowService } from './transacties/transacties-workflow.service';
import { TransactiesMailBuilder } from './transacties/transacties-mail.builder';
import { dagen, TransactiesVergelijkService, vergelijkingRapport } from './transacties/transacties-vergelijk.service';

// DDWV transacties met de hand, zonder de scheduler:
//   transacties.cli <datum> [tot]                      de transacties van <datum> (t/m [tot]) aanmaken, per dag zoals
//                                                      de cron (23:45 de dag erna): alleen DDWV dagen, niets dubbel
//   transacties.cli --vergelijk <van> <tot> [bestand]  alleen berekenen en vergelijken met de transacties in Helios,
//                                                      er wordt niets geboekt; het rapport ook naar [bestand]
// Datums als yyyy-MM-dd. Lokaal: npm run transacties -- <argumenten>; in de container: node dist/transacties.cli.js
const GEBRUIK = 'Gebruik: transacties.cli <yyyy-MM-dd> [tot yyyy-MM-dd] | transacties.cli --vergelijk <van yyyy-MM-dd> <tot yyyy-MM-dd> [bestand]';
const DATUM = /^\d{4}-\d{2}-\d{2}$/;

// alleen wat de transacties nodig hebben: geen scheduler, geen MQTT heartbeat en geen health server
@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true }), HeliosModule, GoogleModule],
  providers: [TransactiesWorkflowService, TransactiesVergelijkService, TransactiesMailBuilder]
})
class TransactiesCliModule {}

async function main(args: string[]): Promise<void> {
  const vergelijk = args[0] === '--vergelijk';
  const datums = vergelijk ? args.slice(1, 3) : args.slice(0, 2);
  if (datums.length < (vergelijk ? 2 : 1) || !datums.every((datum) => DATUM.test(datum))) {
    throw new Error(GEBRUIK);
  }

  const app = await NestFactory.createApplicationContext(TransactiesCliModule, { logger: ['log', 'warn', 'error'] });
  try {
    if (vergelijk) {
      const dagen = await app.get(TransactiesVergelijkService).vergelijk(datums[0], datums[1]);
      const typeNamen = new Map((await app.get(TypesService).getTypes(20)).map((type) => [type.ID, type.OMSCHRIJVING ?? String(type.ID)]));
      const rapport = vergelijkingRapport(dagen, typeNamen);
      console.log(`\n${rapport}`);
      if (args[3]) {
        writeFileSync(args[3], `${rapport}\n`);
      }
    } else {
      const workflow = app.get(TransactiesWorkflowService);
      for (const datum of dagen(datums[0], datums[1] ?? datums[0])) {
        await workflow.run(datum);
      }
    }
  } finally {
    await app.close();
  }
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error?.message ?? error);
  process.exit(1);
});
