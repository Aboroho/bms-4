'use client';

import * as React from 'react';
import { toast } from 'sonner';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

/** Shared view-model types and helpers for the Ecommerce admin surfaces. */
export type SiteSummary = { id: string; name: string; slug: string; publicBaseUrl: string | null; isActive: boolean; catalogMode: string; codEnabled: boolean; storeCount: number; credentialCount: number; createdAt: string };
export type StoreOption = { id: string; name: string; code: string; type: string };
export type SiteStore = { storeId: string; name: string; code: string; type: string; isActive: boolean; isOrderStore: boolean };
export type ProductOption = { id: string; title: string; baseSku: string; productType: string; category: { name: string }; isPublished: boolean };
export type Credential = { id: string; label: string; keyPrefix: string; scopes: unknown[]; isTest: boolean; expiresAt: string | null; revokedAt: string | null; lastUsedAt: string | null; createdAt: string };
export type TrackingLog = { id: string; orderId: string; eventType: string; status: string; attempts: number; nextAttemptAt: string; lastHttpStatus: number | null; lastError: string | null; deliveredAt: string | null; createdAt: string };
export type EcommerceTrackingSettingsView = {
  siteId: string;
  meta: { enabled: boolean; pixelId: string | null; accessTokenConfigured: boolean };
  google: { enabled: boolean; measurementId: string | null; apiSecretConfigured: boolean };
  tiktok: { enabled: boolean; pixelId: string | null; accessTokenConfigured: boolean };
  eventToggles: Record<string, boolean>;
  dataMapping: Record<string, unknown>;
  version: number;
  publicTrackingTokenConfigured: boolean;
};
export type EcommerceTrackingEventLog = { id: string; platform: string; eventName: string; eventId: string; status: string; attempts: number; nextAttemptAt: string; lastHttpStatus: number | null; lastError: string | null; deliveredAt: string | null; createdAt: string };
export type EcommerceDeliveryPreview = {
  subtotal: string;
  currency: 'BDT';
  rates: Array<{
    district: string;
    deliveryCharge: string;
    rateSource: 'FREE_SHIPPING_THRESHOLD' | 'TEMPLATE_RATE' | 'DISTRICT_RATE' | 'DEFAULT_RATE';
    templateName?: string;
    templatePriority?: number;
  }>;
};
export type EcommerceDeliveryTemplateInput = { name: string; priority: number; districts: string[]; deliveryCharge: string | number };
export type SiteDetail = {
  id: string;
  name: string;
  slug: string;
  publicBaseUrl: string | null;
  isActive: boolean;
  configuration: null | {
    orderStoreId: string | null;
    allowLowStockOrders: boolean;
    currency: string;
    codEnabled: boolean;
    guestCheckoutEnabled: boolean;
    defaultDeliveryCharge: string;
    freeShippingThreshold: string | null;
    shippingRules: unknown;
    catalogMode: 'ALL_ACTIVE' | 'SELECTED';
    metaFeedEnabled: boolean;
    metaFeedTitle: string | null;
    metaFeedDescription: string | null;
    trackingWebhookUrl: string | null;
    trackingWebhookSecretConfigured: boolean;
    metaFeedTokenConfigured: boolean;
  };
  stores: SiteStore[];
  credentials: Credential[];
  counts: { orders: number; products: number; trackingLogs: number };
};

export function actionError(result: { error: string; fieldErrors?: Record<string, string[]> }) {
  return result.fieldErrors ? Object.values(result.fieldErrors).flat()[0] ?? result.error : result.error;
}

export type ParsedDeliveryRules = { districtCharges: Record<string, string | number>; deliveryChargeTemplates: EcommerceDeliveryTemplateInput[] };

export function parseDeliveryRulesJson(districtChargesJson: string, templatesJson: string): ParsedDeliveryRules | null {
  let districtCharges: unknown;
  try { districtCharges = JSON.parse(districtChargesJson || '{}'); } catch { toast.error('District charges must be valid JSON.'); return null; }
  if (!districtCharges || typeof districtCharges !== 'object' || Array.isArray(districtCharges)) {
    toast.error('District charges must be a JSON object.');
    return null;
  }
  let deliveryChargeTemplates: unknown;
  try { deliveryChargeTemplates = JSON.parse(templatesJson || '[]'); } catch { toast.error('Delivery-charge templates must be valid JSON.'); return null; }
  if (!Array.isArray(deliveryChargeTemplates)) {
    toast.error('Delivery-charge templates must be a JSON array.');
    return null;
  }
  return {
    districtCharges: districtCharges as Record<string, string | number>,
    deliveryChargeTemplates: deliveryChargeTemplates as EcommerceDeliveryTemplateInput[],
  };
}

export function SectionCard({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return <Card><CardHeader><CardTitle className="text-base">{title}</CardTitle>{description ? <CardDescription>{description}</CardDescription> : null}</CardHeader><CardContent>{children}</CardContent></Card>;
}
