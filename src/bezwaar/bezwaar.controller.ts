import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { IncomingMessage, ServerResponse } from 'http';
import { HttpRouter } from '../http/http.router';
import { BezwaarFout, BezwaarService } from './bezwaar.service';
import { BezwaarPaginaBuilder } from './bezwaar-pagina.builder';
import { bezwaarUrl } from '../transacties/transacties-mail.builder';

const MAX_BODY = 16 * 1024;

// GET <pad>?LID_GUID=&DATUM= toont de pagina, POST <pad> (formulier) dient het bezwaar in. Het pad is het pad van
// BEZWAAR_URL (bv. /ddwv/bezwaar), zodat de link in de transactie mail zonder omzetten werkt. Op de HTTP listener
// van PORT (zie HealthServer)
@Injectable()
export class BezwaarController implements OnModuleInit {
  private readonly logger = new Logger(BezwaarController.name);

  constructor(
    private readonly router: HttpRouter,
    private readonly service: BezwaarService,
    private readonly builder: BezwaarPaginaBuilder
  ) {}

  onModuleInit(): void {
    const pad = bezwaarPad();
    this.router.register('GET', pad, (req, res, url) => this.toon(res, url));
    this.router.register('POST', pad, (req, res) => this.dienIn(req, res));
    this.logger.log(`Bezwaar pagina op ${pad} (BEZWAAR_URL)`);
  }

  private async toon(res: ServerResponse, url: URL): Promise<void> {
    await this.metFoutpagina(res, async () => {
      const { lid, datum, transacties } = await this.service.laad(url.searchParams.get('LID_GUID'), url.searchParams.get('DATUM'));
      this.html(res, 200, this.builder.buildPagina(lid, datum, transacties));
    });
  }

  private async dienIn(req: IncomingMessage, res: ServerResponse): Promise<void> {
    await this.metFoutpagina(res, async () => {
      const velden = new URLSearchParams(await leesBody(req));
      const lidGuid = velden.get('LID_GUID') ?? '';
      const datum = velden.get('DATUM') ?? '';

      // ACTIE is de knop: intrekken, of indienen (ook zonder ACTIE, bv. Enter in het formulier)
      if (velden.get('ACTIE') === 'intrekken') {
        const { ingetrokken } = await this.service.trekIn(lidGuid, datum);
        return this.html(res, 200, this.builder.buildBericht('Bezwaar ingetrokken',
          `Je bezwaar tegen ${regels(ingetrokken.length)} is ingetrokken. De kosten blijven staan zoals ze zijn berekend.`));
      }

      const { betwist, ingetrokken } = await this.service.dienIn({
        lidGuid,
        datum,
        guids: velden.getAll('GUID'),
        bezwaar: velden.get('BEZWAAR') ?? '',
      });
      this.html(res, 200, this.builder.buildBericht('Bezwaar ingediend',
        `Je bezwaar tegen ${regels(betwist.length)} is ontvangen.` +
        (ingetrokken.length ? ` Je bezwaar tegen ${regels(ingetrokken.length)} is ingetrokken.` : '') +
        ' De DDWV coördinator bekijkt je bezwaar en neemt contact met je op.'));
    });
  }

  // een BezwaarFout als pagina met de bijbehorende status, een andere fout (bv. Helios.js) als 500
  private async metFoutpagina(res: ServerResponse, actie: () => Promise<void>): Promise<void> {
    try {
      await actie();
    } catch (error: any) {
      if (error instanceof BezwaarFout) {
        this.logger.warn(`Bezwaar: ${error.titel} (${error.message})`);
        return this.html(res, error.status, this.builder.buildBericht(error.titel, error.message));
      }
      this.logger.error(`Bezwaar mislukt: ${error?.message ?? error}`, error?.stack);
      this.html(res, 500, this.builder.buildBericht('Er ging iets mis',
        'Je bezwaar kon niet verwerkt worden. Probeer het later opnieuw, of beantwoord de e-mail met de kosten.'));
    }
  }

  private html(res: ServerResponse, status: number, html: string): void {
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(html);
  }
}

// het pad van BEZWAAR_URL zonder / aan het eind, bv. /ddwv/bezwaar; BEZWAAR_URL zonder pad geeft /
export function bezwaarPad(): string {
  return new URL(bezwaarUrl()).pathname.replace(/\/+$/, '') || '/';
}

const regels = (aantal: number) => (aantal === 1 ? '1 regel' : `${aantal} regels`);

async function leesBody(req: IncomingMessage): Promise<string> {
  let tekst = '';
  for await (const deel of req) {
    tekst += deel;
    if (tekst.length > MAX_BODY) {
      throw new BezwaarFout(413, 'Te groot', 'Het formulier is te groot.');
    }
  }
  return tekst;
}
