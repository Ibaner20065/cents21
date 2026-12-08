import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

type Row = Record<string, unknown>;

export interface MockDbState {
  authorized_users: Row[];
  otp_challenges: Row[];
  otp_rate_limits: Row[];
  monitored_dates: Row[];
  monitoring_logs: Row[];
  availability_events: Row[];
  notification_logs: Row[];
  one_time_status_reports: Row[];
  locks: Map<string, { holderId: string; expiresAt: number }>;
  failTable: string | null;
}

export function createMockSupabase(initial?: Partial<MockDbState>): {
  supabase: SupabaseClient;
  state: MockDbState;
} {
  const state: MockDbState = {
    authorized_users: initial?.authorized_users ?? [],
    otp_challenges: initial?.otp_challenges ?? [],
    otp_rate_limits: initial?.otp_rate_limits ?? [],
    monitored_dates: initial?.monitored_dates ?? [],
    monitoring_logs: initial?.monitoring_logs ?? [],
    availability_events: initial?.availability_events ?? [],
    notification_logs: initial?.notification_logs ?? [],
    one_time_status_reports: initial?.one_time_status_reports ?? [],
    locks: initial?.locks ?? new Map(),
    failTable: initial?.failTable ?? null,
  };

  function getTable(name: string): Row[] {
    if (name === "authorized_users") return state.authorized_users;
    if (name === "otp_challenges") return state.otp_challenges;
    if (name === "otp_rate_limits") return state.otp_rate_limits;
    if (name === "monitored_dates") return state.monitored_dates;
    if (name === "monitoring_logs") return state.monitoring_logs;
    if (name === "availability_events") return state.availability_events;
    if (name === "notification_logs") return state.notification_logs;
    if (name === "one_time_status_reports") return state.one_time_status_reports;
    throw new Error(`Unknown mock table: ${name}`);
  }

  function makeBuilder(tableName: string) {
    let op: "select" | "insert" | "update" | "upsert" = "select";
    let payload: unknown = null;
    let upsertConflict: string | undefined;
    let ignoreDuplicates = false;
    const filters: Array<(row: Row) => boolean> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let limitCount: number | null = null;
    let expectSingle: "single" | "maybeSingle" | null = null;

    function applyFilters(rows: Row[]): Row[] {
      return rows.filter((r) => filters.every((fn) => fn(r)));
    }

    function execute(): { data: unknown; error: { message: string } | null } {
      if (state.failTable === tableName) {
        return { data: null, error: { message: `Simulated DB failure on ${tableName}` } };
      }

      const table = getTable(tableName);

      if (op === "insert") {
        const items = (Array.isArray(payload) ? payload : [payload]) as Row[];
        const inserted: Row[] = items.map((item) => {
          const row: Row = {
            id: item.id ?? crypto.randomUUID(),
            created_at: item.created_at ?? new Date().toISOString(),
            ...item,
          };
          table.push(row);
          return row;
        });
        const out = expectSingle ? inserted[0] ?? null : inserted;
        return { data: out, error: null };
      }

      if (op === "upsert") {
        const items = (Array.isArray(payload) ? payload : [payload]) as Row[];
        const conflictCols = upsertConflict ? upsertConflict.split(",") : [];
        const resultRows: Row[] = [];

        for (const item of items) {
          const existing = table.find((r) =>
            conflictCols.length > 0 &&
            conflictCols.every((c) => r[c.trim()] === item[c.trim()])
          );
          if (existing) {
            if (!ignoreDuplicates) {
              Object.assign(existing, item);
            }
            resultRows.push(existing);
          } else {
            const row: Row = {
              id: item.id ?? crypto.randomUUID(),
              created_at: item.created_at ?? new Date().toISOString(),
              retry_count: 0,
              ...item,
            };
            table.push(row);
            resultRows.push(row);
          }
        }
        return { data: resultRows, error: null };
      }

      if (op === "update") {
        const matched = applyFilters(table);
        for (const row of matched) {
          Object.assign(row, payload as Row);
        }
        const out = expectSingle ? matched[0] ?? null : matched;
        return { data: out, error: null };
      }

      // select
      let rows = [...applyFilters(table)];
      for (let i = orders.length - 1; i >= 0; i -= 1) {
        const { col, asc } = orders[i];
        rows.sort((a, b) => {
          const av = String(a[col] ?? "");
          const bv = String(b[col] ?? "");
          return asc ? av.localeCompare(bv) : bv.localeCompare(av);
        });
      }
      if (limitCount !== null) {
        rows = rows.slice(0, limitCount);
      }

      // Join helper for availability_events -> monitored_dates(date)
      if (tableName === "availability_events") {
        rows = rows.map((r) => {
          const md = state.monitored_dates.find(
            (m) => m.id === r.monitored_date_id
          );
          return {
            ...r,
            monitored_dates: md ? { date: md.date } : null,
          };
        });
      }

      if (expectSingle === "single") {
        if (rows.length === 0) {
          return { data: null, error: { message: "Row not found" } };
        }
        return { data: rows[0], error: null };
      }
      if (expectSingle === "maybeSingle") {
        return { data: rows[0] ?? null, error: null };
      }

      return { data: rows, error: null };
    }

    const builder: Record<string, unknown> = {
      select() {
        return builder;
      },
      insert(data: unknown) {
        op = "insert";
        payload = data;
        return builder;
      },
      update(data: unknown) {
        op = "update";
        payload = data;
        return builder;
      },
      upsert(
        data: unknown,
        opts?: { onConflict?: string; ignoreDuplicates?: boolean }
      ) {
        op = "upsert";
        payload = data;
        upsertConflict = opts?.onConflict;
        ignoreDuplicates = opts?.ignoreDuplicates ?? false;
        return builder;
      },
      eq(col: string, val: unknown) {
        filters.push((r) => r[col] === val);
        return builder;
      },
      is(col: string, val: unknown) {
        filters.push((r) => (r[col] ?? null) === val);
        return builder;
      },
      in(col: string, vals: unknown[]) {
        filters.push((r) => vals.includes(r[col]));
        return builder;
      },
      lte(col: string, val: string) {
        filters.push((r) => {
          const v = r[col];
          return typeof v === "string" && v <= val;
        });
        return builder;
      },
      order(col: string, opts?: { ascending?: boolean }) {
        orders.push({ col, asc: opts?.ascending ?? true });
        return builder;
      },
      limit(n: number) {
        limitCount = n;
        return builder;
      },
      single() {
        expectSingle = "single";
        return Promise.resolve(execute());
      },
      maybeSingle() {
        expectSingle = "maybeSingle";
        return Promise.resolve(execute());
      },
      then(
        resolve: (val: { data: unknown; error: { message: string } | null }) => unknown,
        reject?: (err: unknown) => unknown
      ) {
        return Promise.resolve(execute()).then(resolve, reject);
      },
    };

    return builder;
  }

  const supabase = {
    from(tableName: string) {
      return makeBuilder(tableName);
    },
    async rpc(fnName: string, args: Record<string, unknown>) {
      if (state.failTable === "rpc") {
        return { data: null, error: { message: "Simulated RPC failure" } };
      }
      if (fnName === "acquire_monitoring_lock") {
        const key = String(args.p_lock_key);
        const holderId = String(args.p_holder_id);
        const ttl = Number(args.p_ttl_seconds ?? 120);
        const now = Date.now();
        const existing = state.locks.get(key);
        if (!existing || existing.expiresAt < now || existing.holderId === holderId) {
          state.locks.set(key, { holderId, expiresAt: now + ttl * 1000 });
          return { data: true, error: null };
        }
        return { data: false, error: null };
      }
      if (fnName === "release_monitoring_lock") {
        const key = String(args.p_lock_key);
        const holderId = String(args.p_holder_id);
        const existing = state.locks.get(key);
        if (existing && existing.holderId === holderId) {
          state.locks.delete(key);
        }
        return { data: null, error: null };
      }
      if (fnName === "claim_one_time_status_report") {
        const reportId = String(args.p_report_id);
        const row = state.one_time_status_reports.find((r) => r.id === reportId);
        if (!row || row.status !== "armed") {
          return { data: false, error: null };
        }
        row.status = "in_progress";
        row.started_at = new Date().toISOString();
        return { data: true, error: null };
      }
      return { data: null, error: { message: `Unknown RPC: ${fnName}` } };
    },
  };

  return {
    supabase: supabase as unknown as SupabaseClient,
    state,
  };
}
