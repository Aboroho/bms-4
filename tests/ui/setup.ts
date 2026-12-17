import { config } from 'dotenv';
import '@testing-library/jest-dom/vitest';

config({ path: '.env.test' });
config({ path: '.env' });
// Components may import server action modules whose imports construct Prisma.
// Use a deliberately unreachable, named test URL so UI tests need no database
// and can never fall back to a developer or production database.
process.env.DATABASE_URL = 'postgresql://bms-ui-test:bms-ui-test@127.0.0.1:1/bms_ui_test?schema=public';
process.env.BETTER_AUTH_SECRET ??= 'ui-test-only-secret-not-for-production-0123456789';
process.env.COURIER_CREDENTIALS_ENCRYPTION_KEY ??= '7c91e54a0d2b638f4a1c9e73b508d62a7f3e91c4b60d825a1e7f439c02b56d8a';

// jsdom implements neither of these, and the form uses both.
if (!window.matchMedia) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (window as any).matchMedia = (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  });
}

if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}

// Radix primitives (Select, Dialog, DropdownMenu) call these; jsdom has neither.
class NoopObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(globalThis as any).IntersectionObserver = (globalThis as any).IntersectionObserver ?? NoopObserver;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(globalThis as any).ResizeObserver = (globalThis as any).ResizeObserver ?? NoopObserver;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(globalThis as any).PointerEvent = (globalThis as any).PointerEvent ?? MouseEvent;
window.HTMLElement.prototype.hasPointerCapture = () => false;
window.HTMLElement.prototype.setPointerCapture = () => {};
window.HTMLElement.prototype.releasePointerCapture = () => {};
