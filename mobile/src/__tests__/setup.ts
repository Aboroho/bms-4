/**
 * Global test setup: mock the native-only modules and the API transport so
 * screens render through their real component/hook trees without a backend.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

// --- expo-secure-store -------------------------------------------------------
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));

// --- expo-router ------------------------------------------------------------
jest.mock('expo-router', () => {
  const React = require('react');
  const passthrough = (name: string) => {
    const Component = ({ children }: { children?: React.ReactNode }) => React.createElement(name, null, children);
    Component.displayName = name;
    return Component;
  };
  return {
    Stack: Object.assign(passthrough('Stack'), { Screen: () => null }),
    Tabs: Object.assign(passthrough('Tabs'), { Screen: () => null }),
    Slot: passthrough('Slot'),
    Link: passthrough('Link'),
    Redirect: () => null,
    router: {
      push: jest.fn(),
      replace: jest.fn(),
      back: jest.fn(),
      setParams: jest.fn(),
      canGoBack: jest.fn(() => false),
    },
    useRouter: () => ({
      push: jest.fn(),
      replace: jest.fn(),
      back: jest.fn(),
      setParams: jest.fn(),
      canGoBack: jest.fn(() => false),
    }),
    usePathname: () => '/',
    useLocalSearchParams: () => ({ id: 'test-id' }),
    useGlobalSearchParams: () => ({}),
    useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn() }),
    useFocusEffect: jest.fn(),
    useSegments: () => [],
  };
});

// --- FlashList renders as FlatList in tests ---------------------------------
jest.mock('@shopify/flash-list', () => {
  const { FlatList } = require('react-native');
  return { FlashList: FlatList };
});

// --- API transport: pending by default (loading states), overridable --------
type MockQueryHandler = (operation: string, params?: Record<string, unknown>) => unknown;
let mockQueryHandler: MockQueryHandler | null = null;

const mockPending = () => new Promise(() => undefined);

const mockApiClient = {
  ApiError: class MockApiError extends Error {
    status: number;
    code?: string;
    fieldErrors?: Record<string, string[]>;
    constructor(message: string, status = 500, code?: string, fieldErrors?: Record<string, string[]>) {
      super(message);
      this.name = 'ApiError';
      this.status = status;
      this.code = code;
      this.fieldErrors = fieldErrors;
    }
  },
  apiQuery: jest.fn((operation: string, params?: Record<string, unknown>) => {
    if (mockQueryHandler) return Promise.resolve(mockQueryHandler(operation, params));
    return mockPending();
  }),
  apiAction: jest.fn(() => mockPending()),
  uploadImage: jest.fn(() => mockPending()),
  signInRequest: jest.fn(() => mockPending()),
  signOutRequest: jest.fn(async () => undefined),
  getSessionRequest: jest.fn(() => Promise.resolve(null)),
  setUnauthorizedHandler: jest.fn(),
  /** Tests set this to serve fixtures for specific operations. */
  __setQueryHandler(handler: MockQueryHandler | null) {
    mockQueryHandler = handler;
  },
};

jest.mock('@/api/client', () => mockApiClient);

beforeEach(() => {
  mockApiClient.__setQueryHandler(null);
});

// --- expo image modules ------------------------------------------------------
jest.mock('expo-image', () => ({ Image: 'Image' }));
jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: jest.fn(async () => ({ canceled: true, assets: [] })),
  requestMediaLibraryPermissionsAsync: jest.fn(async () => ({ granted: true })),
  MediaTypeOptions: { Images: 'Images' },
}));

// --- AsyncStorage (zustand persist) -----------------------------------------
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
