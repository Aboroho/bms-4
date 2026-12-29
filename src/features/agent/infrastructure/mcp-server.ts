import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

import { MCP_CAPABILITIES, TOOL_CAPABILITIES } from '../domain/capabilities';
import type { McpActorContext } from '../application/auth';
import { toEnvelopeError, type McpEnvelope } from '../application/errors';
import {
  createMediaFolderTool,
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
  moveMediaTool,
  prepareProductContentUpdate,
  prepareProductMediaUpdate,
  searchCustomers,
  searchOrders,
  searchProductImages,
  searchProducts,
  searchPurchases,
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
      description: 'Create an immutable approval proposal for product content fields ONLY (title, short/description, SEO/social text, specifications, tags). Does NOT change the product. An administrator must approve the returned reference in the BMS approval interface before it executes. Price, cost, SKU, stock, status, category and brand fields are rejected.',
      inputSchema: z.strictObject({
        productId: idString,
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
      }),
      annotations: mutating,
    },
    wrap('prepare_product_content_update', (args) => prepareProductContentUpdate(ctx, args)),
  );

  server.registerTool(
    'prepare_product_media_update',
    {
      title: 'Propose product media update',
      description: 'Create an immutable approval proposal for the primary image and/or gallery (max 12 images, alt text, optional source/licence metadata). External image URLs are imported into the media library only after approval. Does NOT change the product yet.',
      inputSchema: z.strictObject({
        productId: idString,
        primaryImage: optionalText(1000),
        images: z
          .array(
            z.strictObject({
              url: z.string().trim().min(1).max(1000),
              alt: optionalText(200),
              source: z
                .strictObject({
                  url: z.string().trim().url().max(2000).optional(),
                  filename: z.string().trim().min(1).max(300).optional(),
                  provider: z.string().trim().min(1).max(100).optional(),
                  pageUrl: z.string().trim().url().max(2000).optional(),
                  attribution: z.string().trim().max(500).optional(),
                  license: z.string().trim().max(200).optional(),
                })
                .optional(),
            }),
          )
          .max(12)
          .optional(),
      }),
      annotations: mutating,
    },
    wrap('prepare_product_media_update', (args) => prepareProductMediaUpdate(ctx, args)),
  );

  // --- Media library -------------------------------------------------------------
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
      description: 'Upload a file (base64 content) into the media library through the existing validated pipeline: extension/MIME allowlists, content-signature verification, and size limits all apply. Uploading never deletes anything.',
      inputSchema: z.strictObject({
        filename: z.string().trim().min(1).max(300),
        contentBase64: z.string().min(1).max(40_000_000),
        mimeType: z.string().trim().max(150).optional(),
        folderId: z.string().trim().max(60).nullish(),
        altText: z.string().trim().max(200).nullish(),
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
