import type { APIRoute } from 'astro';
import { denied, exportFile, isAdmin, usersCsv } from '../../../../server/admin';

// Accounts only; never password hashes or sessions.
export const GET: APIRoute = ({ locals }) =>
  isAdmin(locals.user) ? exportFile(usersCsv(), 'users', 'text/csv; charset=utf-8') : denied();
