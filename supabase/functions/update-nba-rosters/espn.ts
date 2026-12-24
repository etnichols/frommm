/**
 * ESPN roster fetching. No API key is needed, but the endpoint is not
 * officially documented, so every response is sanity-checked before use.
 */

const ESPN_TEAMS_URL =
  "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams";

const TEAM_COUNT = 30;
const MIN_ROSTER_SIZE = 10;
const FETCH_CONCURRENCY = 10;
const FETCH_ATTEMPTS = 3;

// ESPN answers 403 to the runtime's default user agent, so identify the sync itself.
const USER_AGENT = "nba-roster-sync/1.0";

/** ESPN abbreviations that differ from `nba_teams.abbreviation`. */
const TEAM_ABBREVIATIONS: Record<string, string> = {
  GS: "GSW",
  NO: "NOP",
  NY: "NYK",
  SA: "SAS",
  UTAH: "UTA",
  WSH: "WAS",
};

export interface RosterPlayer {
  espnId: number;
  name: string;
  /** Abbreviation as stored in `nba_teams`. */
  team: string;
  college: string | null;
  /** Citizenship where ESPN lists it, otherwise country of birth. */
  country: string | null;
}

interface EspnTeamsResponse {
  sports: { leagues: { teams: { team: { id: string; abbreviation: string } }[] }[] }[];
}

interface EspnRosterResponse {
  athletes: {
    id: string;
    fullName: string;
    college?: { name?: string };
    citizenship?: string;
    birthPlace?: { country?: string };
  }[];
}

async function fetchJson<T>(url: string): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= FETCH_ATTEMPTS; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": USER_AGENT },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as T;
    } catch (err) {
      lastError = err;
      if (attempt < FETCH_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
      }
    }
  }
  const reason = lastError instanceof Error ? lastError.message : lastError;
  throw new Error(`ESPN request failed: ${url} (${reason})`);
}

/**
 * Fetch every team's current roster.
 *
 * Throws unless all 30 teams come back with a plausible roster: the sync
 * deactivates anyone missing from this list, so partial data must never pass.
 */
export async function fetchRosters(): Promise<RosterPlayer[]> {
  const body = await fetchJson<EspnTeamsResponse>(`${ESPN_TEAMS_URL}?limit=50`);
  const teams = body.sports[0].leagues[0].teams.map((t) => t.team);
  if (teams.length !== TEAM_COUNT) {
    throw new Error(`ESPN returned ${teams.length} teams, expected ${TEAM_COUNT}`);
  }

  const players = new Map<number, RosterPlayer>();
  for (let i = 0; i < teams.length; i += FETCH_CONCURRENCY) {
    await Promise.all(
      teams.slice(i, i + FETCH_CONCURRENCY).map(async (team) => {
        const roster = await fetchJson<EspnRosterResponse>(
          `${ESPN_TEAMS_URL}/${team.id}/roster`,
        );
        const athletes = roster.athletes ?? [];
        if (athletes.length < MIN_ROSTER_SIZE) {
          throw new Error(
            `ESPN returned only ${athletes.length} players for ${team.abbreviation}`,
          );
        }
        for (const a of athletes) {
          players.set(Number(a.id), {
            espnId: Number(a.id),
            name: a.fullName.trim(),
            team: TEAM_ABBREVIATIONS[team.abbreviation] ?? team.abbreviation,
            college: a.college?.name?.trim() || null,
            country: a.citizenship?.trim() || a.birthPlace?.country?.trim() || null,
          });
        }
      }),
    );
  }

  return [...players.values()];
}
