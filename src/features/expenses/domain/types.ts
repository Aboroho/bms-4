export const EXPENSE_TYPES = [
  { id: 'ADVERTISEMENT', label: 'Advertisement' },
  { id: 'SALARY', label: 'Salary' },
  { id: 'PACKAGING_MATERIALS', label: 'Packaging Materials' },
  { id: 'RENT', label: 'Rent' },
  { id: 'OTHER', label: 'Other' },
] as const;

export type ExpenseType = (typeof EXPENSE_TYPES)[number]['id'];
export const EXPENSE_TYPE_VALUES = EXPENSE_TYPES.map((type) => type.id) as [ExpenseType, ...ExpenseType[]];
