import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ChatAttachment, type ChatAttachmentView } from '@/features/communications/ui/components/chat/chat-attachment';
import { ChatMessageList } from '@/features/communications/ui/components/chat/chat-message-list';
import { ChatComposer } from '@/features/communications/ui/components/chat/chat-composer';
import { MobileChatShell } from '@/features/communications/ui/components/chat/mobile-chat-shell';
import { toast } from 'sonner';
import type { ChatMessageView, ChatSendState } from '@/features/communications/shared';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.body.style.overflow = '';
});

function attachment(overrides: Partial<ChatAttachmentView> = {}): ChatAttachmentView {
  return {
    id: 'att-1',
    type: 'image',
    filename: 'photo.jpg',
    url: '/api/communications/attachments/att-1',
    mimeType: 'image/jpeg',
    sizeBytes: 2048,
    ...overrides,
  };
}

describe('ChatAttachment rendering', () => {
  it('renders images inline (lazy) and opens a lightbox on tap, Escape closes', async () => {
    render(<ChatAttachment attachment={attachment()} />);
    const img = screen.getByAltText('photo.jpg');
    expect(img).toHaveAttribute('src', '/api/communications/attachments/att-1');
    expect(img).toHaveAttribute('loading', 'lazy');
    fireEvent.click(screen.getByRole('button', { name: /View photo\.jpg/ }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('renders video and audio with native controls and metadata-only preload', () => {
    const { rerender } = render(
      <ChatAttachment attachment={attachment({ type: 'video', mimeType: 'video/mp4', filename: 'clip.mp4' })} />,
    );
    const video = document.querySelector('video');
    expect(video).not.toBeNull();
    expect(video).toHaveAttribute('preload', 'metadata');
    expect(video?.controls).toBe(true);

    rerender(<ChatAttachment attachment={attachment({ type: 'audio', mimeType: 'audio/mpeg', filename: 'voice.mp3' })} />);
    const audio = document.querySelector('audio');
    expect(audio).not.toBeNull();
    expect(audio).toHaveAttribute('preload', 'metadata');
    expect(audio?.controls).toBe(true);
    expect(screen.getByText('voice.mp3')).toBeInTheDocument();
  });

  it('renders PDF and other files as cards with open/download actions and size', () => {
    const { rerender } = render(<ChatAttachment attachment={attachment({ type: 'file', mimeType: 'application/pdf', filename: 'invoice.pdf', sizeBytes: 512 * 1024 })} />);
    expect(screen.getByText('invoice.pdf')).toBeInTheDocument();
    expect(screen.getByText(/512 KB/)).toBeInTheDocument();
    const open = screen.getByRole('link', { name: 'Open' });
    expect(open).toHaveAttribute('href', '/api/communications/attachments/att-1');
    expect(screen.getByRole('link', { name: /Download invoice\.pdf/ })).toHaveAttribute('href', '/api/communications/attachments/att-1?download=1');

    rerender(<ChatAttachment attachment={attachment({ type: 'file', mimeType: 'application/zip', filename: 'backup.zip', sizeBytes: 2 * 1024 * 1024 })} />);
    expect(screen.queryByRole('link', { name: 'Open' })).not.toBeInTheDocument();
    expect(screen.getByText(/2\.0 MB/)).toBeInTheDocument();
  });

  it('shows a meaningful unavailable state (never a broken image) when bytes are missing or fail', () => {
    const { rerender } = render(<ChatAttachment attachment={attachment({ url: null })} />);
    expect(screen.getByText(/Attachment unavailable/)).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();

    rerender(<ChatAttachment attachment={attachment()} />);
    fireEvent.error(screen.getByAltText('photo.jpg'));
    expect(screen.getByText(/Attachment unavailable/)).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
  });
});

function message(overrides: Partial<ChatMessageView> = {}): ChatMessageView {
  return {
    id: 'msg-1',
    direction: 'INBOUND',
    status: 'RECEIVED',
    messageType: 'image',
    text: 'Here it is',
    sentAt: '2026-12-20T10:00:00.000Z',
    updatedAt: '2026-12-20T10:00:00.000Z',
    sentByName: null,
    failureMessage: null,
    failureCode: null,
    templateName: null,
    templateLanguageCode: null,
    externalMessageId: 'mid-1',
    attachments: [attachment()],
    ...overrides,
  };
}

describe('ChatMessageList with media', () => {
  it('keeps text and media in the same bubble, with timestamp and sender label', () => {
    render(
      <ChatMessageList messages={[message()]} hasOlderLocally={false} loadingOlder={false} onLoadOlder={() => undefined} platform="WHATSAPP" syncing={false} />,
    );
    const bubble = document.querySelector('[data-chat-message="msg-1"]');
    expect(bubble).not.toBeNull();
    expect(bubble?.textContent).toContain('Here it is');
    expect(bubble?.querySelector('img')).not.toBeNull();
    expect(screen.getByText('Customer')).toBeInTheDocument();
  });

  it('shows the failed treatment with an inline Retry that calls back', () => {
    const onRetry = vi.fn();
    render(
      <ChatMessageList
        messages={[message({ direction: 'OUTBOUND', status: 'FAILED', failureMessage: 'Message failed: (#100)', sentByName: 'Nadia' })]}
        hasOlderLocally={false}
        loadingOlder={false}
        onLoadOlder={() => undefined}
        onRetry={onRetry}
        platform="MESSENGER"
        syncing={false}
      />,
    );
    expect(screen.getByText(/Message failed/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRetry.mock.calls[0][0].id).toBe('msg-1');
  });

  it('offers jump-to-latest only after scrolling away from the bottom', () => {
    render(
      <ChatMessageList
        messages={[message(), message({ id: 'msg-2', text: 'second', attachments: [] })]}
        hasOlderLocally={false}
        loadingOlder={false}
        onLoadOlder={() => undefined}
        platform="WHATSAPP"
        syncing={false}
      />,
    );
    const scroller = document.querySelector('[data-chat-message-list]') as HTMLElement;
    Object.defineProperties(scroller, {
      scrollHeight: { value: 1000, configurable: true },
      clientHeight: { value: 200, configurable: true },
    });
    scroller.scrollTo = vi.fn((opts?: ScrollToOptions) => {
      scroller.scrollTop = opts?.top ?? 0;
    }) as typeof scroller.scrollTo;
    expect(screen.queryByText('Latest messages')).not.toBeInTheDocument();
    scroller.scrollTop = 0;
    fireEvent.scroll(scroller);
    const jump = screen.getByText('Latest messages');
    fireEvent.click(jump);
    expect(scroller.scrollTop).toBe(1000);
  });
});

function sendState(overrides: Partial<ChatSendState> = {}): ChatSendState {
  return { canSend: true, blockedReason: null, templateRequired: false, windowExpiresAt: null, platform: 'MESSENGER', accountConnected: true, ...overrides };
}

describe('ChatComposer attachments', () => {
  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => 'blob:preview-1');
    URL.revokeObjectURL = vi.fn();
  });

  function stubStagingOk() {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({ ok: true, data: { uploadId: 'upl-1', filename: 'photo.png', mimeType: 'image/png', kind: 'image', sizeBytes: 8 } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      ),
    );
  }

  it('stages a picked file, previews it, and sends text + attachment together', async () => {
    stubStagingOk();
    const onSend = vi.fn();
    render(<ChatComposer conversationId="conv-1" sendState={sendState()} sending={false} onSend={onSend} />);
    const input = screen.getByLabelText('Choose files to attach');
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'photo.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [file] } });
    // Preview strip shows the staged file (image thumbnail + name).
    expect(await screen.findByText('photo.png')).toBeInTheDocument();
    expect(document.querySelector('[data-chat-attachment-preview-strip]')).not.toBeNull();

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'See this' } });
    fireEvent.click(screen.getByLabelText('Send message'));
    expect(onSend).toHaveBeenCalledTimes(1);
    const submit = onSend.mock.calls[0][0];
    expect(submit.text).toBe('See this');
    expect(submit.attachments).toEqual([
      { uploadId: 'upl-1', filename: 'photo.png', mimeType: 'image/png', kind: 'image', sizeBytes: 8, previewUrl: 'blob:preview-1' },
    ]);
    expect(submit.requestId).toBeTruthy();
  });

  it('removing a staged file keeps it out of the send', async () => {
    stubStagingOk();
    const onSend = vi.fn();
    render(<ChatComposer conversationId="conv-1" sendState={sendState()} sending={false} onSend={onSend} />);
    const input = screen.getByLabelText('Choose files to attach');
    fireEvent.change(input, { target: { files: [new File(['x'], 'photo.png', { type: 'image/png' })] } });
    expect(await screen.findByText('photo.png')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Remove photo.png'));
    await waitFor(() => expect(screen.queryByText('photo.png')).not.toBeInTheDocument());
    expect(screen.getByLabelText('Send message')).toBeDisabled();
    expect(onSend).not.toHaveBeenCalled();
  });

  it('a server rejection drops the file with the reason (invalid type sniff)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ ok: false, error: 'This file type is not supported in chat.', code: 'VALIDATION' }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );
    render(<ChatComposer conversationId="conv-1" sendState={sendState()} sending={false} onSend={vi.fn()} />);
    const input = screen.getByLabelText('Choose files to attach');
    fireEvent.change(input, { target: { files: [new File(['MZ'], 'evil.exe', { type: 'application/octet-stream' })] } });
    await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledWith(expect.stringContaining('not supported')));
    expect(screen.queryByText('evil.exe')).not.toBeInTheDocument();
  });

  it('Enter sends, Shift+Enter does not', () => {
    const onSend = vi.fn();
    render(<ChatComposer conversationId="conv-1" sendState={sendState()} sending={false} onSend={onSend} />);
    const box = screen.getByLabelText('Message');
    fireEvent.change(box, { target: { value: 'line one' } });
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: false });
    expect(onSend).toHaveBeenCalledTimes(1);
  });
});

describe('MobileChatShell', () => {
  it('renders a fixed full-screen surface and locks body scroll while mounted', () => {
    render(
      <MobileChatShell>
        <p>chat</p>
      </MobileChatShell>,
    );
    const shell = document.querySelector('[data-mobile-chat-shell]');
    expect(shell).not.toBeNull();
    expect(shell?.className).toContain('fixed');
    expect(shell?.className).toContain('z-50');
    expect(document.body.style.overflow).toBe('hidden');
  });

  it('restores body scroll on unmount', () => {
    const { unmount } = render(
      <MobileChatShell>
        <p>chat</p>
      </MobileChatShell>,
    );
    expect(document.body.style.overflow).toBe('hidden');
    unmount();
    expect(document.body.style.overflow).toBe('');
  });

  it('tracks the visual viewport height via CSS variables (keyboard follows)', async () => {
    const vv = Object.assign(new EventTarget(), { height: 600, width: 390, offsetTop: 0 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv });
    try {
      render(
        <MobileChatShell>
          <p>chat</p>
        </MobileChatShell>,
      );
      const shell = document.querySelector('[data-mobile-chat-shell]') as HTMLElement;
      await waitFor(() => expect(shell.style.getPropertyValue('--chat-vv-height')).toBe('600px'));
      // Keyboard opens: visual viewport shrinks — coalesced rAF style write.
      (vv as unknown as { height: number }).height = 320;
      vv.dispatchEvent(new Event('resize'));
      await waitFor(() => expect(shell.style.getPropertyValue('--chat-vv-height')).toBe('320px'));
    } finally {
      delete (window as unknown as { visualViewport?: unknown }).visualViewport;
    }
  });
});
