import { Injectable } from '@nestjs/common';
import { APIService, HeliosDatasetResponse } from './api.service';

// Aanmelding zoals AanwezigLeden/GetObjects die teruggeeft (GetObjectsOperAanwezigLedenResponse), alleen de velden
// die helios_ddwv gebruikt. Van het lid geeft Helios.js NAAM, EMAIL en LIDTYPE_ID mee, geen VOORNAAM
export interface AanwezigLidRecord {
  ID?: number;
  GUID?: string;
  DATUM?: string;
  LID_ID?: number;
  VELD_ID?: number | null;
  NAAM?: string;
  EMAIL?: string | null;
  LIDTYPE_ID?: number;
  VOORAANMELDING?: boolean;   // zelf vooraf aangemeld; false: aangemeld bij het invoeren van de starttijd
}

@Injectable()
export class AanwezigLedenService {
  constructor(private readonly apiService: APIService) {}

  async getAanmeldingenVoorVeld(
    beginDatum: string,
    eindDatum: string,
    veldId: number
  ): Promise<HeliosDatasetResponse<AanwezigLidRecord>> {
    return this.apiService.get<HeliosDatasetResponse<AanwezigLidRecord>>('AanwezigLeden/GetObjects', {
      BEGIN_DATUM: beginDatum,
      EIND_DATUM: eindDatum,
      VLIEGVELD: veldId
    });
  }
}
