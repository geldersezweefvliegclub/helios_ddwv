import { Injectable } from '@nestjs/common';
import { APIService, HeliosDatasetResponse } from './api.service';

// Transactie zoals Helios.js die teruggeeft (TransactieResponse), alleen de velden die helios_ddwv gebruikt
export interface TransactieRecord {
  ID?: number;
  GUID?: string;
  LID_ID?: number;
  TYPE_ID?: number;
  VLIEGDAG?: string | null;
  DDWV?: boolean;
  EENHEDEN?: number | null;
  BEDRAG?: number | null;
  OMSCHRIJVING?: string;
  NAAM?: string | null;   // naam van het lid (GetObjects)
}

// Nieuwe transactie (POST Transacties/SaveObject, CreateOperTransactieDto). BEDRAG is een decimale string ("20.00"),
// VLIEGDAG "yyyy-MM-dd"; INGEVOERD_ID zet Helios.js zelf op het account van helios_ddwv
export interface TransactieNieuw {
  LID_ID: number;
  TYPE_ID: number;
  DDWV: true;
  VLIEGDAG: string;
  EENHEDEN: number;
  BEDRAG: string;
  OMSCHRIJVING: string;
}

@Injectable()
export class TransactiesService {
  constructor(private readonly apiService: APIService) {}

  // de (niet verwijderde) transacties van een vliegdag
  async getTransacties(vliegdag: string): Promise<TransactieRecord[]> {
    const response = await this.apiService.get<HeliosDatasetResponse<TransactieRecord>>('Transacties/GetObjects', {
      VLIEGDAG: vliegdag
    });
    return response.dataset ?? [];
  }

  async addTransactie(transactie: TransactieNieuw): Promise<TransactieRecord> {
    return this.apiService.post<TransactieRecord>('Transacties/SaveObject', transactie);
  }
}
