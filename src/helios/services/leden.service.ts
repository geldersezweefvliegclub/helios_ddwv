import { Injectable } from '@nestjs/common';
import { APIService, HeliosDatasetResponse } from './api.service';

// Lid zoals Leden/GetObjects het teruggeeft (GetObjectsRefLedenResponse), alleen de velden die helios_ddwv gebruikt
export interface LidRecord {
  ID?: number;
  GUID?: string;
  VOORNAAM?: string | null;
  NAAM?: string;
  EMAIL?: string | null;
  GMAIL?: string | null;          // gebruikersnaam van het Google Workspace account (deel vóór de @)
  GMAIL_VOORKEUR?: boolean;       // true: mail naar het GMAIL adres, false: naar EMAIL (zie lid-email.ts)
  GOOGLE_LICENTIE?: boolean;      // false: Google account zonder mailbox
  LIDTYPE_ID?: number;
}

@Injectable()
export class LedenService {
  constructor(private readonly apiService: APIService) {}

  // Eén lid op GUID, uit de ledenlijst; undefined als de GUID niet bestaat. Niet met Leden/GetObject?GUID=: een
  // onbekende GUID (bv. een verkeerde link naar /bezwaar) geeft daar 404, en dan een foutmail
  async getLidOpGuid(guid: string): Promise<LidRecord | undefined> {
    const zoek = guid.toLowerCase();
    return [...(await this.getLedenPerId()).values()].find((lid) => lid.GUID?.toLowerCase() === zoek);
  }

  // Alle leden op ID. Een dienst noemt het lid met LID_ID, maar Leden/GetObject kent alleen ?GUID= (en Leden/GetObjects
  // filtert niet op ID), daarom de ledenlijst ophalen en daarin zoeken: één aanroep per run, ook bij veel diensten
  async getLedenPerId(): Promise<Map<number, LidRecord>> {
    const response = await this.apiService.get<HeliosDatasetResponse<LidRecord>>('Leden/GetObjects', {});
    const perId = new Map<number, LidRecord>();
    for (const lid of response.dataset ?? []) {
      if (typeof lid.ID === 'number') {
        perId.set(lid.ID, lid);
      }
    }
    return perId;
  }
}
