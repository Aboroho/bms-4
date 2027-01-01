import { describe, expect, it } from 'vitest';

import {
  validateCellTemplate,
  renderCellTemplate,
  tryRenderCellTemplate,
  singleVariablePath,
  fieldToken,
} from '@/features/spreadsheet-automation/domain/cell-template';
import type { EvaluationContext } from '@/features/spreadsheet-automation/domain/expression/evaluate';
import { SPREADSHEET_FUNCTIONS } from '@/features/spreadsheet-automation/domain/expression/functions';

const scope = {
  rootFields: new Set(['order.code', 'customer.name', 'financial.collectable', 'order.date', 'order.status']),
  collections: {
    'order.items': new Set(['sku', 'name', 'variant', 'quantity', 'unitPrice', 'lineTotal', 'status']),
  },
  aliases: { item: 'order.items' },
};

function ctx(record: Record<string, string | number | boolean | null>, items?: Array<Record<string, string | number | boolean | null>>): EvaluationContext {
  return {
    record: {
      ...record,
      // Collection entries ride in the record as engine-internal arrays.
      ...(items
        ? ({ '__collection:order.items': items.map((item) => ({ __id: 'line', ...item })) } as unknown as Record<string, string | number | boolean | null>)
        : {}),
    },
    scopes: [],
  };
}

describe('spreadsheet expression language: variables', () => {
  it('interpolates a variable and preserves native types for single-field cells', () => {
    const context = ctx({ 'order.code': 'ORD-1', 'financial.collectable': 1910, 'customer.name': null });
    expect(renderCellTemplate('{{order.code}}', context)).toBe('ORD-1');
    expect(renderCellTemplate('{{financial.collectable}}', context)).toBe(1910);
    expect(renderCellTemplate('{{customer.name}}', context)).toBeNull();
  });

  it('joins multiple fields with literal text', () => {
    const context = ctx({ 'order.code': 'ORD-1', 'customer.name': 'Rahim' });
    expect(renderCellTemplate('Order: {{order.code}} ({{customer.name}})', context)).toBe('Order: ORD-1 (Rahim)');
  });

  it('renders missing values as empty without failing', () => {
    const context = ctx({});
    expect(renderCellTemplate('A{{order.code}}B', context)).toBe('AB');
  });
});

describe('spreadsheet expression language: each blocks', () => {
  it('iterates a collection', () => {
    const context = ctx({}, [
      { sku: 'TS-02', name: 'Tee', quantity: 2 },
      { sku: 'TS-03', name: 'Top', quantity: 1 },
    ]);
    const template = '{{#each order.items as item}}{{item.sku}} ×{{item.quantity}} {{/each}}';
    expect(renderCellTemplate(template, context)).toBe('TS-02 ×2 TS-03 ×1 ');
  });

  it('exposes index, first and last', () => {
    const context = ctx({}, [{ sku: 'A' }, { sku: 'B' }, { sku: 'C' }]);
    const template = '{{#each order.items as item}}[{{item.index}}:{{item.first}}:{{item.last}}]{{/each}}';
    expect(renderCellTemplate(template, context)).toBe('[1:TRUE:FALSE][2:FALSE:FALSE][3:FALSE:TRUE]');
  });

  it('still reaches order-level fields inside item rows', () => {
    const context = ctx({ 'order.code': 'ORD-9' }, [{ sku: 'A' }]);
    const template = '{{#each order.items as item}}{{order.code}}/{{item.sku}}{{/each}}';
    expect(renderCellTemplate(template, context)).toBe('ORD-9/A');
  });

  it('renders nothing for an empty collection', () => {
    const context = ctx({}, []);
    expect(renderCellTemplate('<{{#each order.items as item}}x{{/each}}>', context)).toBe('<>');
  });
});

describe('spreadsheet expression language: repeat', () => {
  it('repeats the body by quantity with a separator', () => {
    const context = ctx({}, [{ sku: 'TS-02', quantity: 3 }]);
    const template = '{{#each order.items as item}}{{#repeat item.quantity as unit separator=" "}}[{{item.sku}}]{{/repeat}}{{/each}}';
    expect(renderCellTemplate(template, context)).toBe('[TS-02] [TS-02] [TS-02]');
  });

  it('exposes the unit index inside a repeat', () => {
    const context = ctx({}, [{ sku: 'TS-02', quantity: 2 }]);
    const template = '{{#each order.items as item}}{{#repeat item.quantity as unit separator=","}}{{unit.index}}{{/repeat}}{{/each}}';
    expect(renderCellTemplate(template, context)).toBe('1,2');
  });

  it('clamps invalid counts to zero repeats', () => {
    const renderedA = renderCellTemplate('{{#repeat customer.name as unit separator=","}}x{{/repeat}}', ctx({ 'customer.name': 'abc' }));
    const renderedB = renderCellTemplate('{{#repeat financial.collectable as unit separator=","}}x{{/repeat}}', ctx({ 'financial.collectable': 0 }));
    expect(renderedA === null || renderedA === '').toBe(true);
    expect(renderedB === null || renderedB === '').toBe(true);
  });
});

describe('spreadsheet expression language: conditions', () => {
  it('branches on truthiness (empty text, 0, false, missing are false)', () => {
    const template = '{{#each order.items as item}}{{#if item.variant}}{{item.variant}}{{else}}No variant{{/if}}{{/each}}';
    expect(renderCellTemplate(template, ctx({}, [{ variant: 'Black / L' }]))).toBe('Black / L');
    expect(renderCellTemplate(template, ctx({}, [{ variant: '' }]))).toBe('No variant');
    expect(renderCellTemplate(template, ctx({}, [{}]))).toBe('No variant');
  });

  it('supports comparison operators', () => {
    const template = '{{#each order.items as item}}{{#if item.quantity > 1}}Multi{{else}}Single{{/if}}{{/each}}';
    expect(renderCellTemplate(template, ctx({}, [{ quantity: 2 }]))).toBe('Multi');
    expect(renderCellTemplate(template, ctx({}, [{ quantity: 1 }]))).toBe('Single');
  });

  it('supports == and !=', () => {
    expect(renderCellTemplate('{{#if order.status == "Cancelled"}}X{{else}}Y{{/if}}', ctx({ 'order.status': 'Cancelled' }))).toBe('X');
    expect(renderCellTemplate('{{#if order.status == "Cancelled"}}X{{else}}Y{{/if}}', ctx({ 'order.status': 'Dispatched' }))).toBe('Y');
    expect(renderCellTemplate('{{#if order.status != "Cancelled"}}Y{{else}}X{{/if}}', ctx({ 'order.status': 'Dispatched' }))).toBe('Y');
    expect(renderCellTemplate('{{#if order.status != "Cancelled"}}Y{{else}}X{{/if}}', ctx({ 'order.status': 'Cancelled' }))).toBe('X');
  });
});

describe('spreadsheet expression language: functions and arithmetic', () => {
  it('upper and lower', () => {
    expect(renderCellTemplate('{{#each order.items as item}}{{upper item.sku}}{{/each}}', ctx({}, [{ sku: 'ts-02' }]))).toBe('TS-02');
    expect(renderCellTemplate('{{lower customer.name}}', ctx({ 'customer.name': 'Rahim' }))).toBe('rahim');
  });

  it('default', () => {
    const template = '{{#each order.items as item}}{{default(item.variant, "No variant")}}{{/each}}';
    expect(renderCellTemplate(template, ctx({}, [{ variant: 'Red' }]))).toBe('Red');
    expect(renderCellTemplate(template, ctx({}, [{}]))).toBe('No variant');
  });

  it('multiply and formatNumber', () => {
    const template = '{{#each order.items as item}}{{formatNumber(multiply(item.unitPrice, item.quantity), 2)}}{{/each}}';
    expect(renderCellTemplate(template, ctx({}, [{ unitPrice: 1500, quantity: 2 }]))).toBe('3000.00');
  });

  it('arithmetic operators behave like multiply/add', () => {
    expect(renderCellTemplate('{{#each order.items as item}}{{item.unitPrice * item.quantity}}{{/each}}', ctx({}, [{ unitPrice: 12.5, quantity: 4 }]))).toBe('50');
    expect(renderCellTemplate('{{#each order.items as item}}{{add(item.unitPrice, 1) + 1}}{{/each}}', ctx({}, [{ unitPrice: 9 }]))).toBe('11');
  });

  it('division by zero yields an empty cell, never a crash', () => {
    expect(renderCellTemplate('{{divide(financial.collectable, item.quantity)}}', ctx({ 'financial.collectable': 100 }, [{ quantity: 0 }]))).toBeNull();
    const rendered = renderCellTemplate('{{#each order.items as item}}{{item.unitPrice / 0}}{{/each}}', ctx({}, [{ unitPrice: 5 }]));
    expect(rendered === null || rendered === '').toBe(true);
  });

  it('never implicitly converts strings to numbers', () => {
    expect(renderCellTemplate('{{customer.name + 1}}', ctx({ 'customer.name': 'Rahim' }))).toBeNull();
    expect(renderCellTemplate('{{number(customer.name) + 1}}', ctx({ 'customer.name': '41' }))).toBe(42);
  });

  it('concat skips empty values and join joins with separators', () => {
    expect(renderCellTemplate('{{concat(order.code, " — ", customer.name)}}', ctx({ 'order.code': 'O1', 'customer.name': 'Rahim' }))).toBe('O1 — Rahim');
    expect(renderCellTemplate('{{#each order.items as item}}{{join(item.sku, item.variant, ", ")}}{{/each}}', ctx({}, [{ sku: 'TS-02', variant: 'Black' }]))).toBe('TS-02, Black');
  });
});

describe('spreadsheet expression language: safety', () => {
  it('rejects unknown functions', () => {
    const issues = validateCellTemplate('{{eval("1+1")}}', scope);
    expect(issues.map((i) => i.message).join(' ')).toMatch(/not a known function/i);
  });

  it('rejects unknown fields with a helpful message', () => {
    const issues = validateCellTemplate('{{order.secretInternalField}}', scope);
    expect(issues.map((i) => i.message).join(' ')).toMatch(/not a field this module offers/i);
  });

  it('rejects item fields outside a loop', () => {
    const issues = validateCellTemplate('{{item.sku}}', scope);
    expect(issues.map((i) => i.message).join(' ')).toMatch(/wrap it in/i);
  });

  it('rejects unknown item fields inside a loop', () => {
    const template = '{{#each order.items as item}}{{item.passwordHash}}{{/each}}';
    const issues = validateCellTemplate(template, scope);
    expect(issues.map((i) => i.message).join(' ')).toMatch(/not a field of "item"/i);
  });

  it('rejects unclosed blocks and stray closers with position', () => {
    const issues = validateCellTemplate('{{#each order.items as item}}x', scope);
    expect(issues.map((i) => i.message).join(' ')).toMatch(/never closed/i);
    const stray = validateCellTemplate('{{/each}}', scope);
    expect(stray.map((i) => i.message).join(' ')).toMatch(/never opened/i);
  });

  it('rejects invalid expression syntax with a readable message', () => {
    const issues = validateCellTemplate('{{order.code +}}', scope);
    expect(issues.map((i) => i.message).join(' ')).not.toBe('');
    const quotes = validateCellTemplate('{{upper("abc)}}', scope);
    expect(quotes.map((i) => i.message).join(' ')).toMatch(/closing quote/i);
  });

  it('enforces nesting limits', () => {
    const deep = '{{#each order.items as a}}{{#each order.items as b}}{{#each order.items as c}}x{{/each}}{{/each}}{{/each}}';
    expect(validateCellTemplate(deep, scope).map((i) => i.message).join(' ')).toMatch(/nested at most/i);
    const nestedRepeat = '{{#repeat order.code as a}}{{#repeat order.code as b}}x{{/repeat}}{{/repeat}}';
    expect(validateCellTemplate(nestedRepeat, scope).map((i) => i.message).join(' ')).toMatch(/cannot be nested/i);
  });

  it('enforces the repeat budget at render time', () => {
    const template = '{{#repeat financial.collectable as unit separator=""}}x{{/repeat}}';
    const result = tryRenderCellTemplate(template, ctx({ 'financial.collectable': 5_000_000 }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/too heavy|repetition|simplif/i);
  });

  it('never executes spreadsheet content: "=" text stays literal text', () => {
    // A customer name of "=SUM(A1:A9)" renders verbatim; RAW writes keep it text.
    const context = ctx({ 'customer.name': '=SUM(A1:A9)' });
    expect(renderCellTemplate('{{customer.name}}', context)).toBe('=SUM(A1:A9)');
    expect(renderCellTemplate('Total: {{customer.name}}', context)).toBe('Total: =SUM(A1:A9)');
  });
});

describe('spreadsheet expression language: helpers', () => {
  it('recognizes single-variable templates', () => {
    expect(singleVariablePath(' {{order.code}} ')).toBe('order.code');
    expect(singleVariablePath('{{order.code}} (x)')).toBeNull();
    expect(singleVariablePath('{{#if order.code}}x{{/if}}')).toBeNull();
    expect(singleVariablePath('text {{order.code}}')).toBeNull();
  });

  it('builds insertion tokens', () => {
    expect(fieldToken('order.code')).toBe('{{order.code}}');
  });

  it('documents every registered function with an example', () => {
    for (const fn of SPREADSHEET_FUNCTIONS) {
      expect(fn.signature).toMatch(new RegExp(fn.name));
      expect(fn.example.length).toBeGreaterThan(0);
      // Every example must itself validate against a permissive scope.
      const permissive = {
        rootFields: new Set(['order.code', 'customer.name', 'financial.collectable', 'financial.collected', 'financial.outstanding', 'order.status', 'order.date', 'items.count']),
        collections: { 'order.items': new Set(['sku', 'variant', 'quantity', 'unitPrice']) },
        aliases: { item: 'order.items' },
      };
      const isItemScoped = fn.example.includes('item.');
      const template = isItemScoped
        ? `{{#each order.items as item}}{{${fn.example}}}{{/each}}`
        : `{{${fn.example}}}`;
      const issues = validateCellTemplate(template, permissive).map((i) => i.message);
      expect(issues.join(' '), fn.name).toBe('');
    }
  });
});
