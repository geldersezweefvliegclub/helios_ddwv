import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown, Optional } from '@nestjs/common';
import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import { HttpRouter } from '../http/http.router';
import { HeartbeatService } from './heartbeat.service';
import { healthStatus } from './health';

const STANDAARD_POORT = 3000;

// GET /Health voor een applicatie zonder eigen HTTP server (achtergrondproces): een kleine HTTP listener op
// PORT (standaard 3000, 0 = uit) die GET /Health beantwoordt met het heartbeat bericht (zie health.ts), en de
// routes uit de HttpRouter (zoals /bezwaar). Alle andere verzoeken krijgen 404
@Injectable()
export class HealthServer implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(HealthServer.name);
  private server: Server | undefined;

  constructor(
    private readonly heartbeatService: HeartbeatService,
    @Optional() private readonly router?: HttpRouter
  ) {}

  onApplicationBootstrap(): void {
    const poort = healthPoort();
    if (!poort) {
      this.logger.log('HTTP listener (GET /Health, /bezwaar) staat uit (PORT=0)');
      return;
    }

    this.server = createServer((req, res) => void this.behandel(req, res));
    this.server.on('error', (err: Error) => this.logger.error(`HTTP listener op poort ${poort} niet gestart: ${err.message}`));
    this.server.listen(poort, () => this.logger.log(`HTTP listener: GET http://localhost:${poort}/Health en de bezwaar pagina (BEZWAAR_URL)`));
  }

  // GET /Health, anders een route uit de HttpRouter (zoals /bezwaar), anders 404
  private async behandel(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const pad = url.pathname.replace(/\/+$/, '') || '/';
    const methode = req.method ?? 'GET';
    if (pad.toLowerCase() === '/health') {
      if (methode !== 'GET' && methode !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain', Allow: 'GET, HEAD' }).end('Method not allowed');
        return;
      }
      const bericht = this.heartbeatService.health();
      res.writeHead(healthStatus(bericht), { 'Content-Type': 'application/json' }).end(JSON.stringify(bericht));
      return;
    }

    const handler = this.router?.zoek(methode === 'HEAD' ? 'GET' : methode, pad);
    if (!handler) {
      const bestaat = this.router?.heeftPad(pad);
      res.writeHead(bestaat ? 405 : 404, { 'Content-Type': 'text/plain' }).end(bestaat ? 'Method not allowed' : 'Not found');
      return;
    }
    try {
      await handler(req, res, url);
    } catch (error: any) {
      this.logger.error(`${methode} ${pad} mislukt: ${error?.message ?? error}`, error?.stack);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
      }
      res.end();
    }
  }

  async onApplicationShutdown(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
}

// de poort van de HTTP listener (GET /Health en de routes): PORT, standaard 3000. 0 (of geen getal) zet hem uit
export function healthPoort(): number {
  const waarde = process.env.PORT;
  if (waarde === undefined || waarde.trim() === '') {
    return STANDAARD_POORT;
  }
  const poort = Number(waarde);
  return Number.isInteger(poort) && poort > 0 ? poort : 0;
}
