import { desc, eq } from 'drizzle-orm';
import type { Database } from '@/db';
import { type MediaRow, type NewMediaRow, media } from '@/db/schema/media';

export interface MediaRepository {
  create(input: NewMediaRow): Promise<MediaRow>;
  findById(id: string): Promise<MediaRow | null>;
  list(params: { ownerId?: string; limit: number; offset: number }): Promise<{ rows: MediaRow[]; total: number }>;
  delete(id: string): Promise<boolean>;
}

export function createDrizzleMediaRepository(getDb: () => Database): MediaRepository {
  return {
    async create(input) {
      const [created] = await getDb().insert(media).values(input).returning();
      if (!created) {
        throw new Error('Failed to insert media record');
      }
      return created;
    },
    async findById(id) {
      const rows = await getDb().select().from(media).where(eq(media.id, id)).limit(1);
      return rows[0] ?? null;
    },
    async list({ ownerId, limit, offset }) {
      const db = getDb();
      const whereClause = ownerId ? eq(media.ownerId, ownerId) : undefined;
      const [total, rows] = await Promise.all([
        db.$count(media, whereClause),
        db
          .select()
          .from(media)
          .where(whereClause)
          .orderBy(desc(media.createdAt), desc(media.id))
          .limit(limit)
          .offset(offset),
      ]);

      return { rows, total };
    },
    async delete(id) {
      const deleted = await getDb().delete(media).where(eq(media.id, id)).returning({ id: media.id });
      return deleted.length > 0;
    },
  };
}
