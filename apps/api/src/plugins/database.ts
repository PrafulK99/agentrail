import type { DatabaseRuntime } from '@agentrail/db';
import type { FastifyPluginCallback } from 'fastify';
import fastifyPlugin from 'fastify-plugin';

declare module 'fastify' {
  interface FastifyInstance {
    db: DatabaseRuntime['db'];
  }
}

interface DatabasePluginOptions {
  database: DatabaseRuntime;
}

const registerDatabase: FastifyPluginCallback<DatabasePluginOptions> = (
  app,
  { database },
  done,
) => {
  app.decorate('db', database.db);
  app.addHook('onClose', async () => database.close());
  done();
};

export const databasePlugin = fastifyPlugin(registerDatabase, {
  name: 'database',
});
