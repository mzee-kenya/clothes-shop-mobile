import { Router, Request, Response } from "express";
import { query, queryOne } from "../db";
import { requireAuth } from "../middleware/auth";

const router = Router();
router.use(requireAuth);

// ============================================================================
// Generic upsert helper — POST upserts by UUID, DELETE soft-deletes
// ============================================================================

type EntityMeta = {
  table: string;
  columns: string[];
  snakeToCamel: (col: string) => string;
};

const ENTITIES: Record<string, EntityMeta> = {
  users: {
    table: "users",
    columns: [
      "id", "name", "username", "email", "phone", "password_hash", "password_salt",
      "role", "is_active", "last_login_at", "created_at", "updated_at",
      "sync_status", "is_deleted",
    ],
    snakeToCamel: (c) => c,
  },
  products: {
    table: "products",
    columns: [
      "id", "product_code", "barcode", "name", "category", "brand", "gender",
      "size", "color", "buying_price", "selling_price", "quantity", "min_stock_level",
      "supplier_id", "image_uri", "is_archived", "created_at", "updated_at",
      "sync_status", "is_deleted",
    ],
    snakeToCamel: (c) => c.replace(/_([a-z])/g, (_, l) => l.toUpperCase()),
  },
  sales: {
    table: "sales",
    columns: [
      "id", "receipt_number", "attendant_id", "attendant_name", "customer_id",
      "subtotal", "discount", "total", "total_cost", "profit",
      "payment_method", "is_refunded", "created_at", "updated_at",
      "sync_status", "is_deleted",
    ],
    snakeToCamel: (c) => c.replace(/_([a-z])/g, (_, l) => l.toUpperCase()),
  },
  "sale-items": {
    table: "sale_items",
    columns: [
      "id", "sale_id", "product_id", "product_name", "quantity",
      "unit_price", "unit_cost", "discount", "total",
      "created_at", "updated_at", "sync_status", "is_deleted",
    ],
    snakeToCamel: (c) => c.replace(/_([a-z])/g, (_, l) => l.toUpperCase()),
  },
  customers: {
    table: "customers",
    columns: [
      "id", "name", "phone", "email", "address", "total_purchases", "credit_balance",
      "created_at", "updated_at", "sync_status", "is_deleted",
    ],
    snakeToCamel: (c) => c.replace(/_([a-z])/g, (_, l) => l.toUpperCase()),
  },
  suppliers: {
    table: "suppliers",
    columns: [
      "id", "name", "phone", "email", "address",
      "created_at", "updated_at", "sync_status", "is_deleted",
    ],
    snakeToCamel: (c) => c.replace(/_([a-z])/g, (_, l) => l.toUpperCase()),
  },
  expenses: {
    table: "expenses",
    columns: [
      "id", "category", "description", "amount", "incurred_at", "recorded_by",
      "created_at", "updated_at", "sync_status", "is_deleted",
    ],
    snakeToCamel: (c) => c.replace(/_([a-z])/g, (_, l) => l.toUpperCase()),
  },
  "stock-movements": {
    table: "stock_movements",
    columns: [
      "id", "product_id", "type", "quantity_change", "quantity_after",
      "reason", "performed_by", "created_at", "updated_at",
      "sync_status", "is_deleted",
    ],
    snakeToCamel: (c) => c.replace(/_([a-z])/g, (_, l) => l.toUpperCase()),
  },
};

/**
 * Convert a camelCase payload (from mobile) to snake_case for PostgreSQL.
 */
function toSnake(obj: Record<string, any>, columns: string[]): Record<string, any> {
  const result: Record<string, any> = {};
  for (const col of columns) {
    // camelCase key from mobile payload
    const camel = col.replace(/_([a-z])/g, (_, l) => l.toUpperCase());
    if (obj[camel] !== undefined) {
      result[col] = obj[camel];
    } else if (obj[col] !== undefined) {
      result[col] = obj[col];
    }
  }
  return result;
}

function buildUpsertSQL(meta: EntityMeta): { sql: string; getValueCount: number } {
  const cols = meta.columns;
  const placeholders = cols.map((_, i) => `$${i + 1}`);
  const updateClauses = cols
    .filter((c) => c !== "id")
    .map((c, i) => `${c} = EXCLUDED.${c}`);

  const sql = `
    INSERT INTO ${meta.table} (${cols.join(", ")})
    VALUES (${placeholders.join(", ")})
    ON CONFLICT (id) DO UPDATE SET
      ${updateClauses.join(",\n      ")}
  `;

  return { sql, getValueCount: cols.length };
}

// ============================================================================
// Generic POST /sync/:entity — upsert by UUID
// ============================================================================

router.post("/:entity", async (req: Request, res: Response) => {
  const entity = req.params.entity as string;
  const meta = ENTITIES[entity];

  if (!meta) {
    res.status(404).json({ message: `Unknown entity: ${entity}` });
    return;
  }

  try {
    const payload = req.body;
    if (!payload?.id) {
      res.status(400).json({ message: "Missing entity id" });
      return;
    }

    // Handle nested items (e.g. sale with items array)
    if (entity === "sales" && Array.isArray(payload.items)) {
      const client = await require("../db").pool.connect();
      try {
        await client.query("BEGIN");

        // Upsert the sale
        const snakePayload = toSnake(payload, meta.columns);
        const { sql } = buildUpsertSQL(meta);
        const values = meta.columns.map((c: string) => snakePayload[c] ?? null);
        await client.query(sql, values);

        // Upsert each sale item
        const itemMeta = ENTITIES["sale-items"];
        const itemSnake = payload.items.map((item: any) => toSnake(item, itemMeta.columns));
        const { sql: itemSql } = buildUpsertSQL(itemMeta);
        for (const item of itemSnake) {
          const itemValues = itemMeta.columns.map((c) => item[c] ?? null);
          await client.query(itemSql, itemValues);
        }

        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    } else {
      // Normal single-entity upsert
      const snakePayload = toSnake(payload, meta.columns);
      const { sql } = buildUpsertSQL(meta);
      const values = meta.columns.map((c: string) => snakePayload[c] ?? null);
      await query(sql, values);
    }

    // Update product stock if this is a sale (handle stock movements)
    if (entity === "sales" && Array.isArray(req.body.items)) {
      for (const item of req.body.items) {
        if (item.productId) {
          // Find the current product and set quantity
          const product = await queryOne("SELECT quantity FROM products WHERE id = $1", [item.productId]);
          if (product) {
            const newQty = product.quantity - (item.quantity || 0);
            await query(
              "UPDATE products SET quantity = $1, updated_at = NOW(), sync_status = 'synced' WHERE id = $2",
              [Math.max(0, newQty), item.productId]
            );
          }
        }
      }
    }

    // Mark as synced in the local device's queue (server always responds 200)
    // The mobile client will handle removing from its local sync_queue

    res.json({ ok: true, id: payload.id });
  } catch (err) {
    console.error(`Sync upsert error (${entity}):`, err);
    res.status(500).json({ message: `Failed to sync ${entity}` });
  }
});

// ============================================================================
// Generic DELETE /sync/:entity/:id — soft delete
// ============================================================================

router.delete("/:entity/:id", async (req: Request, res: Response) => {
  const entity = req.params.entity as string;
  const { id } = req.params;
  const meta = ENTITIES[entity];

  if (!meta) {
    res.status(404).json({ message: `Unknown entity: ${entity}` });
    return;
  }

  try {
    await query(
      `UPDATE ${meta.table} SET is_deleted = 1, updated_at = NOW(), sync_status = 'synced' WHERE id = $1`,
      [id]
    );
    res.json({ ok: true, id });
  } catch (err) {
    console.error(`Sync delete error (${entity}):`, err);
    res.status(500).json({ message: `Failed to delete ${entity}` });
  }
});

// ============================================================================
// GET /sync/:entity — list all (for new devices pulling data)
// ============================================================================

router.get("/:entity", async (req: Request, res: Response) => {
  const entity = req.params.entity as string;
  const meta = ENTITIES[entity];

  if (!meta) {
    res.status(404).json({ message: `Unknown entity: ${entity}` });
    return;
  }

  try {
    const since = req.query.since as string | undefined;
    let sql = `SELECT * FROM ${meta.table} WHERE is_deleted = 0`;
    const params: any[] = [];

    if (since) {
      sql += ` AND updated_at > $1`;
      params.push(since);
    }

    sql += ` ORDER BY updated_at DESC LIMIT 500`;

    const rows = await query(sql, params);
    res.json({ data: rows, count: rows.length });
  } catch (err) {
    console.error(`Sync list error (${entity}):`, err);
    res.status(500).json({ message: `Failed to list ${entity}` });
  }
});

// ============================================================================
// GET /sync/:entity/:id — get single entity
// ============================================================================

router.get("/:entity/:id", async (req: Request, res: Response) => {
  const entity = req.params.entity as string;
  const { id } = req.params;
  const meta = ENTITIES[entity];

  if (!meta) {
    res.status(404).json({ message: `Unknown entity: ${entity}` });
    return;
  }

  try {
    const row = await queryOne(`SELECT * FROM ${meta.table} WHERE id = $1 AND is_deleted = 0`, [id]);
    if (!row) {
      res.status(404).json({ message: "Not found" });
      return;
    }
    res.json(row);
  } catch (err) {
    res.status(500).json({ message: `Failed to get ${entity}` });
  }
});

export default router;
