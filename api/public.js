// Public read-only JSON, no login: for Discord bots, other sites, or the ACARS app. No pilot data, no hidden rows.
import { json } from '../core/lib.js';
import { DISCORD } from '../core/config.js';
import { activeRoutes, airports, fleet, upcomingEvents, activeTours, acarsVersion, acarsSetup } from '../core/data.js';
import { liveFlights } from '../core/external.js';

export default {
  'GET /api/routes': async (req, res) => json(res, await activeRoutes()),
  'GET /api/airports': async (req, res) => json(res, await airports()),
  'GET /api/fleet': async (req, res) => json(res, await fleet()),
  'GET /api/events': async (req, res) => json(res, await upcomingEvents()),
  'GET /api/tours': async (req, res) => json(res, await activeTours()),
  'GET /api/live': async (req, res) => json(res, await liveFlights()), // the live map (/map) and anyone else
  // The ACARS app asks this when it opens. Not under /api/acars/: works before the pilot logs in.
  // Read from version.txt, which the build writes next to the installer, so it's the version pilots actually download. null = none published.
  // sha256 and size are the installer's: from 1.1.0 the app downloads it by itself and runs it only if they match.
  // discordAppId: the Discord application (DISCORD_CLIENT_ID, public anyway) that the app names in the pilot's Discord status.
  'GET /api/acars-version': (req, res) => {
    const setup = acarsSetup();
    json(res, { version: acarsVersion(), sha256: setup?.sha256 ?? null, size: setup?.size ?? null, discordAppId: DISCORD.clientId || null });
  },
};
