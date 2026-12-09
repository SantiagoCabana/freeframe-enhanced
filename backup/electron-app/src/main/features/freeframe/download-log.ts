const activityLog = require('../../core/activity-log');

export type LogContext = Record<string, string | number | boolean | null>;

/**
 * Single entry point for download traces. The activity log already hides tokens,
 * bearer headers and every query string, so addresses are logged by host and path
 * to keep the report useful without leaking a signature.
 */
const SOURCE = 'Descarga';

export function logInfo(message: string, detail?: string | null, context?: LogContext): void {
  activityLog.info(SOURCE, message, detail ?? null, context ?? null);
}

export function logWarning(message: string, detail?: string | null, context?: LogContext): void {
  activityLog.warning(SOURCE, message, detail ?? null, context ?? null);
}

export function logError(message: string, detail?: string | null, context?: LogContext): void {
  activityLog.error(SOURCE, message, detail ?? null, context ?? null);
}

export function logSuccess(message: string, detail?: string | null, context?: LogContext): void {
  activityLog.success(SOURCE, message, detail ?? null, context ?? null);
}
