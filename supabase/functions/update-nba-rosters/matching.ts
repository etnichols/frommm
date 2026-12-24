/** Pure matching helpers: player names, and ESPN colleges/countries to origins. */

export interface Origin {
  id: number;
  name: string;
  type: number;
}

const COLLEGE = 1;
const COUNTRY = 3;

/** Lowercase, and drop accents, punctuation and "(nickname)" suffixes. */
export function normalizeName(name: string): string {
  return simplify(name.replace(/\(.*?\)/g, " "));
}

function simplify(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[-\u2010-\u2015]/g, " ")
    .replace(/[^a-z0-9 ]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** ESPN college names that can't be derived from the name in `origins`. */
const COLLEGE_ALIASES: Record<string, string> = {
  "Bowling Green": "Bowling Green State University",
  California: "University of California, Berkeley (Cal) (UC-Berkeley)",
  Colorado: "University of Colorado Boulder (CU Boulder) (Colorado)",
  "Fresno State": "California State University, Fresno (Fresno State)",
  Indiana: "Indiana University Bloomington (IU)",
  "Little Rock": "University of Arkansas at Little Rock (UALR)",
  "Loyola Chicago": "Loyola University Chicago",
  "Loyola Maryland": "Loyola University Maryland",
  Miami: "University of Miami (The U) (Miami)",
  "Mississippi State":
    "Mississippi State University for Agriculture and Applied Science (MSU)",
  Missouri: "University of Missouri–Columbia (Mizzou)",
  "North Carolina": "University of North Carolina at Chapel Hill (UNC)",
  "Oklahoma State": "Oklahoma State University – Stillwater (OSU)",
  Rutgers: "Rutgers University–New Brunswick",
  Texas: "University of Texas at Austin (UT)",
  UCLA: "University of California, Los Angeles (UCLA)",
  Wisconsin: "University of Wisconsin–Madison (UW)",
};

/** ESPN country names that differ from the name in `origins`. */
const COUNTRY_ALIASES: Record<string, string> = {
  "Democratic Republic of Congo": "Democratic Republic of the Congo",
  England: "United Kingdom",
  Georgia: "Georgia (the country, not the university)",
  Scotland: "United Kingdom",
  Türkiye: "Turkey",
};

/** Every short form a college might go by, e.g. "kentucky" or "uconn". */
function collegeKeys(name: string): Set<string> {
  const base = simplify(name.replace(/\(.*?\)/g, " "));
  const keys = new Set([
    simplify(name),
    base,
    base.replace(/^the /, "").replace(/^university of (the )?/, ""),
    base.replace(/^the /, "").replace(/ (university|college)$/, ""),
  ]);
  for (const [, nickname] of name.matchAll(/\((.*?)\)/g)) keys.add(simplify(nickname));
  return keys;
}

/**
 * Find the origin for a new player: their college or, for players who didn't
 * attend one, their country. Returns null unless exactly one origin
 * fits, so that a doubtful match is flagged for review instead of guessed.
 */
export function resolveOrigin(
  player: { college: string | null; country: string | null },
  origins: Origin[],
): number | null {
  if (player.college) {
    const target = COLLEGE_ALIASES[player.college];
    const wanted = simplify(player.college.replace(/^St\. /, "Saint "));
    return onlyId(
      origins.filter(
        (o) =>
          o.type === COLLEGE &&
          (target ? o.name === target : collegeKeys(o.name).has(wanted)),
      ),
    );
  }

  // American players with no college came through the G League, high school,
  // etc., which ESPN doesn't say, so leave those for review.
  if (!player.country || ["USA", "United States"].includes(player.country)) return null;

  const wanted = simplify(COUNTRY_ALIASES[player.country] ?? player.country);
  return onlyId(origins.filter((o) => o.type === COUNTRY && simplify(o.name) === wanted));
}

function onlyId(matches: Origin[]): number | null {
  return matches.length === 1 ? matches[0].id : null;
}
