import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import s0 from '../../specifications/discovery-commerce/ucp/capability.json' with { type: 'json' };
import s1 from '../../specifications/discovery-commerce/ucp/common/types/available_payment_instrument.json' with { type: 'json' };
import s2 from '../../specifications/discovery-commerce/ucp/common/types/constraint_expression.json' with { type: 'json' };
import s3 from '../../specifications/discovery-commerce/ucp/common/types/request_constraints.json' with { type: 'json' };
import s4 from '../../specifications/discovery-commerce/ucp/common/types/reverse_domain_name.json' with { type: 'json' };
import s5 from '../../specifications/discovery-commerce/ucp/payment_handler.json' with { type: 'json' };
import s6 from '../../specifications/discovery-commerce/ucp/profile.json' with { type: 'json' };
import s7 from '../../specifications/discovery-commerce/ucp/service.json' with { type: 'json' };
import s8 from '../../specifications/discovery-commerce/ucp/transports/embedded_config.json' with { type: 'json' };
import s9 from '../../specifications/discovery-commerce/ucp/ucp.json' with { type: 'json' };
const ajv = new Ajv2020({ strict: false, validateFormats: true });
addFormats.default(ajv);
ajv.addSchema(s0);
ajv.addSchema(s1);
ajv.addSchema(s2);
ajv.addSchema(s3);
ajv.addSchema(s4);
ajv.addSchema(s5);
ajv.addSchema(s6);
ajv.addSchema(s7);
ajv.addSchema(s8);
ajv.addSchema(s9);
export const ucpProfileValid = ajv.compile({
  $ref: 'https://ucp.dev/schemas/profile.json#/$defs/business_schema',
});
