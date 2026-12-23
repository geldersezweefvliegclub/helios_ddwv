import { Injectable } from '@nestjs/common';
import { APIService } from './api.service';

@Injectable()
export class FacturenService {
  constructor(private readonly apiService: APIService) {}

  // Hetzelfde endpoint als de knop Uploaden in Pegasus: Helios.js zet de niet gefactureerde, niet betwiste transacties
  // van het lid op die vliegdag als factuur op de MQTT bus. helios-sync maakt de factuur aan in e-Boekhouden en zet het
  // factuurnummer in EXT_REF. Antwoord: 202 zonder inhoud; 404 als er niets te factureren is
  async uploadTransactieFactuur(lidGuid: string, vliegdag: string): Promise<void> {
    await this.apiService.postZonderAntwoord('Facturen/UploadTransactieFactuur', { LID_GUID: lidGuid, DATUM: vliegdag });
  }
}
