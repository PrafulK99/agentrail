import type { FastifyPluginAsync } from 'fastify';

import { customerApiRoutes } from './routes.js';
import type { CustomerApiService } from './service.js';

interface CustomerApiModuleOptions {
  customerApi: CustomerApiService;
}

/** The Customer API: thirteen routes an API key alone reaches. */
export const customerApiModule: FastifyPluginAsync<
  CustomerApiModuleOptions
> = async (app, options) => {
  await app.register(customerApiRoutes, options);
};

export {
  createCustomerApiService,
  type CustomerApiService,
} from './service.js';
