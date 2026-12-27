import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CourierLabelPanel } from '@/features/pos/ui/components/printing/courier-label-panel';
import { parsePrintDocumentSettings } from '@/features/pos/shared';
import type { CourierLabelSettings } from '@/features/pos/schemas/printing-settings.schema';

/*
 * The courier-label brand image is picked through the shared ImagePicker
 * (upload or paste URL, preview, remove/replace) and saved into the existing
 * `logoUrl` setting — never a raw URL text field staff must hand-edit.
 */
const settings = (patch: Record<string, unknown> = {}) =>
  parsePrintDocumentSettings('courier-label', patch) as CourierLabelSettings;

function Harness({ initial, onChange }: { initial: CourierLabelSettings; onChange: (patch: Partial<CourierLabelSettings>) => void }) {
  const [current, setCurrent] = React.useState(initial);
  return (
    <CourierLabelPanel
      settings={current}
      onChange={(patch) => {
        setCurrent((previous) => ({ ...previous, ...patch }));
        onChange(patch);
      }}
    />
  );
}

async function openBrandGroup(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /Brand and order number/i }));
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ url: '/uploads/brand-uploaded.png', bytes: 2048 }), { status: 200 })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('courier label brand image picker', () => {
  it('pastes an image URL, previews it and saves it into logoUrl', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness initial={settings()} onChange={onChange} />);
    await openBrandGroup(user);

    await user.click(screen.getByRole('button', { name: /choose brand logo image/i }));
    const urlInput = await screen.findByLabelText(/image url for brand logo/i);
    await user.type(urlInput, 'https://example.test/brand.png');
    expect(await screen.findByAltText(/preview brand logo/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /use image/i }));

    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ logoUrl: 'https://example.test/brand.png' }));
    // The picker now shows the saved image as its thumbnail preview.
    expect(await screen.findByAltText(/selected brand logo/i)).toBeInTheDocument();
  });

  it('uploads a file through /api/uploads and saves the returned URL', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness initial={settings()} onChange={onChange} />);
    await openBrandGroup(user);

    await user.click(screen.getByRole('button', { name: /choose brand logo image/i }));
    const fileInput = await screen.findByLabelText(/upload brand image/i);
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], 'brand.jpg', { type: 'image/jpeg' });
    await user.upload(fileInput, file);

    await user.click(await screen.findByRole('button', { name: /use image/i }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ logoUrl: '/uploads/brand-uploaded.png' }));
    expect(vi.mocked(fetch)).toHaveBeenCalledWith('/api/uploads', expect.objectContaining({ method: 'POST' }));
  });

  it('removes the saved brand image back to an empty logoUrl', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness initial={settings({ showLogo: true, logoUrl: 'https://example.test/brand.png' })} onChange={onChange} />);
    await openBrandGroup(user);

    expect(screen.getByAltText(/selected brand logo/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /change brand logo image/i }));
    await user.click(await screen.findByRole('button', { name: /remove image/i }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ logoUrl: '' }));
  });

  it('preserves the physical brand image controls beside the picker', async () => {
    const user = userEvent.setup();
    render(<Harness initial={settings({ logoWidthMm: 30, logoHeightMm: 12 })} onChange={vi.fn()} />);
    await openBrandGroup(user);
    expect(screen.getByLabelText('Brand image width', { exact: true })).toHaveValue(30);
    expect(screen.getByLabelText('Brand image height', { exact: true })).toHaveValue(12);
    expect(screen.getByLabelText('Brand image grayscale', { exact: true })).toBeInTheDocument();
    expect(screen.getByLabelText('Brand image', { exact: true })).toBeInTheDocument();
  });
});
