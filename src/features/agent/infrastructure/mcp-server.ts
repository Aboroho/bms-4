import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

import { MCP_CAPABILITIES, TOOL_CAPABILITIES } from '../domain/capabilities';
import type { McpActorContext } from '../application/auth';
import { toEnvelopeError, type McpEnvelope } from '../application/errors';
import {
  MediaViewResult,
  createMediaFolderTool,
  getMediaFolderTool,
  getMediaTool,
  listMediaFoldersTool,
  listMediaTool,
  searchMediaTool,
  viewMediaTool,
  getCustomerTool,
  getInventoryMovements,
  getMarketingRecommendations,
  getOrder,
  getPendingApproval,
  getProduct,
  getProductSales,
  getPurchase,
  getPurchaseRecommendations,
  getRackLocation,
  getRegionalDemand,
  getSalesSummary,
  getStock,
  mediaBatchTool,
  moveMediaTool,
  renameMediaFolderTool,
  renameMediaTool,
  prepareProductClassificationUpdate,
  prepareProductContentUpdate,
  prepareProductMediaUpdate,
  prepareProductStatusUpdate,
  prepareProductStockPolicyUpdate,
  prepareProductVariantMediaUpdate,
  searchCustomers,
  searchOrders,
  searchProductImages,
  searchProducts,
  searchPurchases,
  uploadMediaBatchTool,
  uploadMediaFromUrlTool,
  uploadMediaTool,
} from '../application/tools';

/**
 * MCP server factory (single-admin agent model).
 *
 * One stateless server per authenticated request; tools close over the
 * service-key-authenticated context and delegate to application/tools.ts.
 * Every call passes the CENTRAL capability check below before the tool
 * body runs — TOOL_CAPABILITIES is the routing table, and a tool without
 * an enabled capability fails closed. There is intentionally no approval
 * decision tool and no generic execute/SQL tool: product changes require
 * an administrator's decision in the BMS approval interface.
 *
 * Every result uses the envelope { success, data?, error?, request_id } as
 * both JSON text content and structuredContent.
 */

const optionalText = (max: number) => z.string().trim().max(max).nullish();
const idString = z.string().trim().min(1).max(60);
const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const intField = (max: number) => z.number().int().min(0).max(max).nullish();

const sizeGuideShape = z.strictObject({
  title: optionalText(150),
  notes: optionalText(500),
  chart: z.strictObject({
    columns: z.array(z.string().trim().min(1).max(40)).min(1).max(6),
    rows: z.array(z.array(z.string().trim().max(40))).min(1).max(40),
  }),
});

const contentFields = {
  title: z.string().trim().min(2).max(150).optional(),
  shortDescription: optionalText(400),
  description: optionalText(10_000),
  seoTitle: optionalText(200),
  seoDescription: optionalText(400),
  socialTitle: optionalText(200),
  socialDescription: optionalText(400),
  socialImage: optionalText(1000),
  specifications: z.array(z.strictObject({ label: z.string().trim().min(1).max(80), value: z.string().trim().min(1).max(400) })).max(30).optional(),
  tags: z.array(z.strictObject({ label: z.string().trim().min(1).max(60) })).max(20).optional(),
  weightGrams: intField(1_000_000),
  productLengthMm: intField(100_000),
  productWidthMm: intField(100_000),
  productHeightMm: intField(100_000),
  capacityMl: intField(1_000_000),
  strapDropMm: intField(100_000),
  countryOfOrigin: optionalText(80),
  warrantyMonths: intField(600),
  warrantyDetails: optionalText(500),
  sizeGuideOverride: sizeGuideShape.nullable().optional(),
};

const mediaSourceShape = z
  .strictObject({
    url: z.string().trim().url().max(2000).optional(),
    filename: z.string().trim().min(1).max(300).optional(),
    provider: z.string().trim().min(1).max(100).optional(),
    pageUrl: z.string().trim().url().max(2000).optional(),
    attribution: z.string().trim().max(500).optional(),
    license: z.string().trim().max(200).optional(),
  })
  .optional();

const mediaImageShape = z.strictObject({
  url: z.string().trim().min(1).max(1000),
  alt: optionalText(200),
  source: mediaSourceShape,
});

const mediaFields = {
  primaryImage: optionalText(1000),
  images: z.array(mediaImageShape).max(12).optional(),
};

export function buildMcpServer(ctx: McpActorContext): McpServer {
  const server = new McpServer({ name: 'bms', version: '1.0.0' });

  const wrap = <Args,>(toolName: string, fn: (args: Args) => Promise<unknown>) => {
    return async (args: Args): Promise<CallToolResult> => {
      const capability = TOOL_CAPABILITIES[toolName];
      if (!capability || !(MCP_CAPABILITIES as readonly string[]).includes(capability)) {
        const envelope: McpEnvelope<never> = {
          success: false,
          error: { code: 'FORBIDDEN', message: `Tool ${toolName} is not enabled for the agent.` },
          request_id: ctx.correlationId,
        };
        return {
          content: [{ type: 'text', text: JSON.stringify(envelope) }],
          structuredContent: envelope as Record<string, unknown>,
          isError: true,
        };
      }
      try {
        const data = await fn(args);
        if (data instanceof MediaViewResult) {
          // view_media sandboxed path: the handler already enforced
          // media.read and size bounds — serve the bytes as real MCP
          // image content alongside the standard structured envelope.
          const envelope: McpEnvelope<unknown> = { success: true, data: data.data, request_id: ctx.correlationId };
          return {
            content: [
              { type: 'text', text: JSON.stringify(envelope) },
              { type: 'image', data: data.imageBase64, mimeType: data.mimeType },
            ],
            structuredContent: envelope as Record<string, unknown>,
          };
        }
        const envelope: McpEnvelope<unknown> = { success: true, data, request_id: ctx.correlationId };
        return {
          content: [{ type: 'text', text: JSON.stringify(envelope) }],
          structuredContent: envelope as Record<string, unknown>,
        };
      } catch (error) {
        const mapped = toEnvelopeError(error);
        if (mapped.status >= 500) {
          console.error('mcp tool failed', { tool: toolName, code: mapped.code, requestId: ctx.correlationId });
        }
        const envelope: McpEnvelope<never> = {
          success: false,
          error: { code: mapped.code, message: mapped.message },
          request_id: ctx.correlationId,
        };
        return {
          content: [{ type: 'text', text: JSON.stringify(envelope) }],
          structuredContent: envelope as Record<string, unknown>,
          isError: true,
        };
      }
    };
  };

  const readOnly = { readOnlyHint: true, openWorldHint: false } as const;
  const mutating = { readOnlyHint: false, openWorldHint: false } as const;

  // --- Products ------------------------------------------------------------
  server.registerTool(
    'search_products',
    {
      title: 'Search products',
      description: 'Search the BMS catalogue by keyword/category/status across all stores. Read-only. Returns id, title, SKU, status, category/brand, primary image, and price.',
      inputSchema: {
        query: z.string().trim().max(200).optional(),
        categoryId: z.string().trim().max(60).optional(),
        status: z.enum(['ACTIVE', 'INACTIVE', 'ARCHIVED']).optional(),
        page: z.number().int().min(1).max(1000).optional(),
        pageSize: z.number().int().min(1).max(50).optional(),
      },
      annotations: readOnly,
    },
    wrap('search_products', (args) => searchProducts(ctx, args)),
  );

  server.registerTool(
    'get_product',
    {
      title: 'Get product',
      description: 'Read one product with content, SEO fields, gallery, prices, variant costs, and identifiers. Read-only.',
      inputSchema: { productId: idString },
      annotations: readOnly,
    },
    wrap('get_product', (args) => getProduct(ctx, args)),
  );

  // --- Orders ---------------------------------------------------------------
  server.registerTool(
    'search_orders',
    {
      title: 'Search orders',
      description: 'Search orders across all stores by code/keyword, status, store, channel, phone, customer, or date range. Read-only, paginated.',
      inputSchema: {
        query: z.string().trim().max(200).optional(),
        status: z.string().trim().max(30).optional(),
        storeId: z.string().trim().max(60).optional(),
        channel: z.string().trim().max(40).optional(),
        phone: z.string().trim().max(40).optional(),
        customerName: z.string().trim().max(200).optional(),
        from: dateString.optional(),
        to: dateString.optional(),
        page: z.number().int().min(1).max(1000).optional(),
        pageSize: z.number().int().min(1).max(50).optional(),
      },
      annotations: readOnly,
    },
    wrap('search_orders', (args) => searchOrders(ctx, args)),
  );

  server.registerTool(
    'get_order',
    {
      title: 'Get order details',
      description: 'Read one order by id or exact code: customer, delivery snapshot, lines with prices/discounts/cost snapshots, financials (collectable, collections, charges), courier/consignment, status history, returns/refunds when present. Read-only.',
      inputSchema: {
        orderId: idString.optional(),
        code: z.string().trim().min(1).max(60).optional(),
      },
      annotations: readOnly,
    },
    wrap('get_order', (args) => getOrder(ctx, args)),
  );

  // --- Customers --------------------------------------------------------------
  server.registerTool(
    'search_customers',
    {
      title: 'Search customers',
      description: 'Search customers across all stores by name/code/phone. Read-only. Returns contact basics, order counts, and totals — never credentials or tokens.',
      inputSchema: {
        query: z.string().trim().max(200).optional(),
        status: z.enum(['ALL', 'ACTIVE', 'INACTIVE', 'ARCHIVED']).optional(),
        page: z.number().int().min(1).max(1000).optional(),
        pageSize: z.number().int().min(1).max(50).optional(),
      },
      annotations: readOnly,
    },
    wrap('search_customers', (args) => searchCustomers(ctx, args)),
  );

  server.registerTool(
    'get_customer',
    {
      title: 'Get customer details',
      description: 'Read one customer: contact info, addresses, order count, recent orders. Read-only; no authentication secrets exist in this projection.',
      inputSchema: { customerId: idString },
      annotations: readOnly,
    },
    wrap('get_customer', (args) => getCustomerTool(ctx, args)),
  );

  // --- Purchases ---------------------------------------------------------------
  server.registerTool(
    'search_purchases',
    {
      title: 'Search purchases',
      description: 'Search purchase orders across all stores by code/keyword, status, store, vendor. Read-only, paginated.',
      inputSchema: {
        query: z.string().trim().max(200).optional(),
        status: z.enum(['PENDING', 'PARTIALLY_RECEIVED', 'COMPLETE', 'CANCELLED']).optional(),
        storeId: z.string().trim().max(60).optional(),
        vendorId: z.string().trim().max(60).optional(),
        page: z.number().int().min(1).max(1000).optional(),
        pageSize: z.number().int().min(1).max(50).optional(),
      },
      annotations: readOnly,
    },
    wrap('search_purchases', (args) => searchPurchases(ctx, args)),
  );

  server.registerTool(
    'get_purchase',
    {
      title: 'Get purchase details',
      description: 'Read one purchase order: vendor, lines with ordered/received/lost/outstanding quantities and unit costs, receipts history. Read-only.',
      inputSchema: { purchaseId: idString },
      annotations: readOnly,
    },
    wrap('get_purchase', (args) => getPurchase(ctx, args)),
  );

  // --- Product proposals (approval-required) -----------------------------------
  server.registerTool(
    'prepare_product_content_update',
    {
      title: 'Propose product content update',
      description: 'Create ONE immutable approval proposal (optionally multi-product via items[], max 25) for editable content/details fields ONLY: title, short/description, SEO/social text+image, specifications, tags, weight/dimensions/capacity/strap, country of origin, warranty, size-guide override. Does NOT change any product. An administrator must approve the returned reference in the BMS approval interface before execution. Price, cost, SKU, barcode, attributes, category, slug, product type, status, brand, stock and variant fields are rejected.',
      inputSchema: z.strictObject({
        productId: idString.optional(),
        items: z.array(z.strictObject({ productId: idString, ...contentFields })).min(1).max(25).optional(),
        ...contentFields,
      }),
      annotations: mutating,
    },
    wrap('prepare_product_content_update', (args) => prepareProductContentUpdate(ctx, args)),
  );

  server.registerTool(
    'prepare_product_media_update',
    {
      title: 'Propose product media update',
      description: 'Create ONE immutable approval proposal (optionally multi-product via items[], max 25) for the primary image and/or gallery (max 12 images per product, ordering = array order, alt text, optional source/licence metadata). External image URLs are imported into the media library only after approval through the SSRF-safe importer. Does NOT change any product yet.',
      inputSchema: z.strictObject({
        productId: idString.optional(),
        items: z.array(z.strictObject({ productId: idString, ...mediaFields })).min(1).max(25).optional(),
        ...mediaFields,
      }),
      annotations: mutating,
    },
    wrap('prepare_product_media_update', (args) => prepareProductMediaUpdate(ctx, args)),
  );

  server.registerTool(
    'prepare_product_classification_update',
    {
      title: 'Propose product classification update',
      description: 'Create an approval proposal (single product or items[], max 25) for brand assignment (brandId; null clears) and/or featured flag. Category assignment is FORBIDDEN and rejected. Does NOT change the product.',
      inputSchema: z.strictObject({
        productId: idString.optional(),
        brandId: z.string().trim().min(1).max(191).nullish(),
        isFeatured: z.boolean().optional(),
        items: z
          .array(
            z.strictObject({
              productId: idString,
              brandId: z.string().trim().min(1).max(191).nullish(),
              isFeatured: z.boolean().optional(),
            }),
          )
          .min(1)
          .max(25)
          .optional(),
      }),
      annotations: mutating,
    },
    wrap('prepare_product_classification_update', (args) => prepareProductClassificationUpdate(ctx, args)),
  );

  server.registerTool(
    'prepare_product_status_update',
    {
      title: 'Propose product status update',
      description: 'Create approval proposal(s) to activate (status ACTIVE) or deactivate (status INACTIVE) existing products. Single product or items[] (max 25). Archived products are refused. Does NOT change any product.',
      inputSchema: z.strictObject({
        productId: idString.optional(),
        status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
        items: z
          .array(z.strictObject({ productId: idString, status: z.enum(['ACTIVE', 'INACTIVE']) }))
          .min(1)
          .max(25)
          .optional(),
      }),
      annotations: mutating,
    },
    wrap('prepare_product_status_update', (args) => prepareProductStatusUpdate(ctx, args)),
  );

  server.registerTool(
    'prepare_product_stock_policy_update',
    {
      title: 'Propose product stock-policy update',
      description: 'Create an approval proposal (single product or items[], max 25) for low-stock alert thresholds: the product default (lowStockThreshold; null clears to no default) and/or per-variant overrides (variantThresholds). Thresholds only — no quantities, balances, or movements are ever changed. Does NOT change the product.',
      inputSchema: z.strictObject({
        productId: idString.optional(),
        lowStockThreshold: intField(100_000),
        variantThresholds: z
          .array(z.strictObject({ variantId: idString, lowStockThreshold: z.number().int().min(0).max(100_000).nullable() }))
          .max(200)
          .optional(),
        items: z
          .array(
            z.strictObject({
              productId: idString,
              lowStockThreshold: intField(100_000),
              variantThresholds: z
                .array(z.strictObject({ variantId: idString, lowStockThreshold: z.number().int().min(0).max(100_000).nullable() }))
                .max(200)
                .optional(),
            }),
          )
          .min(1)
          .max(25)
          .optional(),
      }),
      annotations: mutating,
    },
    wrap('prepare_product_stock_policy_update', (args) => prepareProductStockPolicyUpdate(ctx, args)),
  );

  server.registerTool(
    'prepare_product_variant_media_update',
    {
      title: 'Propose variant media update',
      description: 'Create an approval proposal for EXISTING variants only: variant image (imageUrl; null clears to inheritance; external URLs import on approval) and/or active state (isActive). Single variant or items[] (max 25; several variants of one product allowed). Variant SKU, barcode, prices, cost and attributes are FORBIDDEN and rejected. Does NOT change any product.',
      inputSchema: z.strictObject({
        productId: idString.optional(),
        variantId: idString.optional(),
        imageUrl: optionalText(1000),
        isActive: z.boolean().optional(),
        source: mediaSourceShape,
        items: z
          .array(
            z.strictObject({
              productId: idString,
              variantId: idString,
              imageUrl: optionalText(1000),
              isActive: z.boolean().optional(),
              source: mediaSourceShape,
            }),
          )
          .min(1)
          .max(25)
          .optional(),
      }),
      annotations: mutating,
    },
    wrap('prepare_product_variant_media_update', (args) => prepareProductVariantMediaUpdate(ctx, args)),
  );

  // --- Media library -------------------------------------------------------------
  const mediaSortFields = {
    sort: z.enum(['createdAt', 'name', 'sizeBytes', 'mimeType']).optional(),
    sortDir: z.enum(['asc', 'desc']).optional(),
    page: z.number().int().min(1).max(1000).optional(),
    pageSize: z.number().int().min(1).max(100).optional(),
  };

  server.registerTool(
    'list_media',
    {
      title: 'List media files',
      description: 'List media-library files with pagination. Requires the media.read permission. Omit folderId to list the whole library (most recent first); pass folderId (null = root) to list one folder; pass query to search by filename/original filename/folder name instead. Optional mimeType filter (exact type or prefix like "image/*"). Returns public metadata and viewable URLs — never internal storage paths.',
      inputSchema: {
        folderId: z.string().trim().max(60).nullish(),
        query: z.string().trim().max(200).optional(),
        mimeType: z.string().trim().max(100).optional(),
        ...mediaSortFields,
      },
      annotations: readOnly,
    },
    wrap('list_media', (args) => listMediaTool(ctx, args)),
  );

  server.registerTool(
    'search_media',
    {
      title: 'Search media files',
      description: 'Search the media library by filename, original filename, or containing folder name. Requires the media.read permission. Paginated; optional folderId and mimeType filters. Returns public metadata and viewable URLs — never internal storage paths.',
      inputSchema: {
        query: z.string().trim().min(1).max(200),
        folderId: z.string().trim().max(60).nullish(),
        mimeType: z.string().trim().max(100).optional(),
        ...mediaSortFields,
      },
      annotations: readOnly,
    },
    wrap('search_media', (args) => searchMediaTool(ctx, args)),
  );

  server.registerTool(
    'list_media_folders',
    {
      title: 'List media folders',
      description: 'List the media-library folder tree (nested, with per-folder file counts) for navigation. Requires the media.read permission. Read-only.',
      inputSchema: {},
      annotations: readOnly,
    },
    wrap('list_media_folders', () => listMediaFoldersTool(ctx)),
  );

  server.registerTool(
    'get_media_folder',
    {
      title: 'Inspect media folder',
      description: 'Inspect one media folder: breadcrumbs, subfolders, and file count. Requires the media.read permission. Read-only.',
      inputSchema: { folderId: idString },
      annotations: readOnly,
    },
    wrap('get_media_folder', (args) => getMediaFolderTool(ctx, args)),
  );

  server.registerTool(
    'get_media',
    {
      title: 'Inspect media file',
      description: 'Get full public metadata for one media file by id: filenames, MIME type, size, image dimensions, folder, alt text, viewable URL, reference count, and owning-record references. Requires the media.read permission. Read-only.',
      inputSchema: { mediaId: idString },
      annotations: readOnly,
    },
    wrap('get_media', (args) => getMediaTool(ctx, args)),
  );

  server.registerTool(
    'view_media',
    {
      title: 'View media image content',
      description: 'View a media file\'s actual image content. Requires the media.read permission. Images up to 4 MB are returned as MCP image content (plus metadata in structuredContent); larger images and non-images return metadata with a viewable URL and an explanation instead.',
      inputSchema: { mediaId: idString },
      annotations: readOnly,
    },
    wrap('view_media', (args) => viewMediaTool(ctx, args)),
  );

  server.registerTool(
    'search_product_images',
    {
      title: 'Search product images',
      description: 'Search existing BMS media-library images AND external licence-aware image candidates by keyword. External candidates carry source page URL, provider, attribution, and provider-reported licence labelled unverified. Read-only.',
      inputSchema: {
        query: z.string().trim().min(1).max(200),
        limit: z.number().int().min(1).max(50).optional(),
        externalLimit: z.number().int().min(0).max(50).optional(),
      },
      annotations: readOnly,
    },
    wrap('search_product_images', (args) => searchProductImages(ctx, args)),
  );

  server.registerTool(
    'create_media_folder',
    {
      title: 'Create media folder',
      description: 'Create a folder in the BMS media library (optionally under a parent folder). This is the only folder operation the agent may perform — no rename, move, copy, trash, or delete.',
      inputSchema: z.strictObject({
        name: z.string().trim().min(1).max(120),
        parentId: z.string().trim().max(60).nullish(),
      }),
      annotations: mutating,
    },
    wrap('create_media_folder', (args) => createMediaFolderTool(ctx, args)),
  );

  server.registerTool(
    'upload_media',
    {
      title: 'Upload media file',
      description: 'Upload a file\'s actual bytes (base64 content) into the media library through the existing validated pipeline: extension/MIME allowlists, content-signature verification, and size limits all apply; the detected (not declared) MIME type is stored. Requires the media.write permission. Retrying the same file into the same folder returns the existing asset (deduplicated: true) instead of a duplicate. Uploading never modifies a product and never deletes anything. Returns the media id, stored filename, URL, dimensions, and warnings.',
      inputSchema: z.strictObject({
        filename: z.string().trim().min(1).max(300),
        contentBase64: z.string().min(1).max(40_000_000),
        mimeType: z.string().trim().max(150).optional(),
        folderId: z.string().trim().max(60).nullish(),
        altText: z.string().trim().max(200).nullish(),
        description: z.string().trim().max(500).nullish(),
        idempotencyKey: z.string().trim().max(200).nullish(),
      }),
      annotations: mutating,
    },
    wrap('upload_media', (args) => uploadMediaTool(ctx, args)),
  );

  server.registerTool(
    'upload_media_from_url',
    {
      title: 'Import media from URL',
      description: 'Import an external http(s) image URL into the media library through the existing SSRF-safe importer (DNS/private-IP blocking, redirect re-validation, size/timeout/signature checks). Use for selected external image-search candidates.',
      inputSchema: z.strictObject({
        url: z.string().trim().url().max(2000),
        folderId: z.string().trim().max(60).nullish(),
        filename: z.string().trim().min(1).max(300).optional(),
      }),
      annotations: mutating,
    },
    wrap('upload_media_from_url', (args) => uploadMediaFromUrlTool(ctx, args)),
  );

  server.registerTool(
    'upload_media_batch',
    {
      title: 'Upload multiple media files',
      description: 'Upload 1–10 files\' actual bytes (base64 each) in one call through the same validated pipeline as upload_media. Requires the media.write permission. Each file is independent: the result reports per-file success/failure with error codes, and one bad file never discards the others. Retrying a file that already landed returns it deduplicated instead of duplicating it.',
      inputSchema: z.strictObject({
        folderId: z.string().trim().max(60).nullish(),
        files: z.array(z.strictObject({
          filename: z.string().trim().min(1).max(300),
          contentBase64: z.string().min(1).max(40_000_000),
          mimeType: z.string().trim().max(150).optional(),
          altText: z.string().trim().max(200).nullish(),
          description: z.string().trim().max(500).nullish(),
        })).min(1).max(10),
      }),
      annotations: mutating,
    },
    wrap('upload_media_batch', (args) => uploadMediaBatchTool(ctx, args)),
  );

  server.registerTool(
    'move_media',
    {
      title: 'Move media to folder',
      description: 'Move 1–50 existing media assets to another folder (or library root). Moving is the only reorganization the agent may perform — no copy, rename, trash, or delete.',
      inputSchema: z.strictObject({
        assetIds: z.array(z.string().trim().min(1).max(60)).min(1).max(50),
        folderId: z.string().trim().max(60).nullish(),
      }),
      annotations: mutating,
    },
    wrap('move_media', (args) => moveMediaTool(ctx, args)),
  );

  server.registerTool(
    'rename_media',
    {
      title: 'Rename media file',
      description: 'Rename an existing media file by id. Requires the media.rename permission. Applies the Media Manager rename rules: an omitted extension keeps the current one, a different extension must be equivalent (the file type never changes), duplicate names in the same folder are rejected, the physical storage object is moved, and product references are rewritten. Returns the updated public metadata.',
      inputSchema: z.strictObject({
        mediaId: idString,
        newFilename: z.string().trim().min(1).max(300),
      }),
      annotations: mutating,
    },
    wrap('rename_media', (args) => renameMediaTool(ctx, args)),
  );

  server.registerTool(
    'rename_folder',
    {
      title: 'Rename media folder',
      description: 'Rename an existing media folder by id. Requires the media.folder_manage permission. Applies the Media Manager folder rules: sibling-name collisions are rejected, the whole storage prefix is moved, subtree paths and product references are rewritten, and the folder id/hierarchy are preserved. Returns the updated folder.',
      inputSchema: z.strictObject({
        folderId: idString,
        newName: z.string().trim().min(1).max(120),
      }),
      annotations: mutating,
    },
    wrap('rename_folder', (args) => renameMediaFolderTool(ctx, args)),
  );

  const batchOperationId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'operation_id: 1-64 letters, digits, "_" or "-"');
  const batchOpBase = {
    operation_id: batchOperationId,
    depends_on: z.array(batchOperationId).max(10).optional(),
  };
  const mediaBatchOperationSchema = z.discriminatedUnion('type', [
    z.strictObject({ ...batchOpBase, type: z.literal('list_media'), arguments: z.strictObject({ folderId: z.string().trim().max(60).nullish(), query: z.string().trim().max(200).optional(), mimeType: z.string().trim().max(100).optional(), ...mediaSortFields }).optional() }),
    z.strictObject({ ...batchOpBase, type: z.literal('search_media'), arguments: z.strictObject({ query: z.string().trim().min(1).max(200), folderId: z.string().trim().max(60).nullish(), mimeType: z.string().trim().max(100).optional(), ...mediaSortFields }) }),
    z.strictObject({ ...batchOpBase, type: z.literal('list_media_folders'), arguments: z.strictObject({}).optional() }),
    z.strictObject({ ...batchOpBase, type: z.literal('get_media_folder'), arguments: z.strictObject({ folderId: idString }) }),
    z.strictObject({ ...batchOpBase, type: z.literal('get_media'), arguments: z.strictObject({ mediaId: idString }) }),
    z.strictObject({ ...batchOpBase, type: z.literal('upload_media'), arguments: z.strictObject({ filename: z.string().trim().min(1).max(300), contentBase64: z.string().min(1).max(40_000_000), mimeType: z.string().trim().max(150).optional(), folderId: z.string().trim().max(60).nullish(), altText: z.string().trim().max(200).nullish(), description: z.string().trim().max(500).nullish(), idempotencyKey: z.string().trim().max(200).nullish() }) }),
    z.strictObject({ ...batchOpBase, type: z.literal('create_media_folder'), arguments: z.strictObject({ name: z.string().trim().min(1).max(120), parentId: z.string().trim().max(60).nullish() }) }),
    z.strictObject({ ...batchOpBase, type: z.literal('rename_media'), arguments: z.strictObject({ mediaId: idString, newFilename: z.string().trim().min(1).max(300) }) }),
    z.strictObject({ ...batchOpBase, type: z.literal('rename_folder'), arguments: z.strictObject({ folderId: idString, newName: z.string().trim().min(1).max(120) }) }),
    z.strictObject({ ...batchOpBase, type: z.literal('move_media'), arguments: z.strictObject({ mediaId: idString.optional(), assetIds: z.array(z.string().trim().min(1).max(60)).min(1).max(50).optional(), folderId: z.string().trim().max(60).nullish() }) }),
  ]);

  server.registerTool(
    'media_batch',
    {
      title: 'Batch media operations',
      description: 'Execute multiple media operations in ONE call (max 25), in declared order, through the same Media Manager services and per-operation permission checks as the individual tools. Each operation: { operation_id (unique, [A-Za-z0-9_-]{1,64}), type, arguments, depends_on? }. Types: list_media, search_media, list_media_folders, get_media_folder, get_media, upload_media, create_media_folder, rename_media, rename_folder, move_media — arguments match the corresponding individual tool. Reference earlier results with whole-string values "$operation_id" (primary id) or "$operation_id.field.path" (e.g. "$mk.id" for a created folder id, "$up.id" for an uploaded file, "$mv.moved.0.id"); referenced operations must appear earlier. Permissions are checked per operation (media.read/write/rename/move/folder_manage) — a batch cannot bypass authorization. stop_on_error=true halts after the first failure; false continues independent operations. Dependents of failed/skipped operations are skipped with DEPENDENCY_FAILED, never executed. The batch is NOT atomic: the response reports overall status (success|partial_success|failed) plus per-operation results; successful operations stand and failed uploads are cleaned up. Upload retries are deduplicated by content.',
      inputSchema: z.strictObject({
        operations: z.array(mediaBatchOperationSchema).min(1).max(25),
        stop_on_error: z.boolean().optional(),
      }),
      annotations: mutating,
    },
    wrap('media_batch', (args) => mediaBatchTool(ctx, args)),
  );

  // --- Approvals (read-only from MCP) ---------------------------------------------
  server.registerTool(
    'get_pending_approval',
    {
      title: 'Get approval request',
      description: 'Read an approval request by exact reference (APR-…): status, expiry, item previews, counts. Read-only — decisions are made by an administrator in the BMS approval interface; the agent cannot approve.',
      inputSchema: { reference: z.string().trim().min(1).max(60) },
      annotations: readOnly,
    },
    wrap('get_pending_approval', (args) => getPendingApproval(ctx, args)),
  );

  // --- Sales / marketing research (read-only, all stores) --------------------------
  server.registerTool(
    'get_sales_summary',
    {
      title: 'Get sales summary',
      description: 'Aggregated sales by channel for a date range (YYYY-MM-DD, max 366 days) using BMS sales-report semantics (cancelled excluded; ordered vs realised distinguished). Read-only, all stores unless storeId is given.',
      inputSchema: {
        from: dateString.optional(),
        to: dateString.optional(),
        storeId: z.string().trim().max(60).optional(),
        channel: z.string().trim().max(40).optional(),
        categoryId: z.string().trim().max(60).optional(),
      },
      annotations: readOnly,
    },
    wrap('get_sales_summary', (args) => getSalesSummary(ctx, args)),
  );

  server.registerTool(
    'get_product_sales',
    {
      title: 'Get product sales',
      description: 'Product/variant ordered vs realised units and realised net sales, with previous-period comparison. Optionally restrict to one productId (exact). Read-only.',
      inputSchema: {
        from: dateString.optional(),
        to: dateString.optional(),
        productId: z.string().trim().max(60).optional(),
        variant: z.boolean().optional(),
        storeId: z.string().trim().max(60).optional(),
        channel: z.string().trim().max(40).optional(),
        limit: z.number().int().min(1).max(200).optional(),
      },
      annotations: readOnly,
    },
    wrap('get_product_sales', (args) => getProductSales(ctx, args)),
  );

  server.registerTool(
    'get_regional_product_demand',
    {
      title: 'Get regional product demand',
      description: 'Demand and realised sales aggregated by delivery district (or upazila) from order snapshots, optionally for one exact product. No customer PII is returned. Read-only.',
      inputSchema: {
        from: dateString.optional(),
        to: dateString.optional(),
        productId: z.string().trim().max(60).optional(),
        groupBy: z.enum(['district', 'upazila']).optional(),
        storeId: z.string().trim().max(60).optional(),
        channel: z.string().trim().max(40).optional(),
      },
      annotations: readOnly,
    },
    wrap('get_regional_product_demand', (args) => getRegionalDemand(ctx, args)),
  );

  server.registerTool(
    'get_marketing_recommendations',
    {
      title: 'Get marketing recommendations',
      description: 'Evidence-based suggestions for what to promote: top realised sellers with ordered-vs-realised units, content/media readiness, all-store stock, data-quality/confidence labelling. Advisory only — never publishes campaigns, spends budget, or claims ROAS. Read-only.',
      inputSchema: {
        from: dateString.optional(),
        to: dateString.optional(),
        limit: z.number().int().min(1).max(10).optional(),
      },
      annotations: readOnly,
    },
    wrap('get_marketing_recommendations', (args) => getMarketingRecommendations(ctx, args)),
  );

  server.registerTool(
    'get_purchase_recommendations',
    {
      title: 'Get purchase recommendations',
      description: 'Replenishment suggestions from realised demand, all-store stock, in-transit and outstanding purchase quantities. Lead time is measured from actual purchase-to-receipt history when available (never from purchase-date gaps). Recommendation-only: creates no purchase orders. Read-only.',
      inputSchema: {
        productId: z.string().trim().max(60).optional(),
        windowDays: z.number().int().min(1).max(180).optional(),
        leadTimeDays: z.number().int().min(1).max(90).optional(),
        safetyDays: z.number().int().min(0).max(90).optional(),
        limit: z.number().int().min(1).max(25).optional(),
      },
      annotations: readOnly,
    },
    wrap('get_purchase_recommendations', (args) => getPurchaseRecommendations(ctx, args)),
  );

  // --- Inventory (all stores) -------------------------------------------------------
  server.registerTool(
    'get_stock',
    {
      title: 'Get stock',
      description: 'Stock buckets (available, booked, in transit, damaged, complete, lost, in-air, …) for one product across all stores. Read-only.',
      inputSchema: { productId: idString },
      annotations: readOnly,
    },
    wrap('get_stock', (args) => getStock(ctx, args)),
  );

  server.registerTool(
    'get_inventory_movements',
    {
      title: 'Get inventory movements',
      description: 'Inventory movement history across all stores, optionally filtered by store, stock item, bucket, movement/reference type, or keyword. Read-only, paginated.',
      inputSchema: {
        storeId: z.string().trim().max(60).optional(),
        stockItemId: z.string().trim().max(60).optional(),
        bucket: z.string().trim().max(40).optional(),
        movementType: z.string().trim().max(60).optional(),
        referenceType: z.string().trim().max(60).optional(),
        referenceId: z.string().trim().max(60).optional(),
        query: z.string().trim().max(200).optional(),
        page: z.number().int().min(1).max(1000).optional(),
        pageSize: z.number().int().min(1).max(100).optional(),
      },
      annotations: readOnly,
    },
    wrap('get_inventory_movements', (args) => getInventoryMovements(ctx, args)),
  );

  server.registerTool(
    'get_rack_location',
    {
      title: 'Get rack location',
      description: 'Rack numbers and quantities for one variant/stock item in one store (all-store read). Read-only.',
      inputSchema: {
        storeId: idString,
        productId: z.string().trim().max(60).optional(),
        variantId: z.string().trim().max(60).optional(),
        stockItemId: z.string().trim().max(60).optional(),
      },
      annotations: readOnly,
    },
    wrap('get_rack_location', (args) => getRackLocation(ctx, args)),
  );

  return server;
}
