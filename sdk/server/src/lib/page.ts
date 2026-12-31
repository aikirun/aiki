/** `rows` comes from a read of `limit + 1` rows: a row past the limit means there is a next page. */
export function takePage<Row, Cursor>(
	rows: Row[],
	limit: number,
	getCursor: (row: Row) => Cursor
): { pageRows: Row[]; nextCursor: Cursor | undefined } {
	const pageRows = rows.slice(0, limit);
	const lastRow = pageRows.at(-1);
	if (rows.length <= limit || lastRow === undefined) {
		return { pageRows, nextCursor: undefined };
	}
	return { pageRows, nextCursor: getCursor(lastRow) };
}
