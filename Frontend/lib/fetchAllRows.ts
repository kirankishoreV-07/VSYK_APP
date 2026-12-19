const PAGE_SIZE = 500;

/**
 * Read every row of a query. Supabase caps one response (1,000 rows by
 * default) without any error, which silently breaks totals once there are more.
 * `build` must return a fresh query with a stable order, ending in a unique column.
 */
export async function fetchAllRows<T = any>(build: () => any): Promise<T[]> {
  const rows: T[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await build().range(offset, offset + PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...((data ?? []) as T[]));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
}
