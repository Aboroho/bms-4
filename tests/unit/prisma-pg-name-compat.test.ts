import { describe, expect, it } from 'vitest';
import { patchPrismaPgCatalogNames } from '../../scripts/prisma-pg-name-compat.mjs';

describe('Prisma PostgreSQL catalog type compatibility', () => {
  it('normalizes internal char and name metadata fields to text', async () => {
    const result = {
      fields: [
        { name: 'relkind', dataTypeID: 18 },
        { name: 'relname', dataTypeID: 19 },
        { name: 'description', dataTypeID: 25 },
        { name: 'bpchar_column', dataTypeID: 1042 },
      ],
      rows: [],
    };
    const client = { query: async () => result };
    const pool = { connect: async () => client };
    const adapter = { underlyingDriver: () => pool };
    const factory = {
      connect: async () => adapter,
      connectToShadowDb: async () => adapter,
    };

    const connectedAdapter = await patchPrismaPgCatalogNames(factory).connect();
    const connectedClient = await connectedAdapter.underlyingDriver().connect();
    const returned = await connectedClient.query('SELECT catalog metadata');

    expect(returned.fields.map((field: { dataTypeID: number }) => field.dataTypeID)).toEqual([
      25,
      25,
      25,
      1042,
    ]);
  });
});
