import { foutmailOntvanger } from '../../common/email.config';
import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { GoogleService } from '../../google/google.service';
import { buildErrorMail } from '../../common/error-mail.builder';

export interface HeliosDatasetResponse<T> {
  totaal?: number;
  dataset: T[];
  hash?: string;
}
export interface KeyValueArray {
  [key: string]: string | number | boolean | undefined;
}

const REFRESH_COOKIE = 'Refresh';   // naam van de cookie met het refresh token (Helios.js LoginController)

const TOKEN_MARGE_MS = 30_000;   // token 30 seconden voor het verlopen al als verlopen beschouwen

// Verloopmoment (ms) uit de exp claim van een JWT, null als het token geen leesbare exp heeft
function leesVerloopmoment(token: string): number | null {
  try {
    const exp = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).exp;
    return typeof exp === 'number' ? exp * 1000 : null;
  } catch {
    return null;
  }
}

@Injectable()
export class APIService {
  private readonly logger = new Logger(APIService.name);
  private readonly url: string;
  private bearerToken?: string;
  private tokenVerlooptOp: number | null = null;   // verloopmoment van het access token (ms), uit de JWT

  // Het refresh token. Helios.js stuurt het als httpOnly cookie mee met Login/Login en Login/refresh; een browser
  // bewaart die cookie zelf, wij bewaren hem hier en sturen hem mee met Login/refresh (zie vernieuwToken)
  private refreshCookie?: string;

  // volledig opnieuw inloggen (LoginService.forceerLogin), wordt door de LoginService geregistreerd
  private herlogin?: () => Promise<boolean>;

  // lopend herstel van de sessie, gedeeld door gelijktijdige aanroepen die allemaal een 401 kregen
  private herstel: Promise<boolean> | null = null;

  constructor(private readonly googleService: GoogleService) {
    // url van de Helios.js api (HELIOS_URL in .env)
    const url = process.env.HELIOS_URL;
    if (!url) {
      throw new Error('HELIOS_URL niet gezet');
    }
    this.url = url.endsWith('/') ? url : `${url}/`;
  }

  // opslaan van het token dat we met inloggen hebben verkregen; zonder token ook het refresh token vergeten
  async setBearerToken(token?: string): Promise<void> {
    this.zetToken(token);
    if (!token) {
      this.refreshCookie = undefined;
    }
  }

  // Hebben we een access token dat nog niet verlopen is? Een verlopen token wordt hier vergeten (het refresh token
  // niet, daarmee kan de sessie nog vernieuwd worden).
  hasBearerToken(): boolean {
    this.tokenVerlopen();
    return !!this.bearerToken;
  }

  // Is het token verlopen (of verloopt het binnen TOKEN_MARGE_MS)? Dan het token vergeten en true teruggeven.
  private tokenVerlopen(): boolean {
    if (!this.bearerToken || this.tokenVerlooptOp === null || Date.now() < this.tokenVerlooptOp - TOKEN_MARGE_MS) {
      return false;
    }
    this.bearerToken = undefined;
    this.tokenVerlooptOp = null;
    this.logger.verbose('Access token verlopen');
    return true;
  }

  // Token opslaan, met het verloopmoment uit de exp claim van de JWT (Helios.js tekent hem, wij lezen hem alleen)
  private zetToken(token?: string): void {
    this.bearerToken = token || undefined;
    this.tokenVerlooptOp = token ? leesVerloopmoment(token) : null;
  }

  setHerlogin(herlogin: () => Promise<boolean>): void {
    this.herlogin = herlogin;
  }

  // Nieuw access token ophalen met het refresh token (POST Login/refresh), zoals Pegasus dat ook doet. Helios.js
  // geeft daarbij ook een nieuw refresh token (sliding expiry), dus zolang we regelmatig vernieuwen blijven we
  // ingelogd zonder opnieuw met inlognaam en wachtwoord in te loggen. Een mislukte poging is geen fout (geen
  // foutmail): de aanroeper logt dan opnieuw in.
  async vernieuwToken(): Promise<boolean> {
    if (!this.refreshCookie) {
      return false;
    }
    try {
      const response = await fetch(new URL('Login/refresh', this.url), {
        method: 'POST',
        headers: { Cookie: `${REFRESH_COOKIE}=${this.refreshCookie}` }
      });
      if (!response.ok) {
        this.logger.warn(`Token vernieuwen mislukt: ${response.status} ${response.headers.get('X-Error-Message') || ''}`);
        return false;
      }
      this.bewaarRefreshCookie(response);
      const login = await response.json() as { Authentication?: { AccessToken?: string } };
      const token = login?.Authentication?.AccessToken;
      if (!token) {
        this.logger.warn('Token vernieuwen mislukt: Login/refresh gaf geen access token');
        return false;
      }
      this.zetToken(token);
      this.logger.verbose('Token vernieuwd');
      return true;
    } catch (error: any) {
      this.logger.warn(`Token vernieuwen mislukt: ${error?.message ?? error}`);
      return false;
    }
  }

  // Het access token is verlopen of ongeldig (401): eerst vernieuwen met het refresh token, lukt dat niet dan
  // volledig opnieuw inloggen. Gelijktijdige aanroepen delen één poging.
  private herstelSessie(): Promise<boolean> {
    if (!this.herstel) {
      this.herstel = (async () => {
        if (await this.vernieuwToken()) {
          return true;
        }
        this.logger.warn('Helios-sessie verlopen, opnieuw inloggen...');
        return this.herlogin ? await this.herlogin() : false;
      })().finally(() => this.herstel = null);
    }
    return this.herstel;
  }

  // De Refresh cookie uit het antwoord van Login/Login of Login/refresh bewaren
  private bewaarRefreshCookie(response: Response): void {
    const cookies: string[] = response.headers.getSetCookie?.() ?? [];
    for (const cookie of cookies) {
      const [naamWaarde] = cookie.split(';');
      const idx = naamWaarde.indexOf('=');
      if (idx > 0 && naamWaarde.substring(0, idx).trim() === REFRESH_COOKIE) {
        this.refreshCookie = naamWaarde.substring(idx + 1).trim();
      }
    }
  }

  async get<T>(endpoint: string, params?: KeyValueArray, headers?: Headers): Promise<T> {
    return this.requestJson<T>('GET', endpoint, undefined, params, headers);
  }

  async post<T>(endpoint: string, body: unknown, params?: KeyValueArray): Promise<T> {
    return this.requestJson<T>('POST', endpoint, JSON.stringify(body), params, this.jsonHeaders());
  }

  // POST naar een endpoint dat geen inhoud teruggeeft (bv. 202), dan is er geen JSON om te lezen
  async postZonderAntwoord(endpoint: string, body: unknown): Promise<void> {
    await this.request('POST', endpoint, JSON.stringify(body), undefined, this.jsonHeaders());
  }

  async put<T>(endpoint: string, body: unknown, params?: KeyValueArray): Promise<T> {
    return this.requestJson<T>('PUT', endpoint, JSON.stringify(body), params, this.jsonHeaders());
  }

  private async requestJson<T>(
    method: string,
    endpoint: string,
    body?: BodyInit,
    params?: KeyValueArray,
    headers?: Headers
  ): Promise<T> {
    const response = await this.request(method, endpoint, body, params, headers);
    return response.json() as Promise<T>;
  }

  private jsonHeaders(): Headers {
    return new Headers({ 'Content-Type': 'application/json' });
  }

  // Verstuur het request met het bearer token. Krijgen we een 401 terwijl we ons eigen token meestuurden, dan de
  // sessie herstellen (vernieuwen of opnieuw inloggen) en het request één keer opnieuw versturen. Zo'n opgeloste 401
  // levert geen foutmail op. Niet voor de Login/ endpoints zelf en niet als de aanroeper zelf een Authorization
  // header meegeeft (Basic auth bij inloggen).
  private async request(
    method: string,
    endpoint: string,
    body?: BodyInit,
    params?: KeyValueArray,
    headers?: Headers
  ): Promise<Response> {
    const apiHeaders = headers ?? new Headers();
    const loginEndpoint = endpoint.toLowerCase().startsWith('login/');
    // verlopen token (of herstel al bezig): eerst de sessie herstellen (vernieuwen of opnieuw inloggen), scheelt een 401
    if (!apiHeaders.has('Authorization') && !loginEndpoint && (this.tokenVerlopen() || this.herstel)) {
      await this.herstelSessie();
    }
    const eigenBearer = !apiHeaders.has('Authorization') && !!this.bearerToken;
    const verstuurdToken = this.bearerToken;
    if (eigenBearer) {
      apiHeaders.set('Authorization', `Bearer ${this.bearerToken}`);
    }

    const url = new URL(endpoint, this.url);
    Object.entries(params ?? {}).forEach(([key, value]) => {
      if (value !== undefined) {
        url.searchParams.set(key, String(value));
      }
    });

    this.logger.verbose(`${method} ${url.toString()}`);

    let response = await this.verstuur(method, url, apiHeaders, body);
    if (loginEndpoint) {
      this.bewaarRefreshCookie(response);
    }

    // is het token intussen al vernieuwd (door een gelijktijdige aanroep), dan direct opnieuw proberen
    if (response.status === 401 && eigenBearer && !loginEndpoint &&
        (this.bearerToken !== verstuurdToken || await this.herstelSessie())) {
      this.logger.verbose(`Opnieuw: ${method} ${url.toString()}`);
      apiHeaders.set('Authorization', `Bearer ${this.bearerToken}`);
      response = await this.verstuur(method, url, apiHeaders, body);
    }

    if (!response.ok) {
      await this.handleError(response, url.toString());
    }
    return response;
  }

  // Alleen fetch zelf: een netwerkfout of ander exception wordt gelogd, gemaild en als HttpException gegooid. Een
  // foutstatus van Helios.js wordt daarna apart afgehandeld door handleError, zodat de status en de foutmelding niet
  // verloren gaan
  private async verstuur(method: string, url: URL, headers: Headers, body?: BodyInit): Promise<Response> {
    try {
      return await fetch(url, {
        method,
        headers,
        body,
        credentials: 'include'
      });
    } catch (error: any) {
      const errorMessage = `API call to ${method} ${url.toString()} failed with an exception: ${error.message}`;
      this.logger.error(errorMessage, error.stack);
      await this.sendErrorMail('helios_ddwv API Exception', errorMessage);
      throw new HttpException(errorMessage, HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  // logt een foutstatus van Helios.js, mailt DDWV_ERROR_EMAIL (standaard ict@gezc.org) en gooit een HttpException met dezelfde status en melding
  private async handleError(response: Response, url: string): Promise<never> {
    const description = response.headers.get('X-Error-Message') || '';
    const errorMessage = `API call failed with status ${response.status} ${response.statusText} for ${url}. Description: ${description}`;
    this.logger.error(errorMessage);
    await this.sendErrorMail('helios_ddwv API Error', errorMessage);
    throw new HttpException(errorMessage, response.status || HttpStatus.INTERNAL_SERVER_ERROR);
  }

  // Een foutmail die zelf niet verstuurd kan worden (bv. Gmail onbereikbaar) wordt alleen gelogd, zodat de
  // oorspronkelijke fout (de HttpException) niet verloren gaat
  private async sendErrorMail(subject: string, message: string): Promise<void> {
    const to = foutmailOntvanger();
    try {
      await this.googleService.sendHtmlEmail({
        to,
        subject,
        html: buildErrorMail(subject, message)
      });
    } catch (error: any) {
      this.logger.error(`Foutmail naar ${to} niet verstuurd: ${error?.message ?? error}`);
    }
  }
}
