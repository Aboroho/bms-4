import 'server-only';
import { DomainError } from '@/lib/errors';
import { CourierIntegrationError } from '@/integrations/courier/types';

export function integrationDomainError(providerName: string, error: CourierIntegrationError): DomainError {
  const code = error.code ?? (error.status ? `COURIER_HTTP_${error.status}` : 'COURIER_BOOKING_FAILED');
  return new DomainError(`${providerName}: ${error.message}`, code, {
    fieldErrors: error.fieldErrors,
    details: { httpStatus: error.status, retryable: error.retryable, providerCode: error.code },
  });
}
