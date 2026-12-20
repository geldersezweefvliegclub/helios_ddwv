import { Injectable, Logger } from '@nestjs/common';
import { LoginService } from '../helios/services/login.service';
import { RoosterService } from '../helios/services/rooster.service';
import { TransactieRecord, TransactiesService } from '../helios/services/transacties.service';
import { LedenService } from '../helios/services/leden.service';
import { isTariefTransactie, TransactiesWorkflowService } from './transacties-workflow.service';
import { toYmd } from '../common/date.util';

// eenheden en bedrag van één lid en één type op één vliegdag (meerdere transacties opgeteld)
export interface Boeking { eenheden: number; bedrag: number }

export interface Verschil {
  lidId: number;
  naam: string;
  typeId: number;
  nieuw: Boeking | null;      // berekend door helios_ddwv
  database: Boeking | null;   // in Helios (niet verwijderd)
}

export interface DagVergelijking {
  datum: string;
  ddwv: boolean;
  clubBedrijf: boolean;
  aantalNieuw: number;
  aantalDatabase: number;
  totaalNieuw: number;
  totaalDatabase: number;
  verschillen: Verschil[];
  opmerking?: string;
}

const sleutel = (lidId: number, typeId: number) => `${lidId}/${typeId}`;
const bedrag = (waarde: unknown) => Math.round(Number(waarde ?? 0) * 100) / 100;

// Berekent de DDWV transacties van een periode met de nieuwe implementatie en vergelijkt ze met de transacties die
// al in Helios staan (aangemaakt door DDWV.MaakTransacties in PHP). Boekt niets: alleen lezen.
@Injectable()
export class TransactiesVergelijkService {
  private readonly logger = new Logger(TransactiesVergelijkService.name);

  constructor(
    private readonly loginService: LoginService,
    private readonly roosterService: RoosterService,
    private readonly transactiesService: TransactiesService,
    private readonly ledenService: LedenService,
    private readonly workflow: TransactiesWorkflowService
  ) {}

  // vergelijkt iedere dag van de periode (begin en eind "yyyy-MM-dd", inclusief) die een DDWV dag is of waarop al
  // DDWV transacties staan
  async vergelijk(beginDatum: string, eindDatum: string): Promise<DagVergelijking[]> {
    await this.loginService.login();
    const roosters = new Map((await this.roosterService.getRoosters(beginDatum, eindDatum))
      .filter((rooster) => rooster.DATUM)
      .map((rooster) => [rooster.DATUM!.slice(0, 10), rooster]));
    const namen = new Map([...(await this.ledenService.getLedenPerId())].map(([id, lid]) => [id, lid.NAAM ?? '']));

    const resultaat: DagVergelijking[] = [];
    for (const datum of dagen(beginDatum, eindDatum)) {
      const rooster = roosters.get(datum);
      const database = (await this.transactiesService.getTransacties(datum)).filter(isTariefTransactie);
      if (rooster?.DDWV !== true && database.length === 0) {
        continue;
      }

      let opmerking: string | undefined;
      let nieuw: TransactieRecord[] = [];
      if (!rooster) {
        opmerking = 'geen rooster';
      } else if (rooster.DDWV !== true) {
        opmerking = 'geen DDWV dag in het rooster, wel transacties in de database';
      } else {
        const berekening = await this.workflow.berekenTransacties(datum, rooster);
        if (berekening.ontbrekendeTarieven.length > 0) {
          opmerking = `tarieven ${berekening.ontbrekendeTarieven.join(', ')} ontbreken`;
        }
        nieuw = berekening.transacties.map((transactie) => ({ ...transactie, BEDRAG: Number(transactie.BEDRAG) }));
      }

      database.forEach((transactie) => {
        if (transactie.LID_ID !== undefined && transactie.NAAM) namen.set(transactie.LID_ID, transactie.NAAM);
      });
      const dag: DagVergelijking = {
        datum,
        ddwv: rooster?.DDWV === true,
        clubBedrijf: rooster?.CLUB_BEDRIJF === true,
        aantalNieuw: nieuw.length,
        aantalDatabase: database.length,
        totaalNieuw: bedrag(nieuw.reduce((som, t) => som + bedrag(t.BEDRAG), 0)),
        totaalDatabase: bedrag(database.reduce((som, t) => som + bedrag(t.BEDRAG), 0)),
        verschillen: this.verschillen(nieuw, database, namen),
        opmerking,
      };
      this.logger.log(`${datum}: nieuw ${dag.aantalNieuw} (€ ${dag.totaalNieuw.toFixed(2)}), database ${dag.aantalDatabase} ` +
        `(€ ${dag.totaalDatabase.toFixed(2)}), ${dag.verschillen.length} verschillen`);
      resultaat.push(dag);
    }
    return resultaat;
  }

  private verschillen(nieuw: TransactieRecord[], database: TransactieRecord[], namen: Map<number, string>): Verschil[] {
    const nieuwPer = perLidEnType(nieuw);
    const databasePer = perLidEnType(database);
    const verschillen: Verschil[] = [];
    for (const key of new Set([...nieuwPer.keys(), ...databasePer.keys()])) {
      const n = nieuwPer.get(key) ?? null;
      const d = databasePer.get(key) ?? null;
      if (n && d && n.eenheden === d.eenheden && n.bedrag === d.bedrag) {
        continue;
      }
      const [lidId, typeId] = key.split('/').map(Number);
      verschillen.push({ lidId, naam: namen.get(lidId) ?? '', typeId, nieuw: n, database: d });
    }
    return verschillen.sort((a, b) => a.naam.localeCompare(b.naam) || a.typeId - b.typeId);
  }
}

function perLidEnType(transacties: TransactieRecord[]): Map<string, Boeking> {
  const result = new Map<string, Boeking>();
  for (const transactie of transacties) {
    const key = sleutel(transactie.LID_ID ?? 0, transactie.TYPE_ID ?? 0);
    const boeking = result.get(key) ?? { eenheden: 0, bedrag: 0 };
    boeking.eenheden += transactie.EENHEDEN ?? 1;
    boeking.bedrag = bedrag(boeking.bedrag + bedrag(transactie.BEDRAG));
    result.set(key, boeking);
  }
  return result;
}

// alle dagen van begin tot en met eind als "yyyy-MM-dd"
export function dagen(beginDatum: string, eindDatum: string): string[] {
  const result: string[] = [];
  const dag = new Date(`${beginDatum}T12:00:00`);
  const eind = new Date(`${eindDatum}T12:00:00`);
  while (dag <= eind) {
    result.push(toYmd(dag));
    dag.setDate(dag.getDate() + 1);
  }
  return result;
}

// tekstrapport van de vergelijking
export function vergelijkingRapport(dagen: DagVergelijking[], typeNamen: Map<number, string> = new Map()): string {
  const boeking = (b: Boeking | null) => (b ? `${b.eenheden}× € ${b.bedrag.toFixed(2)}` : '-');
  const regels: string[] = [];
  const gelijk = dagen.filter((dag) => dag.verschillen.length === 0 && !dag.opmerking);
  regels.push(`Vergeleken dagen: ${dagen.length}, gelijk: ${gelijk.length}, met verschillen: ${dagen.length - gelijk.length}`);
  regels.push(`Totaal nieuw € ${dagen.reduce((s, d) => s + d.totaalNieuw, 0).toFixed(2)} (${dagen.reduce((s, d) => s + d.aantalNieuw, 0)} transacties), ` +
    `database € ${dagen.reduce((s, d) => s + d.totaalDatabase, 0).toFixed(2)} (${dagen.reduce((s, d) => s + d.aantalDatabase, 0)} transacties)`);
  for (const dag of dagen) {
    if (dag.verschillen.length === 0 && !dag.opmerking) {
      continue;
    }
    regels.push('');
    regels.push(`${dag.datum}${dag.clubBedrijf ? ' (clubbedrijf)' : ''}${dag.opmerking ? ` — ${dag.opmerking}` : ''}: ` +
      `nieuw € ${dag.totaalNieuw.toFixed(2)}, database € ${dag.totaalDatabase.toFixed(2)}`);
    for (const v of dag.verschillen) {
      const type = typeNamen.get(v.typeId) ?? String(v.typeId);
      regels.push(`  ${v.naam || `lid ${v.lidId}`} (${v.lidId}), ${type}: nieuw ${boeking(v.nieuw)}, database ${boeking(v.database)}`);
    }
  }
  return regels.join('\n');
}
