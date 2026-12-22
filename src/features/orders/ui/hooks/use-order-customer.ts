'use client';

import * as React from 'react';
import type { CustomerMatch, PendingOrderMatch } from '@/features/customers/server';
import { canonicalDistrict, isUpazilaOf } from '@/lib/geo/bd-locations';
import type { ExchangeContext, OrderFormInitial } from '@/features/orders/ui/forms/order-form-schema';
import { can } from '@/lib/auth/authorize';

export type CustomerDraft = {
  id: string | null;
  name: string;
  phone: string;
  altPhone: string;
  address: string;
  district: string;
  upazila: string;
  note: string;
  saveCustomer: boolean;
};

type CustomerHookDeps = {
  initial?: OrderFormInitial;
  exchange?: ExchangeContext | null;
  setErrors: React.Dispatch<React.SetStateAction<Record<string, string>>>;
};

/**
 * Customer side of the order form: the draft fields, the matched profile the
 * panel shows, and the duplicate-open-order check that must never be silent.
 */
export function useOrderCustomer({ initial, exchange, setErrors }: CustomerHookDeps) {
  // A second order on the same phone is usually a mistake, occasionally a
  // genuine repeat sale. It is never silent: staff see the open order first.
  const [pendingOrders, setPendingOrders] = React.useState<PendingOrderMatch[] | null>(null);
  const [checkingPending, setCheckingPending] = React.useState(false);
  const [pendingDialogOpen, setPendingDialogOpen] = React.useState(false);
  const [customer, setCustomer] = React.useState<CustomerDraft>({
    id: (initial?.customer.id ?? exchange?.customer.id ?? null) as string | null,
    name: initial?.customer.name ?? exchange?.customer.name ?? '',
    phone: initial?.customer.phone ?? exchange?.customer.phone ?? '',
    altPhone: initial?.customer.altPhone ?? exchange?.customer.altPhone ?? '',
    address: initial?.customer.address ?? exchange?.customer.address ?? '',
    district: initial?.customer.district ?? exchange?.customer.district ?? '',
    upazila: initial?.customer.upazila ?? exchange?.customer.upazila ?? '',
    note: initial?.customer.note ?? exchange?.customer.note ?? '',
    saveCustomer: true,
  });
  // Keep the whole profile (not just its id) so the panel can show *which*
  // customer is attached: name, code and order history, not a bare flag.
  const [selectedCustomer, setSelectedCustomer] = React.useState<CustomerMatch | null>(null);

  /** Drop the link but keep the typed details, so a mis-pick is cheap to undo. */
  const unlinkCustomer = () => {
    setSelectedCustomer(null);
    setCustomer((previous) => ({ ...previous, id: null, saveCustomer: true }));
  };

  const pickCustomer = (match: CustomerMatch) => {
    setSelectedCustomer(match);
    setCustomer({
      id: match.id,
      name: match.name,
      phone: match.primaryPhone ?? customer.phone,
      altPhone: match.altPhone ?? '',
      address: match.defaultAddress?.addressLine ?? '',
      // Canonical spelling so "Bogra"/"Bogura" both land on the district list,
      // and an upazila that does not belong to the district is dropped rather
      // than carried into a delivery that would be mis-sorted.
      district: canonicalDistrict(match.defaultAddress?.district),
      upazila: isUpazilaOf(match.defaultAddress?.district, match.defaultAddress?.upazila) ? (match.defaultAddress?.upazila ?? '') : '',
      note: '',
      saveCustomer: true,
    });
    // Picking a customer is a fresh start: clear the errors it just resolved.
    setErrors((current) => {
      const { customerName, customerPhone, deliveryAddress, deliveryDistrict, deliveryUpazila, ...rest } = current;
      void customerName;
      void customerPhone;
      void deliveryAddress;
      void deliveryDistrict;
      void deliveryUpazila;
      return rest;
    });
  };

  /** Clears everything customer-specific after a completed sale. */
  const resetCustomer = () => {
    setSelectedCustomer(null);
    setCustomer({
      id: null,
      name: '',
      phone: '',
      altPhone: '',
      address: '',
      district: '',
      upazila: '',
      note: '',
      saveCustomer: true,
    });
    setPendingOrders(null);
    setPendingDialogOpen(false);
  };

  return {
    pendingOrders,
    setPendingOrders,
    checkingPending,
    setCheckingPending,
    pendingDialogOpen,
    setPendingDialogOpen,
    customer,
    setCustomer,
    selectedCustomer,
    setSelectedCustomer,
    unlinkCustomer,
    pickCustomer,
    resetCustomer,
  };
}
