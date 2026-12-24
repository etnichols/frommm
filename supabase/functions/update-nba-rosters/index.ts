/**
 * Supabase Edge Function: update-nba-rosters
 *
 * Syncs current NBA rosters from ESPN into the `players` table.
 * Triggered weekly (Mondays at 9 AM UTC) via pg_cron + pg_net.
 *
 * Key behaviors:
 *   - Existing players: only team_id, espn_id, and is_active are updated.
 *     name and origin_id are NEVER overwritten, so manual corrections are safe.
 *   - New players: origin is matched against the origins table. If there is no
 *     single clear match, origin_id is left empty and logged for review.
 *   - Players no longer on a roster: soft-deleted (is_active = false).
 *   - If ESPN's data is incomplete, the run fails without changing any player.
 */

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { fetchRosters } from "./espn.ts";
import { normalizeName, type Origin, resolveOrigin } from "./matching.ts";

interface DBPlayer {
  id: number;
  name: string;
  team_id: number | null;
  espn_id: number | null;
  is_active: boolean;
}

interface SyncIssue {
  type: string;
  message: string;
  details?: unknown;
}

const WRITE_CONCURRENCY = 20;

Deno.serve(async () => {
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  const { data: logRow, error: logError } = await supabase
    .from("sync_log")
    .insert({ status: "running" })
    .select("id")
    .single();

  if (logError || !logRow) {
    return jsonResponse({ error: "Failed to create sync_log", details: logError }, 500);
  }

  const issues: SyncIssue[] = [];

  try {
    const [roster, teams, origins, dbPlayers] = await Promise.all([
      fetchRosters(),
      selectAll<{ id: number; abbreviation: string }>("nba_teams", "id, abbreviation"),
      selectAll<Origin>("origins", "id, name, type"),
      selectAll<DBPlayer>("players", "id, name, team_id, espn_id, is_active"),
    ]);

    const teamIds = new Map(teams.map((t) => [t.abbreviation, t.id]));
    const unknownTeam = roster.find((p) => !teamIds.has(p.team));
    if (unknownTeam) throw new Error(`Unknown team abbreviation: ${unknownTeam.team}`);

    const byEspnId = new Map<number, DBPlayer>();
    const byName = new Map<string, DBPlayer>();
    for (const p of dbPlayers) {
      if (p.espn_id) byEspnId.set(p.espn_id, p);
      else byName.set(normalizeName(p.name), p);
    }

    const rostered = new Set<number>();
    const writes: { label: string; run: () => PromiseLike<{ error: unknown }> }[] = [];
    let updated = 0;
    let inserted = 0;

    for (const player of roster) {
      const teamId = teamIds.get(player.team)!;
      const existing =
        byEspnId.get(player.espnId) ?? byName.get(normalizeName(player.name));

      if (existing) {
        rostered.add(existing.id);
        if (
          existing.team_id !== teamId ||
          existing.espn_id !== player.espnId ||
          !existing.is_active
        ) {
          writes.push({
            label: `update ${existing.name}`,
            run: async () => {
              const result = await supabase
                .from("players")
                .update({ team_id: teamId, espn_id: player.espnId, is_active: true })
                .eq("id", existing.id);
              if (!result.error) updated++;
              return result;
            },
          });
        }
        continue;
      }

      const originId = resolveOrigin(player, origins);
      if (originId === null) {
        issues.push({
          type: "needs_origin",
          message: `${player.name} (${player.team})`,
          details: { college: player.college, country: player.country },
        });
      }
      writes.push({
        label: `insert ${player.name}`,
        run: async () => {
          const result = await supabase.from("players").insert({
            name: player.name,
            team_id: teamId,
            origin_id: originId,
            espn_id: player.espnId,
            is_active: true,
          });
          if (!result.error) inserted++;
          return result;
        },
      });
    }

    for (let i = 0; i < writes.length; i += WRITE_CONCURRENCY) {
      await Promise.all(
        writes.slice(i, i + WRITE_CONCURRENCY).map(async ({ label, run }) => {
          const { error } = await run();
          if (error) issues.push({ type: "write_failed", message: label, details: error });
        }),
      );
    }

    const offRoster = dbPlayers.filter((p) => p.is_active && !rostered.has(p.id));
    let deactivated = 0;
    if (offRoster.length > 0) {
      const { error } = await supabase
        .from("players")
        .update({ is_active: false })
        .in("id", offRoster.map((p) => p.id));
      if (error) {
        issues.push({
          type: "write_failed",
          message: `deactivate ${offRoster.length} players`,
          details: error,
        });
      } else {
        deactivated = offRoster.length;
      }
    }

    const summary = {
      players_updated: updated,
      players_inserted: inserted,
      players_deactivated: deactivated,
      errors: issues,
      status: issues.length > 0 ? "completed_with_errors" : "completed",
    };
    await finishLog(summary);
    return jsonResponse({ sync_log_id: logRow.id, roster_size: roster.length, ...summary });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[sync] Fatal:", message);
    await finishLog({ errors: [...issues, { type: "fatal", message }], status: "failed" });
    return jsonResponse({ error: message, sync_log_id: logRow.id }, 500);
  }

  async function selectAll<T>(table: string, columns: string): Promise<T[]> {
    const pageSize = 1000;
    const rows: T[] = [];
    while (true) {
      const { data, error } = await supabase
        .from(table)
        .select(columns)
        .order("id")
        .range(rows.length, rows.length + pageSize - 1);
      if (error) throw new Error(`Failed to read ${table}: ${error.message}`);
      rows.push(...(data as T[]));
      if (data.length < pageSize) return rows;
    }
  }

  async function finishLog(fields: Record<string, unknown>) {
    const { error } = await supabase
      .from("sync_log")
      .update({ completed_at: new Date().toISOString(), ...fields })
      .eq("id", logRow!.id);
    if (error) console.error("[sync] Failed to update sync_log:", error.message);
  }
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
