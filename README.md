# From Game

A quiz game that tests your knowledge of where NBA players went to college. Built with Next.js, Supabase, and deployed on Vercel.

**Live at [from-game.com](https://from-game.com)**

## Tech Stack

- **Frontend:** Next.js 14, React, Tailwind CSS, Radix UI
- **Database:** Supabase (PostgreSQL)
- **Deployment:** Vercel
- **Data Source:** ESPN's public roster endpoint (no API key)

## Database Schema

### `players`

The core table. Each row is an NBA player linked to a team and an origin (college/country).

| Column | Type | Description |
|---|---|---|
| `id` | bigint (PK) | Auto-generated ID |
| `name` | text | Full player name (e.g., "LeBron James") |
| `team_id` | bigint (FK) | References `nba_teams.id` |
| `origin_id` | bigint (FK) | References `origins.id` (college, G-League team, or country) |
| `is_active` | boolean | `true` if currently on an NBA roster, `false` if retired/waived |
| `espn_id` | integer (unique) | ESPN player ID, used for stable sync matching. Empty for players who haven't been on a roster since the ESPN sync began |
| `created_at` | timestamptz | Row creation timestamp |

### `nba_teams`

All 30 NBA teams.

| Column | Type | Description |
|---|---|---|
| `id` | bigint (PK) | Auto-generated ID |
| `team` | text | Team name (e.g., "Lakers") |
| `location` | text | City (e.g., "Los Angeles") |
| `abbreviation` | text | 3-letter code (e.g., "LAL") |
| `conference` | smallint | Conference ID |
| `division` | integer | Division ID |

### `origins`

Where a player came from before the NBA. Three types:

| `type` | Category | Count | Example |
|---|---|---|---|
| 1 | College | ~604 | "University of Kentucky" |
| 2 | G-League | ~32 | "G League Ignite" |
| 3 | Country | ~196 | "France" |

### `quizzes` / `quiz_questions`

Admin-created quizzes. Each quiz has ordered questions, each referencing a `player_id`. The user guesses the player's origin.

### `sync_log`

Tracks every run of the weekly roster sync. Row Level Security is on with no policies, so only the service role can access it.

| Column | Type | Description |
|---|---|---|
| `id` | bigint (PK) | Auto-generated ID |
| `started_at` | timestamptz | When the sync began |
| `completed_at` | timestamptz | When the sync finished |
| `players_updated` | integer | Players whose team or status changed |
| `players_inserted` | integer | New players added |
| `players_deactivated` | integer | Players marked inactive |
| `errors` | jsonb | Array of errors and players needing review (empty on success) |
| `status` | text | `running`, `completed`, `completed_with_errors`, or `failed` |

## Weekly Roster Sync

Player rosters are kept up to date automatically via a Supabase Edge Function triggered by `pg_cron`.

The source of truth for the Edge Function is [`supabase/functions/update-nba-rosters`](supabase/functions/update-nba-rosters).

### How it works

```
pg_cron (weekly on Mondays at 9 AM UTC)
  -> pg_net HTTP POST
    -> Edge Function: update-nba-rosters
      -> ESPN: team list, then each team's roster
      -> Supabase DB: match, update/insert, deactivate
```

1. **Fetch**: The Edge Function reads all 30 team rosters from ESPN. If any team is missing or has an implausibly small roster, the run fails without changing any player.
2. **Match**: Each ESPN player is matched to an existing DB row by `espn_id`, or by normalized name for rows that don't have an `espn_id` yet.
3. **Update**: `team_id`, `espn_id`, and `is_active` are updated where they changed. New players are inserted with their college (or country, if they didn't attend one) as the origin.
4. **Deactivate**: Active players who aren't on any ESPN roster are marked `is_active = false`.
5. **Log**: Results are written to `sync_log`.

### Key design decisions

- **Soft deletes**: Inactive players are marked `is_active = false` rather than deleted, preserving existing quiz question references. Random Mode only picks active players.
- **Manual corrections are safe**: The sync never changes `name` or `origin_id` for existing players.
- **Origins are never guessed**: ESPN uses short names ("Kentucky") while the DB uses full names ("University of Kentucky (UK)"). A new player whose origin has no single clear match is inserted with an empty `origin_id` and a `needs_origin` entry in `sync_log.errors`. This always happens for Americans who skipped college, since ESPN doesn't list their G League or high school team. Names that can't be derived automatically live in the alias lists in `matching.ts`.
- **Idempotency**: Re-running produces zero changes if the data hasn't changed.

### Monitoring

Check recent sync history:

```sql
SELECT * FROM sync_log ORDER BY id DESC LIMIT 10;
```

### Configuration

- **Cron schedule**: `0 9 * * 1` (Mondays at 9 AM UTC) -- managed via `pg_cron` extension
- **ESPN endpoint**: `site.api.espn.com` -- not officially documented, so check `sync_log` if rosters look stale
