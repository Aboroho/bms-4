-- Exact alternative-phone order search (§5): the phone predicate ORs
-- customerPhone (already indexed) with customerAltPhone; without this
-- index the planner must seq-scan for the alt-phone branch.
CREATE INDEX "Order_customerAltPhone_idx" ON "Order"("customerAltPhone");
