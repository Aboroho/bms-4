import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiAction, apiQuery } from '@/api/client';

export type GeneralSettings = {
  businessName?: string;
  address?: string;
  phone?: string;
  email?: string;
  logoUrl?: string;
  dateFormat?: string;
  timeFormat?: string;
  numberFormat?: string;
  lowStockThreshold?: number;
  orderAttentionHours?: number;
  defaultDeliveryCharge?: string;
  [key: string]: unknown;
};

export type CatalogueSettings = {
  categories: Array<{ id: string; name: string; slug: string; isActive: boolean; parentId?: string | null; _count?: { products: number; children: number } }>;
  brands: Array<{ id: string; name: string; slug: string; isActive: boolean; _count?: { products: number } }>;
  attributes: Array<{ id: string; name: string; slug: string; isActive: boolean; values: Array<{ id: string; value: string; isActive: boolean }> }>;
};

export type CourierSettingsResponse = {
  paymentSupport: Record<string, boolean>;
  providers: Array<{
    provider: { id: string; name: string; [key: string]: unknown };
    supportsPayments?: boolean;
    account: {
      provider: string;
      isActive: boolean;
      isDefault: boolean;
      apiKey?: string | null;
      secretKey?: string | null;
      baseUrl?: string | null;
      webhookUrl?: string | null;
      webhookSecret?: string | null;
    } | null;
  }>;
  demoAllowed: boolean;
  effective: { provider: string; name: string; source: string } | null;
  webhookPath: string;
  demoWebhookSecret?: string | null;
  demoDeliveryMinutes?: number;
  canManage: boolean;
};

export type CourierEvent = {
  id: string;
  [key: string]: unknown;
};

export const settingsKeys = {
  all: ['settings'] as const,
  general: ['settings', 'general'] as const,
  catalogue: ['settings', 'catalogue'] as const,
  courier: ['settings', 'courier'] as const,
};

export function useGeneralSettings() {
  return useQuery({
    queryKey: settingsKeys.general,
    queryFn: () => apiQuery<GeneralSettings>('settings/general'),
  });
}

export function useSaveGeneralSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: GeneralSettings) => apiAction<unknown>('settings/save-general', input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: settingsKeys.all }),
  });
}

export function useCatalogueSettings() {
  return useQuery({
    queryKey: settingsKeys.catalogue,
    queryFn: () => apiQuery<CatalogueSettings>('settings/catalogue'),
  });
}

function useCatalogueInvalidation() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: settingsKeys.catalogue });
    queryClient.invalidateQueries({ queryKey: ['catalogue'] });
    queryClient.invalidateQueries({ queryKey: ['products'] });
  };
}

export function useCreateCategory() {
  const invalidate = useCatalogueInvalidation();
  return useMutation({
    mutationFn: (input: { name: string; parentId?: string | null; isActive: boolean }) =>
      apiAction<{ id: string }>('settings/create-category', input),
    onSuccess: invalidate,
  });
}

export function useToggleCategory() {
  const invalidate = useCatalogueInvalidation();
  return useMutation({
    mutationFn: (input: { id: string; isActive: boolean }) => apiAction<{ id: string }>('settings/toggle-category', input),
    onSuccess: invalidate,
  });
}

export function useCreateBrand() {
  const invalidate = useCatalogueInvalidation();
  return useMutation({
    mutationFn: (input: { name: string }) => apiAction<{ id: string }>('settings/create-brand', input),
    onSuccess: invalidate,
  });
}

export function useToggleBrand() {
  const invalidate = useCatalogueInvalidation();
  return useMutation({
    mutationFn: (input: { id: string; isActive: boolean }) => apiAction<{ id: string }>('settings/toggle-brand', input),
    onSuccess: invalidate,
  });
}

export function useCreateAttribute() {
  const invalidate = useCatalogueInvalidation();
  return useMutation({
    mutationFn: (input: { name: string; values?: string[] }) => apiAction<{ id: string }>('settings/create-attribute', input),
    onSuccess: invalidate,
  });
}

export function useAddAttributeValue() {
  const invalidate = useCatalogueInvalidation();
  return useMutation({
    mutationFn: (input: { attributeId: string; value: string }) => apiAction<{ id: string }>('settings/add-attribute-value', input),
    onSuccess: invalidate,
  });
}

export function useToggleAttribute() {
  const invalidate = useCatalogueInvalidation();
  return useMutation({
    mutationFn: (input: { id: string; isActive: boolean }) => apiAction<{ id: string }>('settings/toggle-attribute', input),
    onSuccess: invalidate,
  });
}

export function useToggleAttributeValue() {
  const invalidate = useCatalogueInvalidation();
  return useMutation({
    mutationFn: (input: { id: string; isActive: boolean }) => apiAction<{ id: string }>('settings/toggle-attribute-value', input),
    onSuccess: invalidate,
  });
}

export function useCourierSettings() {
  return useQuery({
    queryKey: settingsKeys.courier,
    queryFn: () =>
      apiQuery<{ settings: CourierSettingsResponse; events: CourierEvent[]; demoParcels: CourierEvent[] }>('settings/courier'),
  });
}

export function useSaveCourierAccount() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      provider: 'steadfast' | 'demo' | 'manual';
      isActive?: boolean;
      isDefault?: boolean;
      apiKey?: string | null;
      secretKey?: string | null;
      baseUrl?: string | null;
      webhookUrl?: string | null;
      webhookSecret?: string | null;
      paymentApiPath?: string | null;
    }) => apiAction<{ id: string }>('courier/save-account', input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: settingsKeys.courier }),
  });
}

export function useClearCourierAccount() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (provider: string) => apiAction<{ id: string }>('courier/clear-account', { provider }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: settingsKeys.courier }),
  });
}

export function useRetryWebhookEvent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (eventId: string) => apiAction<{ id: string }>('courier/retry-webhook-event', { eventId }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: settingsKeys.courier }),
  });
}
