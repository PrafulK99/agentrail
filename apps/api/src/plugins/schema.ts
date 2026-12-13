import type { FastifyPluginCallback } from 'fastify';
import {
  serializerCompiler,
  validatorCompiler,
} from '@fastify/type-provider-zod';
import fastifyPlugin from 'fastify-plugin';

const registerSchema: FastifyPluginCallback = (app, _options, done) => {
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  done();
};

export const schemaPlugin = fastifyPlugin(registerSchema, { name: 'schema' });
