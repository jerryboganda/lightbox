import type { APIRoute } from 'astro';
import { denied, hideAnnouncement, isAdmin, restoreAnnouncement } from '../../../../server/admin';
import { reply, intId } from '../../../../server/http';

// Undo a take-down.
export const POST: APIRoute = ({ locals, params }) =>
  isAdmin(locals.user) ? reply(restoreAnnouncement(locals.user.id, intId(params.id))) : denied();

export const DELETE: APIRoute = ({ locals, params }) =>
  isAdmin(locals.user) ? reply(hideAnnouncement(locals.user.id, intId(params.id))) : denied();
