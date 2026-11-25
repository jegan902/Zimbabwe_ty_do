-- Hard-deleting an order destroyed the money trail (credentials, wallet
-- reservation, status history) that a dispute may need months later. Orders are
-- now voided instead, which this status value makes expressible.
ALTER TYPE "OrderStatus" ADD VALUE 'VOIDED';
