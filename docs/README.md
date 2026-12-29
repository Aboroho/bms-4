# Documentation

Living reference documentation for the Shoes & Bags BMS. These notes describe
the implementation as checked in; the code, Prisma schema and permission
catalogue are the source of truth when anything here disagrees.

## Reading order

1. [Business model](business-model.md) — actors, commercial scope, and operating model.
2. [Domain and database mapping](domain-database-mapping.md) — principal entities, relationships, and invariants.
3. [Backend architecture](backend-architecture.md), [frontend architecture](frontend-architecture.md), and the [dependency rules](architecture/dependency-rules.md).
4. [User journeys](user-journeys.md), [permission matrix](permission-matrix.md), and the [inventory](inventory-workflow.md), [order](order-workflow.md), [purchase](purchase-workflow.md) and [catalogue](catalogue-module.md) workflows.
5. [Courier integration](courier-integration.md), the [Steadfast booking reference](integrations/steadfast-booking.md) and the [Steadfast fraud-check reference](integrations/steadfast-fraud-check.md), the [platform integration system](integrations/platform-integration-system.md), [accounting](accounting.md), [payment batches](payment-batches.md), and the [money/batch diagrams](architecture/money-and-batches.md).
6. [Ecommerce architecture](ecommerce-architecture.md), [platform](ecommerce-platform.md), [site data model](ecommerce-site-data-model.md), [API reference](ecommerce-api-reference.md), [delivery](ecommerce-delivery-system.md), [payments](ecommerce-payment-system.md), [tracking](ecommerce-tracking-system.md), and [page flows](ecommerce-page-flows.md). The maintainer reference is [developer/ecommerce-api-internals.md](developer/ecommerce-api-internals.md).
7. [Approval engine](architecture/approvals-engine.md) and the [MCP agent server](integrations/mcp-server.md) with its [tool catalogue](integrations/mcp-tools.md).
8. [API reference](api-reference.md), [internal API](api/internal-api.md), and [security and performance](security-performance.md).
   The [media library API](api/media-library.md) and [media manager architecture](architecture/media-manager.md) cover the centralized file library.
8. [Stock visibility](stock-visibility.md), [unified conversations](unified-conversations.md), and [meta messaging](meta-messaging.md).

## Operations

- [Data-preserving upgrades](operations/data-preserving-upgrades.md) — how
  schema changes reach real databases without risking business data, including
  the single-baseline migration model.
- [Docker deployment (Dokploy)](operations/deployment-docker.md) — the
  single-service Compose architecture, PostgreSQL/Redis reachability,
  persistent media volume, maintenance commands and verification steps.
- [Permission adoption procedure](permission-adoption-procedure.md) — the
  first-production permission bootstrap: baseline initialisation, role
  seeding, and how the store scopes are derived from permissions.

## Contents

- `README.md` (this index)
- `accounting.md`
- `api-reference.md`
- `api/internal-api.md`
- `architecture/dependency-rules.md`
- `architecture/money-and-batches.md`
- `backend-architecture.md`
- `business-model.md`
- `catalogue-module.md`
- `courier-integration.md`
- `developer/ecommerce-api-internals.md`
- `domain-database-mapping.md`
- `ecommerce-api-reference.md`
- `ecommerce-architecture.md`
- `ecommerce-delivery-system.md`
- `ecommerce-page-flows.md`
- `ecommerce-payment-system.md`
- `ecommerce-platform.md`
- `ecommerce-site-data-model.md`
- `ecommerce-tracking-system.md`
- `frontend-architecture.md`
- `integrations/mcp-server.md`
- `integrations/mcp-tools.md`
- `architecture/approvals-engine.md`
- `integrations/steadfast-booking.md`
- `integrations/steadfast-fraud-check.md`
- `inventory-workflow.md`
- `meta-messaging.md`
- `operations/data-preserving-upgrades.md`
- `operations/deployment-docker.md`
- `order-workflow.md`
- `payment-batches.md`
- `permission-adoption-procedure.md`
- `permission-matrix.md`
- `purchase-workflow.md`
- `security-performance.md`
- `stock-visibility.md`
- `unified-conversations.md`
- `user-journeys.md`
