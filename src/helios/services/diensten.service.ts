import { Injectable } from '@nestjs/common';
import { APIService, HeliosDatasetResponse } from './api.service';

// Dienst zoals Diensten/GetObjects die teruggeeft (GetOperDienstenResponse), alleen de velden die helios_ddwv
// gebruikt. LID_ID is het ID van het lid (Helios.js geeft geen LID_GUID mee), NAAM de naam van het lid
export interface DienstRecord {
  ID?: number;
  GUID?: string;
  TYPE_DIENST_ID?: number;
  TYPE_DIENST?: string | null;
  LID_ID?: number;
  NAAM?: string | null;
}

@Injectable()
export class DienstenService {
  constructor(private readonly apiService: APIService) {}

  async getDiensten(datum: string): Promise<DienstRecord[]> {
    const response = await this.apiService.get<HeliosDatasetResponse<DienstRecord>>('Diensten/GetObjects', {
      DATUM: datum
    });
    return response.dataset ?? [];
  }
}
