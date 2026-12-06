"use client";
/** Charts that use recharts (~120 KB gzipped) load only when a screen that shows them opens (audit: faster first open). */
import dynamic from "next/dynamic";

const Placeholder = ({ h }: { h: string }) => <div className={`skeleton rounded-[12px] ${h}`} aria-hidden="true" />;

export const DailyChart = dynamic(() => import("./TimeCharts").then((m) => m.DailyChart), { ssr: false, loading: () => <Placeholder h="h-40" /> });
export const WeeklyChart = dynamic(() => import("./TimeCharts").then((m) => m.WeeklyChart), { ssr: false, loading: () => <Placeholder h="h-44" /> });
export const HourlyChart = dynamic(() => import("./TimeCharts").then((m) => m.HourlyChart), { ssr: false, loading: () => <Placeholder h="h-36" /> });
