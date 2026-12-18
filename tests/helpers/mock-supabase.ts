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
  monitoring_locks: Row[];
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
    monitoring_locks: initial?.monitoring_locks ?? [],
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
    if (name === "monitoring_locks") return state.monitoring_locks;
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

      // Join helper for availability_events -> monitored_dates(date, matched_university, matched_seats)
      if (tableName === "availability_events") {
        rows = rows.map((r) => {
          const md = state.monitored_dates.find(
            (m) => m.id === r.monitored_date_id
          );
          return {
            ...r,
            monitored_dates: md
              ? {
                  date: md.date,
                  matched_university: md.matched_university ?? null,
                  matched_seats: md.matched_seats ?? null,
                }
              : null,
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
      if (fnName === "claim_next_armed_status_report") {
        const armedRows = state.one_time_status_reports
          .filter((r) => r.status === "armed")
          .sort((a, b) =>
            String(a.armed_at ?? "").localeCompare(String(b.armed_at ?? ""))
          );
        const row = armedRows[0];
        if (!row) {
          return { data: [], error: null };
        }
        row.status = "in_progress";
        row.started_at = new Date().toISOString();
        return {
          data: [
            {
              id: row.id,
              generation: row.generation ?? 1,
              idempotency_key: row.idempotency_key ?? null,
            },
          ],
          error: null,
        };
      }
      if (fnName === "consume_rate_limit") {
        if (state.failTable === "otp_rate_limits") {
          return { data: null, error: { message: "Simulated rate-limit RPC failure" } };
        }
        const key = String(args.p_key);
        const maxRequests = Number(args.p_max_requests);
        const windowSeconds = Number(args.p_window_seconds);
        const nowMs = args.p_now ? Date.parse(String(args.p_now)) : Date.now();
        const nowIso = new Date(nowMs).toISOString();

        let row = state.otp_rate_limits.find((r) => r.key === key);
        if (!row) {
          row = { key, window_start: nowIso, request_count: 1 };
          state.otp_rate_limits.push(row);
          return { data: [{ allowed: true, retry_after_seconds: 0, current_count: 1 }], error: null };
        }

        const startMs = Date.parse(String(row.window_start));
        const elapsed = Math.floor((nowMs - startMs) / 1000);
        if (!Number.isFinite(startMs) || elapsed >= windowSeconds || elapsed < 0) {
          row.window_start = nowIso;
          row.request_count = 1;
          return { data: [{ allowed: true, retry_after_seconds: 0, current_count: 1 }], error: null };
        }

        const count = Number(row.request_count ?? 0);
        if (count >= maxRequests) {
          return {
            data: [
              {
                allowed: false,
                retry_after_seconds: Math.max(1, windowSeconds - elapsed),
                current_count: count,
              },
            ],
            error: null,
          };
        }
        row.request_count = count + 1;
        return {
          data: [{ allowed: true, retry_after_seconds: 0, current_count: count + 1 }],
          error: null,
        };
      }
      if (fnName === "check_lockout_remaining") {
        const key = String(args.p_key);
        const maxAttempts = Number(args.p_max_attempts);
        const lockoutSeconds = Number(args.p_lockout_seconds);
        const nowMs = args.p_now ? Date.parse(String(args.p_now)) : Date.now();
        const row = state.otp_rate_limits.find((r) => r.key === key);
        if (!row || Number(row.request_count ?? 0) < maxAttempts) {
          return { data: 0, error: null };
        }
        const startMs = Date.parse(String(row.window_start));
        const elapsed = Math.floor((nowMs - startMs) / 1000);
        if (!Number.isFinite(startMs) || elapsed >= lockoutSeconds || elapsed < 0) {
          return { data: 0, error: null };
        }
        return { data: Math.max(1, lockoutSeconds - elapsed), error: null };
      }
      if (fnName === "record_failed_login_attempt") {
        const key = String(args.p_key);
        const maxAttempts = Number(args.p_max_attempts);
        const lockoutSeconds = Number(args.p_lockout_seconds);
        const nowMs = args.p_now ? Date.parse(String(args.p_now)) : Date.now();
        const nowIso = new Date(nowMs).toISOString();

        let row = state.otp_rate_limits.find((r) => r.key === key);
        if (!row) {
          const locked = maxAttempts <= 1;
          row = { key, window_start: nowIso, request_count: 1 };
          state.otp_rate_limits.push(row);
          return {
            data: [{ locked, retry_after_seconds: locked ? lockoutSeconds : 0, attempts: 1 }],
            error: null,
          };
        }

        const startMs = Date.parse(String(row.window_start));
        const elapsed = Math.floor((nowMs - startMs) / 1000);
        if (!Number.isFinite(startMs) || elapsed >= lockoutSeconds || elapsed < 0) {
          const locked = maxAttempts <= 1;
          row.window_start = nowIso;
          row.request_count = 1;
          return {
            data: [{ locked, retry_after_seconds: locked ? lockoutSeconds : 0, attempts: 1 }],
            error: null,
          };
        }

        const nextCount = Number(row.request_count ?? 0) + 1;
        const locked = nextCount >= maxAttempts;
        row.request_count = nextCount;
        if (locked) {
          row.window_start = nowIso;
        }
        return {
          data: [{ locked, retry_after_seconds: locked ? lockoutSeconds : 0, attempts: nextCount }],
          error: null,
        };
      }
      if (fnName === "clear_failed_login_attempts") {
        const key = String(args.p_key);
        const nowMs = args.p_now ? Date.parse(String(args.p_now)) : Date.now();
        const nowIso = new Date(nowMs).toISOString();
        let row = state.otp_rate_limits.find((r) => r.key === key);
        if (!row) {
          state.otp_rate_limits.push({ key, window_start: nowIso, request_count: 0 });
        } else {
          row.window_start = nowIso;
          row.request_count = 0;
        }
        return { data: null, error: null };
      }
      return { data: null, error: { message: `Unknown RPC: ${fnName}` } };
    },
  };

  return {
    supabase: supabase as unknown as SupabaseClient,
    state,
  };
}
