import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { PreviewableImage } from '@/components/shared/image-preview';

/**
 * The shared image primitive: a missing or FAILING source must degrade to the
 * same placeholder — never a broken-image icon, never an openable preview —
 * without shifting layout, and a changed source gets a fresh load attempt.
 */

const responsive = vi.hoisted(() => ({ mobile: false }));
vi.mock('@/components/shared/responsive-dialog', () => ({ useIsMobile: () => responsive.mobile }));

afterEach(() => {
  cleanup();
  responsive.mobile = false;
});

const GOOD = 'https://media.example.test/good.jpg';
const BAD = 'https://media.example.test/broken.jpg';
const OTHER = 'https://media.example.test/other.jpg';

function renderImage(src: string | null, props: { className?: string; placeholder?: React.ReactNode } = {}) {
  return render(
    <PreviewableImage
      src={src}
      alt="Canvas Shoe"
      className={props.className ?? 'size-16 rounded-lg'}
      placeholder={props.placeholder ?? <span data-testid="default-placeholder">pkg</span>}
    />,
  );
}

/** Fires the browser's error event on every rendered <img> (jsdom never loads). */
function failAllImages() {
  for (const img of Array.from(document.querySelectorAll('img'))) fireEvent.error(img);
}

describe('PreviewableImage sources', () => {
  it('shows the placeholder for a missing source with no preview control', () => {
    renderImage(null);
    expect(screen.getByTestId('default-placeholder')).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
    expect(screen.queryByRole('button', { name: /Preview image/ })).toBeNull();
  });

  it('renders the image inside its preview button when the source is present', () => {
    renderImage(GOOD);
    const button = screen.getByRole('button', { name: 'Preview image of Canvas Shoe' });
    expect(button.querySelector('img')).toHaveAttribute('src', GOOD);
    // Lazy loading and async decoding are preserved.
    expect(button.querySelector('img')).toHaveAttribute('loading', 'lazy');
    expect(button.querySelector('img')).toHaveAttribute('decoding', 'async');
  });

  it('replaces a failed image with the placeholder inside the same box — no layout shift', () => {
    const { container } = renderImage(BAD, { className: 'size-16 rounded-lg border-2' });
    expect(container.querySelector('img')).not.toBeNull();

    failAllImages();

    // The broken <img> is gone, the placeholder is in its place…
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByTestId('default-placeholder')).toBeInTheDocument();
    // …inside the SAME box: the caller's dimension/shape classes survive
    // (only the zoom affordance of the now-gone button disappears).
    const box = container.firstElementChild!.className;
    expect(box).toContain('size-16');
    expect(box).toContain('rounded-lg');
    expect(box).toContain('border-2');
    expect(box).toContain('overflow-hidden');
    // No retry: the failed source never re-renders an <img>.
    failAllImages();
    expect(container.querySelector('img')).toBeNull();
  });

  it('a failed image cannot open the preview dialog', async () => {
    const user = userEvent.setup();
    renderImage(BAD);
    failAllImages();
    expect(screen.queryByRole('button', { name: /Preview image/ })).toBeNull();
    // Even forcing a click on the box opens nothing.
    await user.click(document.querySelector('span[data-testid="default-placeholder"]')!);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('changing the source resets a previous failure and loads the new image', () => {
    const { rerender, container } = renderImage(BAD);
    failAllImages();
    expect(container.querySelector('img')).toBeNull();

    rerender(<PreviewableImage src={OTHER} alt="Canvas Shoe" className="size-16 rounded-lg" placeholder={<span data-testid="default-placeholder">pkg</span>} />);
    expect(container.querySelector('img')).toHaveAttribute('src', OTHER);

    // A failure on the NEW source also degrades cleanly.
    failAllImages();
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByTestId('default-placeholder')).toBeInTheDocument();
  });
});

describe('PreviewableImage preview behaviour (desktop modal, mobile viewer)', () => {
  it('opens the desktop modal with the image and closes via the dialog', async () => {
    const user = userEvent.setup();
    renderImage(GOOD);
    await user.click(screen.getByRole('button', { name: 'Preview image of Canvas Shoe' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.querySelector('img')).toHaveAttribute('src', GOOD);
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('opens the full-screen mobile viewer instead of the modal on phones', async () => {
    const user = userEvent.setup();
    responsive.mobile = true;
    renderImage(GOOD);
    await user.click(screen.getByRole('button', { name: 'Preview image of Canvas Shoe' }));
    const viewer = await screen.findByRole('dialog', { name: 'Image preview of Canvas Shoe' });
    expect(viewer.className).toContain('fixed inset-0');
    expect(viewer.querySelector('img')).toHaveAttribute('src', GOOD);
    await user.click(screen.getByRole('button', { name: 'Close image preview' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});
