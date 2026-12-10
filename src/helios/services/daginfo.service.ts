import { Injectable } from '@nestjs/common';
import { APIService, HeliosDatasetResponse } from './api.service';

// Daginfo record zoals Helios.js het teruggeeft (OperDagInfoDto), alleen de velden die helios_ddwv gebruikt
export interface DaginfoRecord {
  ID?: number;
  GUID?: string;
  DATUM?: string;
  STARTMETHODE_ID?: number | null;
  CLUB_BEDRIJF?: boolean;
  VELD_ID?: number | null;
  DDWV?: boolean;
}

// Nieuwe daginfo (POST Daginfo/SaveObject)
export interface DaginfoNieuw {
  DATUM: string;
  STARTMETHODE_ID?: number;
  CLUB_BEDRIJF?: boolean;
  VELD_ID?: number;
  DDWV?: boolean;
}

// Wijziging van een bestaande daginfo (PUT Daginfo/SaveObject); de GUID wijst het record aan
export interface DaginfoUpdate {
  GUID: string;
  STARTMETHODE_ID?: number;
  CLUB_BEDRIJF?: boolean;
  VELD_ID?: number;
  DDWV?: boolean;
}

@Injectable()
export class DaginfoService {
  constructor(private readonly apiService: APIService) {}

  // De daginfo van één datum, of null als die er (nog) niet is. Daginfo/GetObjects met een DATUM filter geeft dan een
  // lege lijst; Daginfo/GetObject?DATUM= zou een 404 geven, en dus een foutmail terwijl er niets mis is
  async getDaginfo(datum: string): Promise<DaginfoRecord | null> {
    const response = await this.apiService.get<HeliosDatasetResponse<DaginfoRecord>>('Daginfo/GetObjects', {
      DATUM: datum
    });
    return response.dataset?.[0] ?? null;
  }

  async addDaginfo(daginfo: DaginfoNieuw): Promise<DaginfoRecord> {
    return this.apiService.post<DaginfoRecord>('Daginfo/SaveObject', daginfo);
  }

  async updateDaginfo(daginfo: DaginfoUpdate): Promise<DaginfoRecord> {
    return this.apiService.put<DaginfoRecord>('Daginfo/SaveObject', daginfo);
  }
}
