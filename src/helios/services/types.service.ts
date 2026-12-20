import { Injectable } from '@nestjs/common';
import { APIService, HeliosDatasetResponse } from './api.service';

// Type zoals Types/GetObjects het teruggeeft (GetRefTypesResponse); BEDRAG is een getal
export interface TypeRecord {
  ID: number;
  GROEP?: number;
  OMSCHRIJVING?: string;
  BEDRAG?: number | null;
}

@Injectable()
export class TypesService {
  constructor(private readonly apiService: APIService) {}

  async getTypes(groep: number): Promise<TypeRecord[]> {
    const response = await this.apiService.get<HeliosDatasetResponse<TypeRecord>>('Types/GetObjects', { GROEP: groep });
    return response.dataset ?? [];
  }
}
