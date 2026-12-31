'use client';
import { MediaPickerDialog } from '@/features/media/ui/components/media-picker-dialog';
import { createUploadQueue } from '@/features/media/ui/components/media-upload-queue';

import * as React from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import Link from '@tiptap/extension-link';
import Image from '@tiptap/extension-image';
import TextAlign from '@tiptap/extension-text-align';
import Placeholder from '@tiptap/extension-placeholder';
import { toast } from 'sonner';
import {
  AlignCenter, AlignLeft, AlignRight, Bold, Heading2, Heading3, ImagePlus, Italic, Link2,
  List, ListOrdered, Loader2, Minus, Quote, Redo2, Underline as UnderlineIcon, Undo2,
} from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Notion-style rich text editor shared by the LONG and SHORT product
 * descriptions — one implementation, one feature set.
 *
 * - Formatting: headings, paragraphs, bold/italic/underline, bullet & numbered
 *   lists, blockquotes, links, dividers, undo/redo — all from the toolbar,
 *   which scrolls horizontally on phones instead of overflowing the page.
 * - Slash commands: typing "/" on an empty line opens a small insert menu.
 * - Images: inserted from the central media library (toolbar opens the picker;
 *   button, paste, or drag-and-drop). Uploaded files become regular stored
 *   assets — the document only ever contains their URL, never base64 data.
 *   A selected image exposes alt text, caption (title), alignment and width.
 * - Output: a structured TipTap JSON document. HTML is never produced or
 *   accepted on the client; the server renders and sanitizes the HTML that is
 *   stored and shown on the storefront (domain/rich-content.ts).
 */

type RichDoc = Record<string, unknown> | null | undefined;

/** Image node with the extra attributes the server renderer understands. */
const ProductImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      alignment: { default: null },
      widthPct: { default: 100 },
    };
  },
});

async function uploadImage(file: File): Promise<string | null> {
  // Uploads go through the shared per-file upload queue (the same queue the
  // media manager and picker use); the server enforces the configured
  // type/size restrictions authoritatively. The editor only needs the final
  // URL, so the one-file batch is awaited and surfaced as a toast on error.
  return new Promise((resolve) => {
    let url: string | null = null;
    let failure: string | null = null;
    const queue = createUploadQueue({
      concurrency: 1,
      onUpdate: (items) => {
        for (const item of items) {
          if (item.status === 'done' && item.asset) url = item.asset.url;
          if (item.status === 'error' && item.error) failure = item.error;
        }
      },
      onBatchComplete: () => {
        if (url) resolve(url);
        else {
          toast.error(failure ?? 'Upload failed.');
          resolve(null);
        }
      },
    });
    queue.enqueue([{ file }], null);
  });
}

function ToolbarButton({ onClick, active, disabled, label, children }: {
  onClick: () => void; active?: boolean; disabled?: boolean; label: string; children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-pressed={active}
      title={label}
      className={cn(
        'inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40',
        active && 'bg-accent text-foreground',
      )}
    >
      {children}
    </button>
  );
}

const SLASH_COMMANDS: Array<{ key: string; label: string; run: (editor: Editor, insertImage: () => void) => void }> = [
  { key: 'h2', label: 'Heading', run: (editor) => editor.chain().focus().toggleHeading({ level: 2 }).run() },
  { key: 'h3', label: 'Subheading', run: (editor) => editor.chain().focus().toggleHeading({ level: 3 }).run() },
  { key: 'ul', label: 'Bullet list', run: (editor) => editor.chain().focus().toggleBulletList().run() },
  { key: 'ol', label: 'Numbered list', run: (editor) => editor.chain().focus().toggleOrderedList().run() },
  { key: 'quote', label: 'Quote', run: (editor) => editor.chain().focus().toggleBlockquote().run() },
  { key: 'hr', label: 'Divider', run: (editor) => editor.chain().focus().setHorizontalRule().run() },
  { key: 'image', label: 'Image', run: (_editor, insertImage) => insertImage() },
];

export function RichTextEditor({ value, onChange, legacyDescription, textLimit, onTextChange, ariaLabel, placeholder, compact = false }: {
  /** Stored TipTap JSON document (null when the product only has legacy text). */
  value: RichDoc;
  /** Called with the document on every edit, or null when emptied. */
  onChange: (doc: RichDoc) => void;
  /** The preserved legacy plain-text description, offered as a starting point. */
  legacyDescription?: string;
  /**
   * Optional plain-text character limit. The editor shows a live counter and
   * turns it into an error state beyond the limit; the server enforces the
   * same limit again (domain/rich-content.ts). Used by the short description
   * (400 characters); the long description has none.
   */
  textLimit?: number;
  /** Called with the current plain-text content on every edit (live counters). */
  onTextChange?: (text: string) => void;
  /** Accessible name for the editable area. */
  ariaLabel?: string;
  /** Placeholder shown while the document is empty. */
  placeholder?: string;
  /** Shorter editable area for summary fields (the short description). */
  compact?: boolean;
}) {
  const [uploading, setUploading] = React.useState(false);
  const [dragOver, setDragOver] = React.useState(false);
  const [slashOpen, setSlashOpen] = React.useState(false);
  const [textLength, setTextLength] = React.useState(0);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const onChangeRef = React.useRef(onChange);
  onChangeRef.current = onChange;
  const onTextChangeRef = React.useRef(onTextChange);
  onTextChangeRef.current = onTextChange;
  const editorRef = React.useRef<Editor | null>(null);

  const insertUploadedImages = React.useCallback(async (files: File[]) => {
    const editor = editorRef.current;
    if (!editor || files.length === 0) return;
    setUploading(true);
    try {
      for (const file of files) {
        const url = await uploadImage(file);
        if (url) editor.chain().focus().setImage({ src: url }).run();
      }
    } finally {
      setUploading(false);
    }
  }, []);

  const [mediaPickerOpen, setMediaPickerOpen] = React.useState(false);
  const insertImageDialog = React.useCallback(() => {
    setSlashOpen(false);
    setMediaPickerOpen(true);
  }, []);

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({ heading: { levels: [1, 2, 3] }, codeBlock: false, code: false }),
      Underline,
      Link.configure({ openOnClick: false, autolink: true, protocols: ['http', 'https'] }),
      ProductImage.configure({ allowBase64: false }),
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      Placeholder.configure({ placeholder: placeholder ?? 'Describe the product… Type "/" for headings, lists, quotes, dividers and images.' }),
    ],
    content: (value as object | null) ?? '',
    editorProps: {
      attributes: {
        class: cn(
          'w-full px-3 py-2 text-sm leading-6 focus:outline-none [&_a]:text-primary [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_figcaption]:text-center [&_figcaption]:text-xs [&_figcaption]:text-muted-foreground [&_figure]:my-2 [&_h1]:text-xl [&_h1]:font-semibold [&_h2]:text-lg [&_h2]:font-semibold [&_h3]:text-base [&_h3]:font-semibold [&_hr]:my-3 [&_img]:rounded-lg [&_img]:inline-block [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-1.5 [&_ul]:list-disc [&_ul]:pl-5',
          compact ? 'min-h-20' : 'min-h-40',
        ),
        'aria-label': ariaLabel ?? 'Long product description',
      },
      handlePaste: (_view, event) => {
        const files = Array.from(event.clipboardData?.files ?? []).filter((file) => file.type.startsWith('image/'));
        if (files.length > 0) {
          event.preventDefault();
          void insertUploadedImages(files);
          return true;
        }
        return false;
      },
      handleDrop: (_view, event) => {
        const files = Array.from((event as DragEvent).dataTransfer?.files ?? []).filter((file) => file.type.startsWith('image/'));
        if (files.length > 0) {
          event.preventDefault();
          void insertUploadedImages(files);
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: current }) => {
      // Slash menu: shown while the current paragraph is exactly "/".
      const { $from } = current.state.selection;
      const textBefore = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc');
      setSlashOpen($from.parent.type.name === 'paragraph' && textBefore === '/');
      const doc = current.getJSON() as Record<string, unknown>;
      const text = current.getText();
      setTextLength(text.length);
      onTextChangeRef.current?.(text);
      const empty = text.trim() === '' && !current.state.doc.content.content.some((node) => node.type.name === 'image' || node.type.name === 'horizontalRule');
      onChangeRef.current(empty ? null : doc);
    },
  });
  editorRef.current = editor ?? null;
  // Report the initial plain-text length once the editor exists, so a restored
  // document starts with a correct counter instead of 0.
  React.useEffect(() => {
    if (!editor) return;
    const text = editor.getText();
    setTextLength(text.length);
    onTextChangeRef.current?.(text);
  }, [editor]);

  const overLimit = textLimit !== undefined && textLength > textLimit;

  const runSlashCommand = (command: (typeof SLASH_COMMANDS)[number]) => {
    if (!editor) return;
    // Remove the "/" trigger, then run the command.
    editor.chain().focus().deleteRange({ from: editor.state.selection.from - 1, to: editor.state.selection.from }).run();
    setSlashOpen(false);
    command.run(editor, insertImageDialog);
  };

  const setLink = () => {
    if (!editor) return;
    const previous = editor.getAttributes('link').href as string | undefined;
    const href = window.prompt('Link URL (https://… or /path)', previous ?? 'https://');
    if (href === null) return;
    if (href.trim() === '') {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
      return;
    }
    if (!/^https?:\/\//i.test(href.trim()) && !href.trim().startsWith('/')) {
      toast.error('Links must start with https://, http:// or /.');
      return;
    }
    editor.chain().focus().extendMarkRange('link').setLink({ href: href.trim() }).run();
  };

  const importLegacyText = () => {
    if (!editor || !legacyDescription) return;
    editor.chain().focus().setContent({
      type: 'doc',
      content: legacyDescription.split(/\n{2,}/).map((paragraph) => ({
        type: 'paragraph',
        content: paragraph.trim() ? [{ type: 'text', text: paragraph.trim() }] : undefined,
      })),
    }).run();
  };

  const imageSelected = editor?.isActive('image') ?? false;
  const imageAttrs = imageSelected ? (editor?.getAttributes('image') ?? {}) : {};

  return (
    <div className={cn('rounded-lg border bg-background', overLimit && 'border-destructive ring-1 ring-destructive')}>
      <div className="flex items-center gap-0.5 overflow-x-auto border-b p-1" role="toolbar" aria-label="Text formatting">
        <ToolbarButton label="Bold" active={editor?.isActive('bold')} onClick={() => editor?.chain().focus().toggleBold().run()}><Bold className="size-4" /></ToolbarButton>
        <ToolbarButton label="Italic" active={editor?.isActive('italic')} onClick={() => editor?.chain().focus().toggleItalic().run()}><Italic className="size-4" /></ToolbarButton>
        <ToolbarButton label="Underline" active={editor?.isActive('underline')} onClick={() => editor?.chain().focus().toggleUnderline().run()}><UnderlineIcon className="size-4" /></ToolbarButton>
        <span className="mx-1 h-5 w-px shrink-0 bg-border" aria-hidden />
        <ToolbarButton label="Heading" active={editor?.isActive('heading', { level: 2 })} onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}><Heading2 className="size-4" /></ToolbarButton>
        <ToolbarButton label="Subheading" active={editor?.isActive('heading', { level: 3 })} onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}><Heading3 className="size-4" /></ToolbarButton>
        <ToolbarButton label="Bullet list" active={editor?.isActive('bulletList')} onClick={() => editor?.chain().focus().toggleBulletList().run()}><List className="size-4" /></ToolbarButton>
        <ToolbarButton label="Numbered list" active={editor?.isActive('orderedList')} onClick={() => editor?.chain().focus().toggleOrderedList().run()}><ListOrdered className="size-4" /></ToolbarButton>
        <ToolbarButton label="Quote" active={editor?.isActive('blockquote')} onClick={() => editor?.chain().focus().toggleBlockquote().run()}><Quote className="size-4" /></ToolbarButton>
        <ToolbarButton label="Divider" onClick={() => editor?.chain().focus().setHorizontalRule().run()}><Minus className="size-4" /></ToolbarButton>
        <span className="mx-1 h-5 w-px shrink-0 bg-border" aria-hidden />
        <ToolbarButton label="Link" active={editor?.isActive('link')} onClick={setLink}><Link2 className="size-4" /></ToolbarButton>
        <ToolbarButton label="Insert image" onClick={insertImageDialog} disabled={uploading}>
          {uploading ? <Loader2 className="size-4 animate-spin" /> : <ImagePlus className="size-4" />}
        </ToolbarButton>
        <span className="mx-1 h-5 w-px shrink-0 bg-border" aria-hidden />
        <ToolbarButton label="Align left" active={editor?.isActive({ textAlign: 'left' })} onClick={() => editor?.chain().focus().setTextAlign('left').run()}><AlignLeft className="size-4" /></ToolbarButton>
        <ToolbarButton label="Align center" active={editor?.isActive({ textAlign: 'center' })} onClick={() => editor?.chain().focus().setTextAlign('center').run()}><AlignCenter className="size-4" /></ToolbarButton>
        <ToolbarButton label="Align right" active={editor?.isActive({ textAlign: 'right' })} onClick={() => editor?.chain().focus().setTextAlign('right').run()}><AlignRight className="size-4" /></ToolbarButton>
        <span className="mx-1 h-5 w-px shrink-0 bg-border" aria-hidden />
        <ToolbarButton label="Undo" disabled={!editor?.can().undo()} onClick={() => editor?.chain().focus().undo().run()}><Undo2 className="size-4" /></ToolbarButton>
        <ToolbarButton label="Redo" disabled={!editor?.can().redo()} onClick={() => editor?.chain().focus().redo().run()}><Redo2 className="size-4" /></ToolbarButton>
      </div>

      {/* Selected-image controls: alt, caption, alignment, width. */}
      {imageSelected && editor ? (
        <div className="flex flex-wrap items-center gap-2 border-b bg-muted/30 p-2 text-xs">
          <label className="flex min-w-0 items-center gap-1">
            <span className="shrink-0 text-muted-foreground">Alt text</span>
            <input
              type="text"
              defaultValue={(imageAttrs.alt as string) ?? ''}
              key={`alt-${(imageAttrs.src as string) ?? ''}`}
              maxLength={200}
              onBlur={(event) => editor.chain().updateAttributes('image', { alt: event.target.value }).run()}
              className="w-32 rounded border bg-background px-1.5 py-1"
              placeholder="Describe the image"
            />
          </label>
          <label className="flex min-w-0 items-center gap-1">
            <span className="shrink-0 text-muted-foreground">Caption</span>
            <input
              type="text"
              defaultValue={(imageAttrs.title as string) ?? ''}
              key={`title-${(imageAttrs.src as string) ?? ''}`}
              maxLength={300}
              onBlur={(event) => editor.chain().updateAttributes('image', { title: event.target.value }).run()}
              className="w-32 rounded border bg-background px-1.5 py-1"
              placeholder="Optional caption"
            />
          </label>
          <span className="flex items-center gap-1">
            <span className="text-muted-foreground">Align</span>
            {(['left', 'center', 'right'] as const).map((alignment) => (
              <button
                key={alignment}
                type="button"
                onClick={() => editor.chain().updateAttributes('image', { alignment }).run()}
                aria-pressed={imageAttrs.alignment === alignment}
                className={cn('rounded border px-1.5 py-1 capitalize', imageAttrs.alignment === alignment ? 'border-primary bg-primary text-primary-foreground' : 'bg-background')}
              >
                {alignment}
              </button>
            ))}
          </span>
          <span className="flex items-center gap-1">
            <span className="text-muted-foreground">Width</span>
            {[25, 50, 75, 100].map((width) => (
              <button
                key={width}
                type="button"
                onClick={() => editor.chain().updateAttributes('image', { widthPct: width }).run()}
                aria-pressed={imageAttrs.widthPct === width}
                className={cn('rounded border px-1.5 py-1 tabular-nums', imageAttrs.widthPct === width ? 'border-primary bg-primary text-primary-foreground' : 'bg-background')}
              >
                {width}%
              </button>
            ))}
          </span>
        </div>
      ) : null}

      <div
        className={cn('relative', dragOver && 'ring-2 ring-primary')}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes('Files')) {
            event.preventDefault();
            setDragOver(true);
          }
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={() => setDragOver(false)}
      >
        <EditorContent editor={editor} />
        {slashOpen ? (
          <div className="absolute left-3 top-10 z-10 w-48 rounded-md border bg-popover p-1 shadow-md" role="menu" aria-label="Insert block">
            {SLASH_COMMANDS.map((command) => (
              <button
                key={command.key}
                type="button"
                role="menuitem"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => runSlashCommand(command)}
                className="block w-full rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent"
              >
                {command.label}
              </button>
            ))}
          </div>
        ) : null}
        {dragOver ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-b-lg bg-primary/10 text-sm font-medium">
            Drop images to upload
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-1.5 text-xs text-muted-foreground">
        <span>Images upload as regular assets — paste or drop them anywhere in the text.</span>
        <span className="flex flex-wrap items-center gap-3">
          {textLimit !== undefined ? (
            <span
              className={cn('tabular-nums', overLimit && 'font-medium text-destructive')}
              role={overLimit ? 'alert' : undefined}
              aria-label={`${textLength} of ${textLimit} characters used`}
            >
              {textLength}/{textLimit} characters{overLimit ? ' — too long' : ''}
            </span>
          ) : null}
          {legacyDescription && !value ? (
            <button type="button" onClick={importLegacyText} className="font-medium text-primary underline-offset-2 hover:underline">
              Start from the existing plain-text description
            </button>
          ) : null}
        </span>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        aria-hidden
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = '';
          void insertUploadedImages(files);
        }}
      />
      <MediaPickerDialog
        open={mediaPickerOpen}
        onOpenChange={setMediaPickerOpen}
        multiple={false}
        kind="images"
        title="Insert image from media library"
        onSelect={(urls) => {
          const editor = editorRef.current;
          if (!editor || !urls[0]) return;
          editor.chain().focus().setImage({ src: urls[0] }).run();
        }}
      />
    </div>
  );
}
