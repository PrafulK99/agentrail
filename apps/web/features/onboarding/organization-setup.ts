import {
  websiteInputSchema,
  type OrganizationCreateRequest,
} from '@agentrail/contracts';

/**
 * The website is the only field. The API names the organization and its first
 * workspace after it, and stores it as typed once it is a public http(s) host.
 */
export function organizationSetup(
  website: string,
): OrganizationCreateRequest | null {
  const parsedWebsite = websiteInputSchema.safeParse(website);
  if (!parsedWebsite.success) return null;
  return { initialWorkspace: { websiteUrl: parsedWebsite.data } };
}
