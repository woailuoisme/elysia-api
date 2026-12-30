import { Elysia } from 'elysia';
import { clientAuth } from './auth';
import { clientUsers } from './users';

export const client = new Elysia({ name: 'client-routes' }).use(clientAuth).use(clientUsers);
