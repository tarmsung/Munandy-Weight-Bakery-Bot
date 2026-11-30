/**
 * Supabase (PostgREST) returns at most 1000 rows per request by default, and
 * does so silently — no error, the extra rows are just missing. Use this for
 * any query that can return more than that.
 *
 * @param {() => import('@supabase/postgrest-js').PostgrestFilterBuilder} buildQuery
 *        Returns a fresh query (from + select + filters) each time it's called.
 *        Include a stable .order() so pages don't overlap or skip rows.
 * @param {number} pageSize
 * @returns {Promise<Array>} every matching row
 */
async function fetchAllRows(buildQuery, pageSize = 1000) {
    const rows = [];
    for (let from = 0; ; from += pageSize) {
        const { data, error } = await buildQuery().range(from, from + pageSize - 1);
        if (error) throw error;
        rows.push(...(data || []));
        if (!data || data.length < pageSize) return rows;
    }
}

module.exports = { fetchAllRows };
