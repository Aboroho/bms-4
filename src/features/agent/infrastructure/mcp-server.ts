import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

import type { McpActorContext } from '../application/auth';
import { toEnvelopeError, type McpEnvelope } from '../application/errors';
import {
  approvePendingChange,
  getMarketingRecommendations,
  getPendingApproval,
  getProduct,
  getProductSales,
  getPurchaseRecommendations,
  getRegionalDemand,
  getRackLocation,
  getSalesSummary,
  getStock,
  prepareProductContentUpdate,
  prepareProductMediaUpdate,
  rejectPendingChange,
  searchProductImages,
  searchProducts,
} from '../application/tools';

/**
 * MCP server factory. One stateless server instance per authenticated
 * request; tools close over the verified actor context and delegate to the
 * tool services in application/tools.ts. Only the tools registered here
 * exist — there is intentionally no generic execute/SQL tool.
 *
 * Every result uses the envelope { success, data?, error?, request_id } as
 * both JSON text content and structuredContent.
 */

const optionalText = (max: number) => z.string().trim().max(max).nullish();

export function buildMcpServer(ctx: McpActorContext): McpServer {
  const server = new McpServer({ name: 'bms', version: '1.0.0' });

  const wrap = <Args,>(toolName: string, fn: (args: Args) => Promise<unknown>) => {
    return async (args: Args): Promise<CallToolResult> => {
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

  server.registerTool(
    'search_products',
    {
      title: 'Search products',
      description: 'Search the BMS catalogue by keyword/category/status. Read-only. Returns product id, title, SKU, status, category/brand and primary image URL.',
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
      description: 'Read one product with its content, SEO fields, gallery and variant identifiers. Read-only. Never includes prices or costs.',
      inputSchema: { productId: z.string().trim().min(1).max(60) },
      annotations: readOnly,
    },
    wrap('get_product', (args) => getProduct(ctx, args)),
  );

  server.registerTool(
    'prepare_product_content_update',
    {
      title: 'Propose product content update',
      description: 'Create an immutable approval proposal for product content fields (title, descriptions, SEO/social text, specifications, tags). Does NOT change the product. A human must approve the returned reference before anything executes. Price, cost, SKU, stock and status fields are rejected.',
      // Strict object: any field outside the allowlist (price, cost, SKU,
      // stock, status, ...) is rejected at the MCP boundary instead of
      // being silently dropped.
      inputSchema: z.strictObject({
        productId: z.string().trim().min(1).max(60),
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
      description: 'Create an immutable approval proposal for the primary image and/or gallery (max 12 images, with alt text and optional source metadata). External image URLs are imported into the media library only after approval. Does NOT change the product yet.',
      inputSchema: z.strictObject({
        productId: z.string().trim().min(1).max(60),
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

  server.registerTool(
    'search_product_images',
    {
      title: 'Search product images',
      description: 'Search existing BMS media-library images by keyword for use in a media proposal. Read-only. External web image search is not performed and results carry no usage-rights guarantee.',
      inputSchema: {
        query: z.string().trim().min(1).max(200),
        limit: z.number().int().min(1).max(50).optional(),
      },
      annotations: readOnly,
    },
    wrap('search_product_images', (args) => searchProductImages(ctx, args)),
  );

  server.registerTool(
    'get_pending_approval',
    {
      title: 'Get approval request',
      description: 'Read an approval request by its exact reference (APR-…): status, expiry, item previews, counts, and which actions the current actor may take. Read-only.',
      inputSchema: { reference: z.string().trim().min(1).max(60) },
      annotations: readOnly,
    },
    wrap('get_pending_approval', (args) => getPendingApproval(ctx, args)),
  );

  server.registerTool(
    'approve_pending_change',
    {
      title: 'Approve and execute a proposal',
      description: 'HUMAN ONLY (requires a verified identity assertion): approve the exact proposal (one item, or all pending items when itemId is omitted) and execute it through the normal BMS commands. Returns per-item outcomes; already-applied items return their stored result.',
      inputSchema: {
        reference: z.string().trim().min(1).max(60),
        itemId: z.string().trim().min(1).max(60).optional(),
      },
      annotations: mutating,
    },
    wrap('approve_pending_change', (args) => approvePendingChange(ctx, args)),
  );

  server.registerTool(
    'reject_pending_change',
    {
      title: 'Reject a proposal',
      description: 'HUMAN ONLY (requires a verified identity assertion): reject one pending item, or the whole request when itemId is omitted. Records the decision in the audit history.',
      inputSchema: {
        reference: z.string().trim().min(1).max(60),
        itemId: z.string().trim().min(1).max(60).optional(),
        reason: z.string().trim().max(500).optional(),
      },
      annotations: mutating,
    },
    wrap('reject_pending_change', (args) => rejectPendingChange(ctx, args)),
  );

  server.registerTool(
    'get_sales_summary',
    {
      title: 'Get sales summary',
      description: 'Aggregated sales by channel for a date range (YYYY-MM-DD, max 366 days) using BMS sales-report semantics (cancelled excluded; net = realised delivered/exchanged). Read-only.',
      inputSchema: {
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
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
      description: 'Product/variant sales (units and realised net sales) with a previous-period comparison. Optionally restrict to one productId. Read-only.',
      inputSchema: {
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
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
      description: 'Demand and realised sales aggregated by delivery district (or upazila) from order snapshots. No customer PII is returned. Read-only.',
      inputSchema: {
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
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
      description: 'Evidence-based suggestions for what to promote: top realised sellers, content/media readiness, visible stock, and top demand regions. Advisory only — never publishes campaigns or spends budget. Read-only.',
      inputSchema: {
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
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
      description: 'Replenishment suggestions from recent demand, visible stock, in-transit and outstanding purchase quantities, with the formula and assumptions stated. Recommendation-only: creates no purchase orders and exposes no costs. Read-only.',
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

  server.registerTool(
    'get_stock',
    {
      title: 'Get stock',
      description: 'Stock buckets (available, booked, in transit, …) for one product across the stores the actor may view inventory in. Read-only, permission-scoped.',
      inputSchema: { productId: z.string().trim().min(1).max(60) },
      annotations: readOnly,
    },
    wrap('get_stock', (args) => getStock(ctx, args)),
  );

  server.registerTool(
    'get_rack_location',
    {
      title: 'Get rack location',
      description: 'Rack numbers and quantities for one variant/stock item in one store the actor may view racks in. Read-only, permission-scoped.',
      inputSchema: {
        storeId: z.string().trim().min(1).max(60),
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
