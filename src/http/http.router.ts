import { Global, Injectable, Module } from '@nestjs/common';
import { IncomingMessage, ServerResponse } from 'http';

export type HttpHandler = (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<void>;

// Routes van de HTTP listener op PORT (zie HealthServer) naast GET /Health. Een module registreert zijn routes
// bij het opstarten (onModuleInit); het pad is niet hoofdlettergevoelig
@Injectable()
export class HttpRouter {
  private readonly routes = new Map<string, HttpHandler>();

  register(methode: string, pad: string, handler: HttpHandler): void {
    this.routes.set(`${methode.toUpperCase()} ${pad.toLowerCase()}`, handler);
  }

  // de handler van de route, undefined als er geen route is voor deze methode en dit pad
  zoek(methode: string, pad: string): HttpHandler | undefined {
    return this.routes.get(`${methode.toUpperCase()} ${pad.toLowerCase()}`);
  }

  // is er een route voor dit pad met een andere methode (dan 405 in plaats van 404)
  heeftPad(pad: string): boolean {
    const zoek = ` ${pad.toLowerCase()}`;
    return [...this.routes.keys()].some((sleutel) => sleutel.endsWith(zoek));
  }
}

@Global()
@Module({
  providers: [HttpRouter],
  exports: [HttpRouter],
})
export class HttpModule {}
