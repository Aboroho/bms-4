export type CourierBatchOrderCharge = {
  id: string;
  code: string;
  courierDeductionDelivery: unknown;
};

/** Null/undefined means missing. An explicitly recorded 0 is a valid charge. */
export function ordersMissingCourierDeliveryCharge<T extends CourierBatchOrderCharge>(orders: T[]): T[] {
  return orders.filter((order) => order.courierDeductionDelivery === null || order.courierDeductionDelivery === undefined);
}
