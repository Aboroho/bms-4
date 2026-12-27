'use client';

/**
 * The chat shell's visual-viewport hook now lives with the other shared
 * hooks — the app shell's mobile keyboard handling uses the same
 * implementation (see `useVisualViewport` in shared components). This
 * re-export keeps existing chat imports working unchanged; with no options
 * the shared hook behaves exactly as the original chat-only version did
 * (element-scoped `--chat-vv-*` variables, ref-powered).
 */
export { useVisualViewport } from '@/components/shared/use-visual-viewport';
