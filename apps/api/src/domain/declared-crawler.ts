import {
  crawlerPosingAsBrowser as browserCrawler,
  declaredCrawlerOf,
} from '@agentrail/agent-identity';
import { ACTOR_LIMITS } from '@agentrail/capture-schema';
import { isbot } from 'isbot';

export const crawlerPosingAsBrowser = (userAgent: string | null) =>
  browserCrawler(userAgent, isbot);

export const unlistedCrawlerOf = (userAgent: string | null) =>
  declaredCrawlerOf(userAgent, isbot, ACTOR_LIMITS.clientText);
