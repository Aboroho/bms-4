import React from 'react';
import { render } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import LoginScreen from '@/app/login';
import ChangePasswordScreen from '@/app/change-password';
import HomeTab from '@/app/(tabs)/index';
import OrdersTab from '@/app/(tabs)/orders';
import ProductsTab from '@/app/(tabs)/products';
import InventoryTab from '@/app/(tabs)/inventory';
import MoreTab from '@/app/(tabs)/more';

import OrderDetailScreen from '@/app/orders/[id]';
import OrderEditScreen from '@/app/orders/[id]/edit';
import OrderNewScreen from '@/app/orders/new';
import OrderExchangeScreen from '@/app/orders/exchange';

import ProductDetailScreen from '@/app/products/[id]';
import ProductEditScreen from '@/app/products/[id]/edit';
import ProductNewScreen from '@/app/products/new';

import VariantScreen from '@/app/inventory/variant';
import AdjustScreen from '@/app/inventory/adjust';
import AdjustmentsScreen from '@/app/inventory/adjustments';

import TransfersList from '@/app/transfers/index';
import TransferNew from '@/app/transfers/new';
import TransferDetail from '@/app/transfers/[id]';
import TransferEdit from '@/app/transfers/[id]/edit';

import PurchasesList from '@/app/purchases/index';
import PurchaseNew from '@/app/purchases/new';
import PurchaseDetail from '@/app/purchases/[id]';
import PurchaseEdit from '@/app/purchases/[id]/edit';
import PurchaseReceive from '@/app/purchases/[id]/receive';

import CustomersList from '@/app/customers';
import CustomerDetail from '@/app/customers/[id]';
import CustomerEdit from '@/app/customers/[id]/edit';
import CustomerNew from '@/app/customers/new';

import SuppliersList from '@/app/suppliers/index';
import SupplierNew from '@/app/suppliers/new';
import SupplierDetail from '@/app/suppliers/[id]';
import SupplierEdit from '@/app/suppliers/[id]/edit';

import PaymentsList from '@/app/payments';
import PaymentDetail from '@/app/payments/[id]';
import PaymentRecord from '@/app/payments/record';

import ReturnsScreen from '@/app/returns';
import NotificationsScreen from '@/app/notifications';
import ActivityScreen from '@/app/activity';
import ReportsScreen from '@/app/reports';
import ProfileScreen from '@/app/profile';

import SettingsHub from '@/app/settings';
import GeneralSettings from '@/app/settings/general';
import CatalogueSettings from '@/app/settings/catalogue';
import CourierSettings from '@/app/settings/courier';

import AdminHub from '@/app/admin';
import AdminUsers from '@/app/admin/users';
import AdminRoles from '@/app/admin/roles';
import AdminEmployees from '@/app/admin/employees';

const SCREENS: Array<[string, React.ComponentType]> = [
  ['login', LoginScreen],
  ['change-password', ChangePasswordScreen],
  ['home tab', HomeTab],
  ['orders tab', OrdersTab],
  ['products tab', ProductsTab],
  ['inventory tab', InventoryTab],
  ['more tab', MoreTab],
  ['order detail', OrderDetailScreen],
  ['order edit', OrderEditScreen],
  ['order new', OrderNewScreen],
  ['order exchange', OrderExchangeScreen],
  ['product detail', ProductDetailScreen],
  ['product edit', ProductEditScreen],
  ['product new', ProductNewScreen],
  ['inventory variant', VariantScreen],
  ['inventory adjust', AdjustScreen],
  ['inventory adjustments', AdjustmentsScreen],
  ['transfers list', TransfersList],
  ['transfer new', TransferNew],
  ['transfer detail', TransferDetail],
  ['transfer edit', TransferEdit],
  ['purchases list', PurchasesList],
  ['purchase new', PurchaseNew],
  ['purchase detail', PurchaseDetail],
  ['purchase edit', PurchaseEdit],
  ['purchase receive', PurchaseReceive],
  ['customers list', CustomersList],
  ['customer detail', CustomerDetail],
  ['customer edit', CustomerEdit],
  ['customer new', CustomerNew],
  ['suppliers list', SuppliersList],
  ['supplier new', SupplierNew],
  ['supplier detail', SupplierDetail],
  ['supplier edit', SupplierEdit],
  ['payments list', PaymentsList],
  ['payment detail', PaymentDetail],
  ['payment record', PaymentRecord],
  ['returns', ReturnsScreen],
  ['notifications', NotificationsScreen],
  ['activity', ActivityScreen],
  ['reports', ReportsScreen],
  ['profile', ProfileScreen],
  ['settings hub', SettingsHub],
  ['settings general', GeneralSettings],
  ['settings catalogue', CatalogueSettings],
  ['settings courier', CourierSettings],
  ['admin hub', AdminHub],
  ['admin users', AdminUsers],
  ['admin roles', AdminRoles],
  ['admin employees', AdminEmployees],
];

async function renderScreen(Component: React.ComponentType) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: 0 },
      mutations: { retry: false },
    },
  });
  return await render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 400, height: 800 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
      <QueryClientProvider client={queryClient}>
        <Component />
      </QueryClientProvider>
    </SafeAreaProvider>,
  );
}

describe('screen smoke renders (loading state)', () => {
  it.each(SCREENS)('%s renders without crashing', async (_name, Component) => {
    const view = await renderScreen(Component);
    expect(view).toBeTruthy();
  });
});
