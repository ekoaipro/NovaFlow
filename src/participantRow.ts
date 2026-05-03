/**
 * Rich participant export row (CRM-style), aligned with common JSON exports.
 * Bridge fills WhatsApp-native fields; popup may add country / formatted phone via libphonenumber.
 */
export interface ParticipantExportRow {
  wa_id: string;
  phone_number: string;
  formatted_phone: string;
  country_code: string;
  country_name: string;
  saved_name: string;
  public_name: string;
  is_my_contact: boolean;
  is_business: boolean;
  is_admin: boolean;
  labels: string[];
  /** When merging exports from several groups */
  source_group_id?: string;
  source_group_name?: string;
}
