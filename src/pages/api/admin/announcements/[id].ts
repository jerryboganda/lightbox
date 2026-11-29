import type { APIRoute } from 'astro';
import { denied, hideAnnouncement, isAdmin } from '../../../../server/admin';
import { reply, intId } from '../../../../server/http';

export const DELETE: APIRoute = ({ locals, params }) =>
  isAdmin(locals.user) ? reply(hideAnnouncement(locals.user.id, intId(params.id))) : denied();
