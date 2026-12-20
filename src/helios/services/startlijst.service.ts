import { Injectable } from '@nestjs/common';
import { APIService, HeliosDatasetResponse } from './api.service';

// Start zoals Startlijst/GetObjects die teruggeeft (GetObjectsOperStartlijstResponse), alleen de velden die
// helios_ddwv gebruikt. STARTTIJD is "HH:mm" of null (niet gestart)
export interface StartRecord {
  ID?: number;
  DATUM?: string;
  STARTTIJD?: string | null;
  STARTMETHODE_ID?: number | null;
  VLIEGER_ID?: number | null;
  INZITTENDE_ID?: number | null;
  VELD_ID?: number | null;
  VLIEGER_LIDTYPE_ID?: number | null;
}

@Injectable()
export class StartlijstService {
  constructor(private readonly apiService: APIService) {}

  // alle (niet verwijderde) starts van één datum
  async getStarts(datum: string): Promise<StartRecord[]> {
    const response = await this.apiService.get<HeliosDatasetResponse<StartRecord>>('Startlijst/GetObjects', {
      DATUM: datum
    });
    return response.dataset ?? [];
  }
}
