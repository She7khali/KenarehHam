/** Why something is reported. The same list on the server (validation) and in the app (the report dialog, filters). */
export const REPORT_CATEGORIES = ['spam', 'harassment', 'hate', 'sexual', 'violence', 'impersonation', 'illegal', 'other'] as const;
export type ReportCategory = (typeof REPORT_CATEGORIES)[number];

/** What can be reported. */
export type ReportTarget = 'message' | 'user' | 'server';
