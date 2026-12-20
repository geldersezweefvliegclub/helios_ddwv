import { Injectable } from '@nestjs/common';
import { APIService, HeliosDatasetResponse } from './api.service';

// Rooster record zoals Helios.js het teruggeeft (OperRoosterDto). Helios.js wijst een record aan met de GUID, niet
// met het ID: opslaan (PUT Rooster/SaveObject) gaat met de GUID
export interface RoosterRecord {
  ID?: number;
  GUID?: string;
  DATUM?: string;
  DDWV?: boolean;
  CLUB_BEDRIJF?: boolean;
  WINTER_WERK?: boolean;
  MIN_SLEEPSTART?: number;
  MIN_LIERSTART?: number;
  OPMERKINGEN?: string | null;
}

// Velden die helios_ddwv in het rooster wijzigt; de GUID wijst het record aan
export interface RoosterUpdate {
  GUID: string;
  DDWV?: boolean;
}

@Injectable()
export class RoosterService {
  constructor(private readonly apiService: APIService) {}

  // Het rooster van één datum. Rooster/GetObject kent alleen ?GUID=, daarom Rooster/GetObjects met een DATUM filter.
  // Per datum bestaat hooguit één (niet verwijderd) rooster; geen rooster geeft null
  async getRooster(datum: string): Promise<RoosterRecord | null> {
    const response = await this.apiService.get<HeliosDatasetResponse<RoosterRecord>>('Rooster/GetObjects', {
      DATUM: datum,
    });
    return response.dataset?.[0] ?? null;
  }

  // De roosterdagen van een periode (begin en eind "yyyy-MM-dd", beide inclusief)
  async getRoosters(beginDatum: string, eindDatum: string): Promise<RoosterRecord[]> {
    const response = await this.apiService.get<HeliosDatasetResponse<RoosterRecord>>('Rooster/GetObjects', {
      BEGIN_DATUM: beginDatum,
      EIND_DATUM: eindDatum,
    });
    return response.dataset ?? [];
  }

  async updateRooster(rooster: RoosterUpdate): Promise<RoosterRecord> {
    return this.apiService.put<RoosterRecord>('Rooster/SaveObject', rooster);
  }
}
