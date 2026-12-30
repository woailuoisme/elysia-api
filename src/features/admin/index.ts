import { Elysia } from 'elysia';
import { adminAuth } from './auth';
import { adminUsers } from './users';

export const admin = new Elysia({ name: 'admin-routes' }).use(adminAuth).use(adminUsers);
