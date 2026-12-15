"use client";

import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

export const SERIES_COLORS: Record<string, string> = {
  success: "#22C55E",
  failed: "#EF4444",
  partial: "#F97316",
  running: "#3B82F6",
  queued: "#8B5CF6",
  cancelled: "#94A3B8",
};

const SERIES_ORDER = ["success", "partial", "failed", "running", "queued", "cancelled"];

/** Stacked runs-per-day chart fed by GET /api/stats `series`. */
export function RunsChart({ series }: { series: Record<string, number>[] }) {
  return (
    <div className="h-64 w-full" role="img" aria-label="Runs per day, stacked by status">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={series} margin={{ top: 8, right: 8, bottom: 0, left: -18 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#6366F1" strokeOpacity={0.12} vertical={false} />
          <XAxis
            dataKey="day"
            tickFormatter={(ms: number) => new Date(ms).toLocaleDateString(undefined, { weekday: "short", day: "numeric" })}
            tick={{ fontSize: 11, fill: "#8A90AB" }}
            axisLine={false}
            tickLine={false}
          />
          <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "#8A90AB" }} axisLine={false} tickLine={false} />
          <Tooltip
            formatter={(value: number, name: string) => [`${value} run${value === 1 ? "" : "s"}`, name]}
            labelFormatter={(ms: number) => new Date(ms).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })}
            contentStyle={{
              borderRadius: 12,
              border: "1px solid #E7E9F2",
              background: "rgba(255,255,255,0.95)",
              fontSize: 12,
              color: "#0F1222",
            }}
          />
          {SERIES_ORDER.map((s) => (
            <Area
              key={s}
              type="monotone"
              dataKey={s}
              stackId="1"
              stroke={SERIES_COLORS[s]}
              fill={SERIES_COLORS[s]}
              fillOpacity={0.55}
              strokeWidth={1.5}
              name={s}
            />
          ))}
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
