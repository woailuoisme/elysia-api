import { defineRelations } from 'drizzle-orm';
import { refreshSessions, verificationTokens } from './auth';
import { media } from './media';
import { users } from './users';

export const relations = defineRelations({ users, refreshSessions, verificationTokens, media }, (r) => ({
  users: {
    refreshSessions: r.many.refreshSessions(),
    verificationTokens: r.many.verificationTokens(),
    media: r.many.media(),
  },
  refreshSessions: {
    user: r.one.users({
      from: r.refreshSessions.userId,
      to: r.users.id,
    }),
  },
  verificationTokens: {
    user: r.one.users({
      from: r.verificationTokens.userId,
      to: r.users.id,
    }),
  },
  media: {
    owner: r.one.users({
      from: r.media.ownerId,
      to: r.users.id,
    }),
  },
}));
