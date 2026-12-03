/**
 * The narrow row-writing surface the helper needs.
 *
 * Exists so the helper can be tested against a fake, and so the SDK's row
 * methods are imported in exactly one file. If this interface is implemented
 * anywhere other than `appwrite/documents/`, the guard test will say so.
 */
export interface RowWriter {
  createRow(params: {
    databaseId: string;
    tableId: string;
    rowId: string;
    data: Record<string, unknown>;
    permissions?: string[];
  }): Promise<{ $id: string } & Record<string, unknown>>;

  updateRow(params: {
    databaseId: string;
    tableId: string;
    rowId: string;
    data?: Record<string, unknown>;
    permissions?: string[];
  }): Promise<{ $id: string } & Record<string, unknown>>;

  deleteRow(params: { databaseId: string; tableId: string; rowId: string }): Promise<unknown>;
}

/**
 * The two atomic counter operations, kept apart from RowWriter on purpose.
 *
 * Almost nothing needs them, and adding them to RowWriter would make every
 * fake and every writer in the tree (the browser's included) implement two
 * methods it must never call. A caller that does need an atomic counter asks
 * for `RowWriter & CounterWriter` by name, so the place a counter is used is
 * visible in its types, and the guard test still lists both methods as row
 * mutators that only appwrite/documents may call.
 *
 * Atomic is the point: the database applies the change and the bound together,
 * so of two requests racing for the last unit exactly one succeeds and the
 * other is refused by the database, not by a read-then-write that both pass.
 */
export interface CounterWriter {
  /** Adds `value` (default 1). Refused if the result would exceed `max`. */
  incrementRowColumn(params: {
    databaseId: string;
    tableId: string;
    rowId: string;
    column: string;
    value?: number;
    max?: number;
  }): Promise<{ $id: string } & Record<string, unknown>>;

  /** Subtracts `value` (default 1). Refused if the result would fall below `min`. */
  decrementRowColumn(params: {
    databaseId: string;
    tableId: string;
    rowId: string;
    column: string;
    value?: number;
    min?: number;
  }): Promise<{ $id: string } & Record<string, unknown>>;
}
