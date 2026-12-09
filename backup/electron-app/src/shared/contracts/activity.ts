/**
 * Registro de actividad y aviso de incidencias.
 */

import type { UnknownRecord } from './common.js';

export interface ActivityEntry {
  timestamp: string;
  level: 'info' | 'success' | 'warning' | 'error' | 'critical';
  source: string;
  message: string;
  detail?: string;
  context?: UnknownRecord;
}

export type ActivityEntryInput = Omit<ActivityEntry, 'timestamp'> & { timestamp?: string };

export interface AlertConfigStatus {
  configured: boolean;
  encryptionAvailable: boolean;
  url: string;
}
