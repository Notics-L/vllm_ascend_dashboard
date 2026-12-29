import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ArrowDownOutlined, ArrowUpOutlined, ReloadOutlined } from "@ant-design/icons";
import dayjs from "dayjs";
import {
  Alert,
  Button,
  Drawer,
  Empty,
  Segmented,
  Select,
  Slider,
  Space,
  Table,
  Tag,
  Typography,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { LoadingState, RefreshProgress } from "../components/LoadingFeedback";
import {
  Area,
  AreaChart,
  Bar,
  CartesianGrid,
  ComposedChart,
  LabelList,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  getNpuQueueDashboard,
  getNpuQueueTrend,
  getNpuQueueTrendDetail,
  type CiWaitingItem,
  type QueueItem,
  type QueueTrendPod,
  type QueueTrendPoint,
} from "../services/npuQueue";
import {
  getEnabledResourceClusters,
  getNodeUtilizationHeatmap,
  getResourceDashboard,
  getResourcePodTimeline,
  type ResourcePodInfo,
} from "../services/resourceDashboard";
import { getNpuMetrics } from "../services/resourceMetrics";
import {
  rechartsAxisProps,
  rechartsGridProps,
  rechartsTooltipProps,
  useChartTheme,
} from "../components/charts/chartTheme";
import { BulletTrack } from "../components/charts/primitives";
import "./NpuQueueDemand.css";

const { Text } = Typography;
const number = (value: number) =>
  value.toLocaleString("zh-CN", { maximumFractionDigits: 1 });
const heatColor = (value: number | null) => {
  if (value === null) return "repeating-linear-gradient(135deg, var(--surface-raised), var(--surface-raised) 4px, var(--border-subtle) 4px, var(--border-subtle) 6px)";
  if (value === 0) return "var(--npu-heat-0)";
  if (value <= 25) return "var(--npu-heat-25)";
  if (value <= 50) return "var(--npu-heat-50)";
  if (value <= 75) return "var(--npu-heat-75)";
  return "var(--npu-heat-100)";
};

type TaskPod = ResourcePodInfo & {
  pool: string;
  timelineStartedAt: string | null;
  waitSeconds: number;
  runSeconds: number | null;
  timelineRunEndedAt: string | null;
  isCurrentPending: boolean;
  isHistoricalPending: boolean;
  isCurrentRunning: boolean;
  severity: "正常" | "关注" | "严重" | "阻塞" | "历史";
};

type WaitDiagnosis = {
  summary: string;
  schedulerMessage?: string | null;
};

const formatDuration = (seconds: number | null) => {
  if (seconds === null) return "—";
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`;
};

const waitSeverity = (seconds: number): TaskPod["severity"] => {
  if (seconds >= 60 * 60) return "阻塞";
  if (seconds >= 30 * 60) return "严重";
  if (seconds >= 5 * 60) return "关注";
  return "正常";
};

const TIMELINE_MAX_HOURS = 48;
const TIMELINE_MIN_HOURS = 1;

type PendingPodRow = ResourcePodInfo & { pool: string };

const PENDING_POD_COLUMNS: ColumnsType<PendingPodRow> = [
  {
    title: "Pod",
    dataIndex: "name",
    render: (value: string) => <strong>{value}</strong>,
  },
  { title: "资源池", dataIndex: "pool", width: 180 },
  { title: "命名空间", dataIndex: "namespace", width: 160 },
  {
    title: "状态",
    dataIndex: "phase",
    width: 110,
    render: () => (
      <Tag className="npu-demand-tag npu-demand-tag--info">Pending</Tag>
    ),
  },
  {
    title: "申请卡数",
    key: "cards",
    width: 130,
    align: "right",
    render: (_, pod) => (
      <strong>{number(pod.requests.npu)} 卡</strong>
    ),
  },
  {
    title: "创建时间",
    dataIndex: "created_at",
    width: 190,
    render: (value: string | null | undefined) => value || "—",
  },
  {
    title: "关联链接",
    key: "link",
    width: 120,
    render: (_, pod) =>
      pod.pr_url ? (
        <a href={pod.pr_url} target="_blank" rel="noreferrer">
          PR #{pod.pr_number ?? "详情"}
        </a>
      ) : (
        "—"
      ),
  },
];

const TREND_DETAIL_COLUMNS: ColumnsType<QueueTrendPod> = [
  { title: "Pod", dataIndex: "name" },
  { title: "资源池", dataIndex: "cluster_name" },
  { title: "命名空间", dataIndex: "namespace" },
  {
    title: "状态",
    dataIndex: "phase",
    render: (value: string) => (
      <Tag
        className={`npu-demand-tag ${value === "Pending" ? "npu-demand-tag--warning" : "npu-demand-tag--info"}`}
      >
        {value}
      </Tag>
    ),
  },
  { title: "卡数", dataIndex: "npu", align: "right" },
];

export default function NpuQueueDemand({ active = true }: { active?: boolean } = {}) {
  const ct = useChartTheme();
  const axisProps = rechartsAxisProps(ct);
  const gridProps = rechartsGridProps(ct);
  const tooltipProps = rechartsTooltipProps(ct);
  const themeVars = {
    "--npu-bar-wait": ct.warning,
    "--npu-bar-ci-wait": ct.neutral,
    "--npu-bar-run": ct.primary,
    "--npu-scope-actual": "var(--brand-text, var(--brand-700))",
    "--npu-scope-full": ct.series[1],
  } as CSSProperties;
  const [queuePools, setQueuePools] = useState<string[]>([]);
  const [trendPool, setTrendPool] = useState("all");
  const [selectedPoint, setSelectedPoint] = useState<QueueTrendPoint | null>(
    null,
  );
  const [selectedQueue, setSelectedQueue] = useState<QueueItem | null>(null);
  const [poolMode, setPoolMode] = useState<"current" | "usage" | "machines">("current");
  const [poolModeDirection, setPoolModeDirection] = useState<"forward" | "backward">("forward");
  const [sectionPool, setSectionPool] = useState("all");
  const [taskPool, setTaskPool] = useState("all");
  const [minimumWaitSeconds, setMinimumWaitSeconds] = useState(300);
  const [timelineHours, setTimelineHours] = useState<number>(24);
  const [timelineEndOffsetHours, setTimelineEndOffsetHours] = useState(0);
  const timelineRef = useRef<HTMLDivElement>(null);
  const poolSectionRef = useRef<HTMLElement>(null);
  const [trendMode, setTrendMode] = useState<"current" | "history">("current");
  const [trendModeDirection, setTrendModeDirection] = useState<"forward" | "backward">("forward");
  const [taskMode, setTaskMode] = useState<"queue" | "cost">("cost");
  const [costPool, setCostPool] = useState("all");
  const [costDays, setCostDays] = useState<1 | 7>(7);
  const [costScopes, setCostScopes] = useState<Array<"actual" | "full">>([
    "actual",
  ]);
  const [expandedPoolKeys, setExpandedPoolKeys] = useState<string[]>([]);
  const queueQuery = useQuery({
    queryKey: ["npu-queue-dashboard"],
    queryFn: () => getNpuQueueDashboard(),
    refetchInterval: active ? 30_000 : false,
  });
  const clusterConfigQuery = useQuery({
    queryKey: ["npu-resource-clusters"],
    queryFn: getEnabledResourceClusters,
    staleTime: 30_000,
  });
  const selectedSectionCluster = clusterConfigQuery.data?.find(
    (cluster) => cluster.name === sectionPool,
  );
  const resourceQuery = useQuery({
    queryKey: ["npu-queue-physical-resource"],
    queryFn: () => getResourceDashboard({ include_pods: true }),
    staleTime: 30_000,
    refetchInterval: active ? 30_000 : false,
  });
  const taskTimelineQuery = useQuery({
    queryKey: ["npu-pod-timeline", taskPool],
    queryFn: () => getResourcePodTimeline({
      cluster_ids: taskPool === "all"
        ? undefined
        : clusterConfigQuery.data?.filter((cluster) => cluster.name === taskPool).map((cluster) => cluster.id),
      // Keep two days in memory so wheel zoom can focus an earlier segment
      // without an extra request for every wheel tick.
      hours: TIMELINE_MAX_HOURS,
    }),
    enabled: taskPool === "all" || Boolean(clusterConfigQuery.data),
    staleTime: 30_000,
    refetchInterval: active ? 30_000 : false,
    placeholderData: keepPreviousData,
  });
  const trendQuery = useQuery({
    queryKey: ["npu-queue-trend", trendPool, trendMode],
    queryFn: () =>
      getNpuQueueTrend(
        trendPool === "all" ? undefined : trendPool,
        trendMode === "current" ? 24 : 168,
      ),
    refetchInterval: active ? 30_000 : false,
    placeholderData: keepPreviousData,
  });
  const trendDetailQuery = useQuery({
    queryKey: ["npu-queue-trend-detail", selectedPoint?.capturedAt, trendPool],
    queryFn: () => getNpuQueueTrendDetail(
      selectedPoint!.capturedAt,
      trendPool === "all" ? undefined : trendPool,
    ),
    enabled: Boolean(selectedPoint),
    placeholderData: keepPreviousData,
  });
  const usageQuery = useQuery({
    queryKey: ["npu-pool-usage", sectionPool],
    queryFn: () =>
      getNpuMetrics({
        cluster_ids: selectedSectionCluster ? [selectedSectionCluster.id] : undefined,
        time_range: "7d",
      }),
    enabled:
      poolMode === "usage" &&
      (sectionPool === "all" || Boolean(selectedSectionCluster)),
    placeholderData: keepPreviousData,
  });
  const heatmapQuery = useQuery({
    queryKey: ["npu-node-utilization-heatmap", sectionPool],
    queryFn: () =>
      getNodeUtilizationHeatmap(sectionPool === "all" ? undefined : sectionPool),
    enabled: poolMode === "machines",
    placeholderData: keepPreviousData,
  });
  const [currentMachineEnd, setCurrentMachineEnd] = useState(() => dayjs().startOf("minute"));
  const currentMachineQuery = useQuery({
    queryKey: ["npu-node-utilization-current", sectionPool, currentMachineEnd.toISOString()],
    queryFn: () =>
      getNodeUtilizationHeatmap(
        sectionPool === "all" ? undefined : sectionPool,
        {
          start: currentMachineEnd.subtract(24, "hour").toISOString(),
          end: currentMachineEnd.toISOString(),
          bucket_hours: 24,
        },
      ),
    enabled: poolMode === "current",
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });
  const costQuery = useQuery({
    queryKey: ["npu-queue-consumption", costPool, costDays],
    queryFn: () =>
      getNpuQueueDashboard({
        consumption_pool: costPool === "all" ? undefined : costPool,
        consumption_days: costDays,
      }),
    enabled: taskMode === "cost",
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });

  const data = useMemo(() => {
    const source = queueQuery.data;
    if (!source) return source;
    return {
      ...source,
      prCosts: [...source.prCosts]
        // A stable ranking makes actual vs. full consumption directly comparable.
        .sort((left, right) => right.allCardHours - left.allCardHours)
        .slice(0, 10),
    };
  }, [queueQuery.data]);
  const pools = useMemo(() => data?.pools ?? [], [data?.pools]);
  const todayQueueSamples = data?.dailyQueue[data.dailyQueue.length - 1]?.samples ?? 0;
  const trend = useMemo(
    () =>
      [...(trendQuery.data?.points ?? [])]
        .sort((left, right) => dayjs(left.capturedAt).valueOf() - dayjs(right.capturedAt).valueOf())
        .map((point) => ({
          ...point,
          timestamp: dayjs(point.capturedAt).format("MM-DD HH:mm"),
        })),
    [trendQuery.data?.points],
  );
  const dailyPoolUsage = useMemo(() => {
    const totals = new Map<string, number>();
    for (const cluster of usageQuery.data?.clusters ?? []) {
      const metrics = [...cluster.metrics].sort((left, right) =>
        left.collected_at.localeCompare(right.collected_at),
      );
      metrics.forEach((metric, index) => {
        const start = dayjs(metric.collected_at);
        const next = metrics[index + 1]
          ? dayjs(metrics[index + 1].collected_at)
          : start.add(1, "minute");
        const hours = Math.max(0, Math.min(6, next.diff(start, "second") / 3600));
        const date = start.format("MM-DD");
        totals.set(date, (totals.get(date) ?? 0) + metric.npu_used * hours);
      });
    }
    return [...totals.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([date, cardHours]) => ({ date, cardHours: Math.round(cardHours * 10) / 10 }));
  }, [usageQuery.data]);
  const queue = useMemo(
    () =>
      (data?.queue ?? []).filter(
        (item) =>
          (queuePools.length === 0 ||
            queuePools.some(
              (poolKey) =>
                pools.find((pool) => pool.key === poolKey)?.name === item.pool,
            )),
      ),
    [data, queuePools, pools],
  );
  const pendingPods = useMemo(
    () =>
      (resourceQuery.data?.clusters ?? []).flatMap((cluster) =>
        cluster.executing_pods
          .filter((pod) => pod.phase === "Pending")
          .map((pod) => ({ ...pod, pool: cluster.cluster_name })),
      ),
    [resourceQuery.data],
  );
  const selectedPendingPods = useMemo(
    () => pendingPods.filter((pod) => taskPool === "all" || pod.pool === taskPool),
    [pendingPods, taskPool],
  );
  const selectedActivePods = useMemo(
    () =>
      (resourceQuery.data?.clusters ?? []).flatMap((cluster) =>
        cluster.executing_pods
          .filter((pod) => ["Pending", "Running"].includes(pod.phase ?? ""))
          .filter(() => taskPool === "all" || cluster.cluster_name === taskPool)
          .map((pod) => ({ ...pod, pool: cluster.cluster_name })),
      ),
    [resourceQuery.data, taskPool],
  );
  const currentPendingPodKeys = useMemo(
    () => new Set(selectedPendingPods.map((pod) => `${pod.cluster_id}/${pod.namespace}/${pod.name}`)),
    [selectedPendingPods],
  );
  const currentRunningPodKeys = useMemo(
    () => new Set(
      selectedActivePods
        .filter((pod) => pod.phase === "Running")
        .map((pod) => `${pod.cluster_id}/${pod.namespace}/${pod.name}`),
    ),
    [selectedActivePods],
  );
  const timelinePods = useMemo(() => {
    const historyPods = taskTimelineQuery.data?.pods ?? [];
    if (historyPods.length) {
      // Always merge the latest Kubernetes active set. Timeline snapshots are
      // historical, while section 03 is current; without this merge a live
      // Running Pod appears in section 01 but is absent from section 02.
      const pods = new Map(historyPods.map((pod) => [
        `${pod.cluster_id}/${pod.namespace}/${pod.name}`,
        pod,
      ]));
      selectedActivePods.forEach((pod) => {
        const key = `${pod.cluster_id}/${pod.namespace}/${pod.name}`;
        const history = pods.get(key);
        // The live K8s response owns phase and resources, while the timeline
        // response may already contain pod-history CI links.
        pods.set(key, {
          ...history,
          ...pod,
          repository: pod.repository ?? history?.repository,
          repository_url: pod.repository_url ?? history?.repository_url,
          workflow_path: pod.workflow_path ?? history?.workflow_path,
          workflow_url: pod.workflow_url ?? history?.workflow_url,
          workflow_run_id: pod.workflow_run_id ?? history?.workflow_run_id,
          run_url: pod.run_url ?? history?.run_url,
          pr_number: pod.pr_number ?? history?.pr_number,
          pr_url: pod.pr_url ?? history?.pr_url,
        });
      });
      return [...pods.values()];
    }
    // The lifecycle history starts accumulating only after the new collector
    // is deployed. Do not leave section 02 blank during that first window.
    return (resourceQuery.data?.clusters ?? [])
      .filter((cluster) => taskPool === "all" || cluster.cluster_name === taskPool)
      .flatMap((cluster) => cluster.executing_pods)
      .filter((pod) => pod.requests.npu > 0 && ["Pending", "Running"].includes(pod.phase ?? ""));
  }, [resourceQuery.data, selectedActivePods, taskPool, taskTimelineQuery.data?.pods]);
  const taskTimelineGeneratedAt = taskTimelineQuery.data?.pods.length
    ? taskTimelineQuery.data.generated_at
    : resourceQuery.data?.generated_at;
  const totals = useMemo(() => {
    const snapshotAt = dayjs(taskTimelineGeneratedAt ?? undefined);
    const recentWindowSeconds = 24 * 60 * 60;
    const recentWindowStart = snapshotAt.subtract(recentWindowSeconds, "second");
    const recentWaits = timelinePods.map((pod) => {
      const createdAt = dayjs(pod.created_at ?? snapshotAt);
      const key = `${pod.cluster_id}/${pod.namespace}/${pod.name}`;
      // Use the same end point as the orange wait segment in section 02.
      // A Pod no longer in the current Pending set stopped waiting at its last
      // observation; extending it to "now" incorrectly turns old records
      // into a 24-hour maximum.
      const waitEnd = pod.started_at
        ? dayjs(pod.started_at)
        : pod.phase === "Pending" && !currentPendingPodKeys.has(key)
          ? dayjs(pod.last_observed_at ?? snapshotAt)
          : snapshotAt;
      const overlapStart = createdAt.isAfter(recentWindowStart) ? createdAt : recentWindowStart;
      return waitEnd.isAfter(overlapStart)
        ? Math.max(0, waitEnd.diff(overlapStart, "second"))
        : 0;
    });
    return {
      waitingJobs: pendingPods.length,
      waitingCards: pendingPods.reduce((sum, pod) => sum + pod.requests.npu, 0),
      seriousLast24Hours: recentWaits.filter((seconds) => seconds > 60 * 60).length,
      longestLast24Hours: Math.max(0, ...recentWaits),
    };
  }, [currentPendingPodKeys, pendingPods, taskTimelineGeneratedAt, timelinePods]);
  const longestWait = useMemo(() => {
    const seconds = totals.longestLast24Hours;
    if (seconds < 60) return { value: number(seconds), unit: "秒", suffix: "" };
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return { value: number(minutes), unit: "分钟", suffix: "" };
    return { value: number(Math.floor(minutes / 60)), unit: "小时", suffix: `${minutes % 60} 分钟` };
  }, [totals.longestLast24Hours]);
  const taskPods = useMemo(() => {
    const snapshotAt = dayjs(taskTimelineGeneratedAt ?? undefined);
    return timelinePods
      .filter((pod) => pod.requests.npu > 0)
      .map((pod): TaskPod => {
            const key = `${pod.cluster_id}/${pod.namespace}/${pod.name}`;
            const isCurrentPending = pod.phase === "Pending" && currentPendingPodKeys.has(key);
            const isHistoricalPending = pod.phase === "Pending" && !isCurrentPending;
            const isCurrentRunning = pod.phase === "Running" && currentRunningPodKeys.has(key);
            const createdAt = pod.created_at ? dayjs(pod.created_at) : snapshotAt;
            const startedAt = pod.started_at
              ? dayjs(pod.started_at)
              : pod.phase === "Running"
                ? snapshotAt.subtract(Math.max(60, pod.duration_seconds ?? 0), "second")
                : null;
            // A Pending Pod absent from the latest resource snapshot is a
            // historical observation, not a current blocker.  Stop its bar
            // at the last collection that saw it instead of extending it to
            // "now" and inflating the current queue.
            const pendingEnd = isCurrentPending
              ? snapshotAt
              : pod.last_observed_at
                ? dayjs(pod.last_observed_at)
                : snapshotAt;
            const waitSeconds = Math.max(0, Math.floor((startedAt ?? pendingEnd).diff(createdAt, "second")));
            // A historical Running row can retain phase=Running in its final
            // persisted snapshot.  Only a Pod still present in the latest K8s
            // resource snapshot is allowed to continue its blue bar to now.
            const runEnd = startedAt
              ? pod.finished_at
                ? dayjs(pod.finished_at)
                : isCurrentRunning
                  ? snapshotAt
                  : pod.last_observed_at
                    ? dayjs(pod.last_observed_at)
                    : snapshotAt
              : null;
            return {
              ...pod,
              pool: pod.cluster_name,
              timelineStartedAt: startedAt?.toISOString() ?? null,
              waitSeconds,
              runSeconds: startedAt
                ? Math.max(0, Math.floor(runEnd!.diff(startedAt, "second")))
                : null,
              timelineRunEndedAt: runEnd?.toISOString() ?? null,
              isCurrentPending,
              isHistoricalPending,
              isCurrentRunning,
              severity: waitSeverity(waitSeconds),
            };
          })
      .sort((left, right) => right.waitSeconds - left.waitSeconds);
  }, [currentPendingPodKeys, currentRunningPodKeys, taskTimelineGeneratedAt, timelinePods]);
  const visibleTaskPods = useMemo(
    () =>
      taskPods.filter((pod) => pod.waitSeconds >= minimumWaitSeconds),
    [minimumWaitSeconds, taskPods],
  );
  const visibleCiWaitingJobs = useMemo(
    () => (data?.ciWaiting ?? []).filter((job) =>
      (taskPool === "all" || job.pool === taskPool) && job.waitMinutes * 60 >= minimumWaitSeconds,
    ),
    [data?.ciWaiting, minimumWaitSeconds, taskPool],
  );
  const taskTimelineBaseEnd = useMemo(
    () => dayjs(taskTimelineGeneratedAt ?? undefined),
    [taskTimelineGeneratedAt],
  );
  const taskTimelineEnd = taskTimelineBaseEnd.subtract(timelineEndOffsetHours, "hour");
  const taskTimelineStart = taskTimelineEnd.subtract(timelineHours, "hour");
  const handleTimelineWheel = useCallback((deltaY: number, clientX: number) => {
    // Use a small exponential factor instead of jumping between preset hour
    // values. It keeps wheel and trackpad zoom continuous and intentionally slow.
    const normalizedDelta = Math.max(-100, Math.min(100, deltaY));
    const nextHours = Math.max(
      TIMELINE_MIN_HOURS,
      Math.min(TIMELINE_MAX_HOURS, timelineHours * Math.exp(normalizedDelta * 0.0006)),
    );
    if (Math.abs(nextHours - timelineHours) < 0.01) return;
    const timelineBounds = timelineRef.current?.getBoundingClientRect();
    if (!timelineBounds) return;
    const trackLeft = timelineBounds.left + 190;
    const trackWidth = Math.max(1, timelineBounds.right - trackLeft);
    const ratio = Math.max(0, Math.min(1, (clientX - trackLeft) / trackWidth));
    const focusAt = taskTimelineStart.add(timelineHours * ratio, "hour");
    const earliest = taskTimelineBaseEnd.subtract(TIMELINE_MAX_HOURS, "hour");
    let nextStart = focusAt.subtract(nextHours * ratio, "hour");
    let nextEnd = nextStart.add(nextHours, "hour");
    if (nextEnd.isAfter(taskTimelineBaseEnd)) {
      nextEnd = taskTimelineBaseEnd;
      nextStart = nextEnd.subtract(nextHours, "hour");
    }
    if (nextStart.isBefore(earliest)) {
      nextStart = earliest;
      nextEnd = nextStart.add(nextHours, "hour");
    }
    setTimelineHours(nextHours);
    setTimelineEndOffsetHours(Math.max(0, taskTimelineBaseEnd.diff(nextEnd, "minute") / 60));
  }, [taskTimelineBaseEnd, taskTimelineStart, timelineHours]);
  useEffect(() => {
    const timeline = timelineRef.current;
    if (!timeline) return;
    const onWheel = (event: WheelEvent) => {
      // Allow normal vertical page scrolling; only intercept wheel for timeline
      // zoom when the user explicitly holds Ctrl/Meta/Shift.
      if (!event.ctrlKey && !event.metaKey && !event.shiftKey) {
        return;
      }
      const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX)
        ? event.deltaY
        : event.deltaX;
      if (delta === 0) return;
      event.preventDefault();
      handleTimelineWheel(delta, event.clientX);
    };
    timeline.addEventListener("wheel", onWheel, { passive: false });
    return () => timeline.removeEventListener("wheel", onWheel);
  }, [handleTimelineWheel]);
  const resetTimelineWindow = () => {
    setTimelineHours(24);
    setTimelineEndOffsetHours(0);
  };
  const scrollToTop = () => window.scrollTo({ top: 0, behavior: "smooth" });
  const scrollToNextSection = () => poolSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  const diagnoseWait = (pod: TaskPod): WaitDiagnosis => {
    const reason = pod.scheduling_reason ?? "";
    const message = pod.scheduling_message ?? "";
    const detail = `${reason} ${message}`.toLowerCase();
    const summary = /matchnodeselector|node affinity|node selector|affinity/.test(detail)
      ? "节点/机型条件不满足"
      : /insufficient|not enough/.test(detail)
        ? "可用资源不足"
        : reason
          ? `调度器记录：${reason}`
          : "等待期间未采集到调度器原因";
    return { summary, schedulerMessage: pod.scheduling_message };
  };
  const timelineSegmentStyle = (startAt: string | null | undefined, endAt: string | null | undefined) => {
    if (!startAt || !endAt) return { display: "none" } as const;
    if (!dayjs(endAt).isAfter(taskTimelineStart) || !dayjs(startAt).isBefore(taskTimelineEnd)) {
      return { display: "none" } as const;
    }
    const start = Math.max(taskTimelineStart.valueOf(), dayjs(startAt).valueOf());
    const end = Math.min(taskTimelineEnd.valueOf(), dayjs(endAt).valueOf());
    const visibleStart = end <= start ? Math.max(taskTimelineStart.valueOf(), end - 120_000) : start;
    const windowMs = taskTimelineEnd.diff(taskTimelineStart);
    return {
      left: `${((visibleStart - taskTimelineStart.valueOf()) / windowMs) * 100}%`,
      width: `${Math.max(0.5, ((end - visibleStart) / windowMs) * 100)}%`,
    };
  };
  // Keep rows mounted while the window changes. CSS can then fade a row out
  // instead of React removing it at the beginning of a zoom transition.
  const timelineTaskPods = visibleTaskPods;
  const timelineCiWaitingJobs = visibleCiWaitingJobs;
  const isInTimelineWindow = (startedAt: string | null | undefined, endedAt: string | null | undefined) =>
    Boolean(startedAt && endedAt && dayjs(endedAt).isAfter(taskTimelineStart) && dayjs(startedAt).isBefore(taskTimelineEnd));
  const physicalRows = useMemo(
    () =>
      (resourceQuery.data?.clusters ?? [])
        .filter((cluster) => sectionPool === "all" || cluster.cluster_name === sectionPool)
        .map((cluster) => {
        const resourceName =
          clusterConfigQuery.data?.find(
            (item) => item.id === cluster.cluster_id,
          )?.npu_resource_name ?? "未配置资源名";
        const pods = cluster.executing_pods;
        const pendingPodDetails = pods.filter((pod) => pod.phase === "Pending");
        const pendingCardsFromDetails = pendingPodDetails.reduce(
          (sum, pod) => sum + pod.requests.npu,
          0,
        );
        const waitingCards = pendingCardsFromDetails;
        const machineRows = (currentMachineQuery.data?.nodes ?? []).filter(
          (node) => node.cluster_id === cluster.cluster_id,
        );
        const machineUtilizations = machineRows.map(
          (node) => node.buckets[node.buckets.length - 1]?.utilization ?? null,
        );
        const knownMachineUtilizations = machineUtilizations.filter(
          (value): value is number => value !== null,
        );
        return {
          key: String(cluster.cluster_id),
          name: cluster.cluster_name,
          capacity: cluster.total.npu,
          runningCards: cluster.used.npu,
          waitingCards,
          idle: cluster.available.npu,
          utilization: cluster.total.npu
            ? Math.round((cluster.used.npu / cluster.total.npu) * 100)
            : null,
          executingPods: cluster.executing_pods_count,
          // Detail and collapsed summary must use one source. Older persisted
          // responses may contain Pending pods without the newer count fields.
          pendingPods: pendingPodDetails.length,
          pendingCards: pendingCardsFromDetails,
          pods,
          resourceName,
          error: cluster.error,
          machineUtilizations,
          machineAverage: knownMachineUtilizations.length
            ? Math.round(
              (knownMachineUtilizations.reduce((sum, value) => sum + value, 0) /
                knownMachineUtilizations.length) *
                10,
            ) / 10
            : null,
        };
      }),
    [clusterConfigQuery.data, currentMachineQuery.data?.nodes, resourceQuery.data, sectionPool],
  );
  const costData = useMemo(
    () => [...(costQuery.data?.prCosts ?? [])].sort((left, right) => right.allCardHours - left.allCardHours).slice(0, 10),
    [costQuery.data?.prCosts],
  );
  const costByBranch = useMemo(
    () => new Map(costData.map((item) => [item.branch, item])),
    [costData],
  );
  const physicalCapacity = resourceQuery.data?.overall.total.npu ?? null;
  const physicalRunning = resourceQuery.data?.overall.used.npu ?? null;
  const physicalIdle = resourceQuery.data?.overall.available.npu ?? null;
  const physicalUtilization =
    physicalCapacity && physicalRunning !== null
      ? Math.round((physicalRunning / physicalCapacity) * 100)
      : 0;

  const trendCapacity = useMemo(() => {
    if (trendPool === "all") {
      const total = resourceQuery.data?.overall.total.npu ?? 0;
      return total > 0 ? total : null;
    }
    const matched = (resourceQuery.data?.clusters ?? []).find(
      (cluster) => cluster.cluster_name === trendPool,
    );
    return matched && matched.total.npu > 0 ? matched.total.npu : null;
  }, [resourceQuery.data, trendPool]);

  const waitingExceedsCapacity = useMemo(() => {
    if (!trendCapacity) return false;
    return trend.some(
      (pt) => (pt.runningCards || 0) + (pt.waitingCards || 0) > trendCapacity,
    );
  }, [trend, trendCapacity]);

  const waitingSeriesColor = waitingExceedsCapacity ? ct.danger : ct.warning;

  const trendYMax = useMemo(() => {
    const stackedPeak = trend.reduce(
      (peak, pt) => Math.max(peak, (pt.runningCards || 0) + (pt.waitingCards || 0)),
      0,
    );
    const ceiling = Math.max(stackedPeak, trendCapacity ?? 0);
    return ceiling > 0 ? Math.ceil(ceiling * 1.08) : undefined;
  }, [trend, trendCapacity]);

  const historyYMax = useMemo(() => {
    const linePeak = trend.reduce(
      (peak, pt) => Math.max(peak, pt.runningCards || 0, pt.waitingCards || 0),
      0,
    );
    const ceiling = Math.max(linePeak, trendCapacity ?? 0);
    return ceiling > 0 ? Math.ceil(ceiling * 1.08) : undefined;
  }, [trend, trendCapacity]);

  const poolSectionFetching =
    (poolMode === "current" && resourceQuery.isFetching && physicalRows.length > 0) ||
    (poolMode === "usage" && usageQuery.isFetching && dailyPoolUsage.length > 0) ||
    (poolMode === "machines" && heatmapQuery.isFetching && Boolean(heatmapQuery.data?.nodes.length));

  type PhysicalRow = (typeof physicalRows)[number];
  const physicalPoolColumns: ColumnsType<PhysicalRow> = useMemo(
    () => [
      {
        title: "资源池",
        dataIndex: "name",
        key: "name",
        render: (value: string) => <strong>{value}</strong>,
      },
      {
        title: "当前卡占用",
        key: "utilization",
        width: 340,
        render: (_, record) =>
          record.capacity && record.utilization !== null ? (
            <div className="npu-demand-utilization">
              <BulletTrack
                value={record.runningCards}
                max={record.capacity}
                ticks={[record.capacity * 0.75, record.capacity * 0.9]}
                overhang={record.waitingCards > 0 ? record.waitingCards : undefined}
                overhangLabel={record.waitingCards > 0 ? `+${number(record.waitingCards)} 卡排队` : undefined}
                tone={
                  record.utilization >= 90
                    ? "danger"
                    : record.utilization >= 75
                      ? "warning"
                      : "brand"
                }
                height={9}
                ariaLabel={`${record.name} 已运行 ${record.runningCards} / ${record.capacity} 卡${record.waitingCards > 0 ? `，排队需求 ${number(record.waitingCards)} 卡` : ""}`}
              />
              <div className="npu-demand-utilization-meta">
                <span>
                  {record.runningCards} / {record.capacity} 卡 · {record.utilization}%
                </span>
                {record.waitingCards > 0 ? (
                  <span className="npu-demand-utilization-queue">
                    等待需求 {number(record.waitingCards)} 卡
                  </span>
                ) : null}
              </div>
            </div>
          ) : (
            <Text type="secondary">未配置物理容量</Text>
          ),
      },
      {
        title: "空闲卡",
        dataIndex: "idle",
        key: "idle",
        render: (value: number | null) =>
          value === null ? "—" : `${value} 卡`,
      },
      {
        title: "运行中 Pod",
        dataIndex: "executingPods",
        key: "executingPods",
        render: (value: number, record) => (
          <span>
            {value} 个
            {record.pendingPods ? (
              <>
                <br />
                <Text type="warning">
                  Pending {record.pendingPods} 个 /{" "}
                  {number(record.pendingCards)} 卡
                </Text>
              </>
            ) : null}
          </span>
        ),
      },
      {
        title: "机器利用率（近 24h）",
        key: "machineUtilization",
        width: 190,
        render: (_, record) => (
          <div className="npu-demand-machine-summary">
            <span>{record.machineAverage === null ? "暂无快照" : `平均 ${record.machineAverage}%`}</span>
            <div className="npu-demand-machine-squares" aria-label="各机器近 24 小时使用率">
              {record.machineUtilizations.map((value, index) => (
                <i key={index} aria-hidden="true" style={{ background: heatColor(value) }} />
              ))}
            </div>
          </div>
        ),
      },
    ],
    [],
  );

  const queueColumns: ColumnsType<QueueItem> = useMemo(
    () => [
      {
        title: "等待时长",
        dataIndex: "waitMinutes",
        width: 150,
        defaultSortOrder: "descend",
        sorter: (a, b) => b.waitMinutes - a.waitMinutes,
        render: (value: number, record) => (
          <Tag
            className={`npu-demand-tag ${record.state === "short" ? "npu-demand-tag--neutral" : "npu-demand-tag--danger"}`}
          >
            {value} 分钟{record.state === "short" ? " · 短暂" : ""}
          </Tag>
        ),
      },
      {
        title: "命名空间",
        dataIndex: "repository",
        width: 250,
        render: (value: string) => <Text type="secondary">{value}</Text>,
      },
      {
        title: "申请卡数",
        dataIndex: "cards",
        width: 130,
        align: "right",
        render: (value: number) => <strong>{value} 卡</strong>,
      },
      {
        title: "等待资源池",
        dataIndex: "pool",
        render: (value: string) => <strong>{value}</strong>,
      },
      {
        title: "",
        key: "detail",
        width: 100,
        render: (_, record) => (
          <Button
            type="link"
            size="small"
            onClick={() => setSelectedQueue(record)}
          >
            查看详情
          </Button>
        ),
      },
    ],
    [],
  );

  if (queueQuery.isLoading)
    return (
      <div className="npu-demand-page ws-container-scope ws-stack" style={themeVars}>
        <div className="npu-demand-state npu-demand-loading">
          <LoadingState layout="section" label="正在加载 NPU 队列数据…" />
        </div>
      </div>
    );
  if (queueQuery.isError || !data)
    return (
      <div className="npu-demand-page ws-container-scope ws-stack" style={themeVars}>
        <Alert
          type="error"
          showIcon
          message="NPU 队列数据不可用"
          description="请检查 CI 事实表迁移、采集状态与访问权限。"
        />
      </div>
    );
  return (
    <div className="npu-demand-page ws-container-scope ws-stack" style={themeVars}>
      <div className="ws-bento-2col npu-demand-focus-row">
        <section
          className="npu-demand-card npu-demand-pressure"
          aria-labelledby="npu-pressure-title"
          aria-busy={(queueQuery.isFetching || resourceQuery.isFetching) || undefined}
        >
          {(queueQuery.isFetching || resourceQuery.isFetching) && (
            <RefreshProgress label="正在刷新资源压力快照" />
          )}
          <div className="npu-demand-focus-heading">
            <h3 id="npu-pressure-title">01 当前资源压力</h3>
            <Tag
              className={`npu-demand-tag ${totals.waitingCards > 0 ? "npu-demand-tag--warning" : "npu-demand-tag--success"}`}
            >
              {totals.waitingCards > 0 ? "存在排队压力" : "资源充足"}
            </Tag>
          </div>
          <div className="npu-demand-capacity-track">
            {physicalCapacity !== null && physicalRunning !== null && physicalCapacity > 0 ? (
              <BulletTrack
                value={physicalRunning}
                max={physicalCapacity}
                ticks={[physicalCapacity * 0.75, physicalCapacity * 0.9]}
                overhang={totals.waitingCards > 0 ? totals.waitingCards : undefined}
                overhangLabel={totals.waitingCards > 0 ? `+${number(totals.waitingCards)} 卡排队` : undefined}
                tone={
                  physicalUtilization >= 90
                    ? "danger"
                    : physicalUtilization >= 75
                      ? "warning"
                      : "brand"
                }
                height={12}
                ariaLabel={`物理 NPU 已运行 ${physicalRunning} / ${physicalCapacity} 卡${totals.waitingCards > 0 ? `，排队需求 ${number(totals.waitingCards)} 卡` : ""}`}
              />
            ) : (
              <BulletTrack
                value={0}
                max={100}
                ticks={[75, 90]}
                tone="brand"
                height={12}
                ariaLabel="物理 NPU 资源暂不可用"
              />
            )}
          </div>
          <div className="npu-demand-capacity-label">
            {physicalCapacity === null ? (
              <span>物理资源快照暂不可用</span>
            ) : (
              <>
                <span>
                  已运行 <b>{physicalRunning}</b> / <b>{physicalCapacity}</b> 卡 ({physicalUtilization}%)
                </span>
                <span>
                  空闲 <b>{physicalIdle}</b> 卡
                </span>
              </>
            )}
          </div>
          <div className="ws-kpi-band npu-demand-pressure-metrics">
            <div
              className={`ws-kpi-item npu-demand-kpi-tile${totals.waitingCards > 0 ? " npu-demand-kpi-tile--danger npu-demand-kpi-tile--alert" : " ws-kpi-item--quiet"}`}
            >
              <span>当前等待需求</span>
              <strong>
                {number(totals.waitingCards)} <em>卡</em>
              </strong>
            </div>
            <div className="ws-kpi-item ws-kpi-item--quiet npu-demand-kpi-tile">
              <span>等待 Pod</span>
              <strong>
                {number(totals.waitingJobs)} <em>个</em>
              </strong>
            </div>
            <div className={`ws-kpi-item npu-demand-kpi-tile${totals.seriousLast24Hours > 0 ? " npu-demand-kpi-tile--warning" : " ws-kpi-item--quiet"}`}>
              <span>严重等待（近 24h）</span>
              <strong>
                {number(totals.seriousLast24Hours)} <em>个</em>
              </strong>
            </div>
            <div className="ws-kpi-item ws-kpi-item--quiet npu-demand-kpi-tile">
              <span>最长等待（近 24h）</span>
              <strong>
                {longestWait.value} <em>{longestWait.unit}</em>
                {longestWait.suffix && <em className="npu-demand-duration-suffix">{longestWait.suffix}</em>}
              </strong>
            </div>
          </div>
          <Text className="npu-demand-pressure-note">
            当前等待需求仅统计 Kubernetes Pending Pod；尚未创建 Pod 的 CI Job 不计入卡等待。严重等待和最长等待统计近 24 小时内采集到的 Pod 调度等待，严重阈值为超过 60 分钟。
          </Text>
        </section>
        <section
          className="npu-demand-card npu-demand-delay"
          aria-labelledby="npu-delay-title"
          aria-busy={queueQuery.isFetching || undefined}
        >
          {queueQuery.isFetching && <RefreshProgress label="正在刷新总延迟趋势" />}
          <div className="npu-demand-focus-heading npu-demand-focus-heading--stack">
            <h3 id="npu-delay-title">总延迟时长趋势</h3>
            <Text type="secondary">
              计算：GitHub Job 创建（created_at）至开始运行（started_at）；仅已上卡且等待不少于 2 分钟。
            </Text>
          </div>
          <div className="npu-demand-delay-chart">
            {data.dailyQueue.length === 0 ? (
              <div className="npu-demand-state npu-demand-state--compact">
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无延迟趋势数据" />
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%" minHeight={148}>
                <LineChart
                  data={data.dailyQueue}
                  margin={{ top: 4, right: 24, left: -18, bottom: 0 }}
                >
                  <CartesianGrid {...gridProps} />
                  <XAxis
                    {...axisProps}
                    dataKey="date"
                    axisLine={false}
                    fontSize={11}
                    interval={0}
                    tickFormatter={(value: string) => value.slice(5)}
                  />
                  <YAxis
                    {...axisProps}
                    axisLine={false}
                    unit="m"
                    fontSize={11}
                  />
                  <Tooltip {...tooltipProps} />
                  <Line
                    type="monotone"
                    dataKey="p90"
                    stroke={ct.warning}
                    strokeWidth={2.5}
                    dot={false}
                    connectNulls={false}
                    name="P90"
                  />
                  <Line
                    type="monotone"
                    dataKey="p50"
                    stroke={ct.primary}
                    strokeWidth={2.5}
                    dot={false}
                    connectNulls={false}
                    name="P50"
                  />
                </LineChart>
              </ResponsiveContainer>
            )}
          </div>
          <div className="npu-demand-delay-metrics">
            <span>
              P50{" "}
              <b>
                {data.queueDelaySummary.p50 === null
                  ? "—"
                  : `${number(data.queueDelaySummary.p50)} min`}
              </b>
            </span>
            <span>
              P90{" "}
              <b>
                {data.queueDelaySummary.p90 === null
                  ? "—"
                  : `${number(data.queueDelaySummary.p90)} min`}
              </b>
            </span>
            <span>
              已上卡样本 <b>{number(data.queueDelaySummary.samples)} 个</b>
            </span>
            {todayQueueSamples === 0 && <span>今日暂无已上卡样本</span>}
          </div>
        </section>
      </div>

      <section
        className="npu-demand-card npu-demand-task-queue"
        aria-labelledby="npu-task-queue-title"
        aria-busy={taskTimelineQuery.isFetching || undefined}
      >
        {taskTimelineQuery.isFetching && (timelineTaskPods.length > 0 || timelineCiWaitingJobs.length > 0) && (
          <RefreshProgress label="正在刷新任务排队时间线" />
        )}
        <div className="npu-demand-section-heading">
          <div>
            <h2 id="npu-task-queue-title">02 各任务排队情况</h2>
            <Text type="secondary">只统计 Kubernetes Pod 从创建到上卡的调度等待；切换资源池后与当前资源汇总使用相同快照。橙色：Pod 创建后至上卡前的等待调度阶段；蓝色：已上卡运行。悬浮等待超过 2 分钟的橙色线段，可查看该等待阶段最后一次采集到的调度器原因。</Text>
          </div>
        </div>
        <div className="ws-command-bar ws-command-bar--subtle npu-demand-toolbar npu-demand-task-toolbar">
          <div className="ws-command-bar__start npu-demand-toolbar-filters">
            <Select
              value={taskPool}
              style={{ minWidth: 180 }}
              onChange={setTaskPool}
              options={[
                { value: "all", label: "全部资源池" },
                ...(clusterConfigQuery.data ?? []).map((cluster) => ({ value: cluster.name, label: cluster.name })),
              ]}
            />
            <div className="npu-demand-wait-slider">
              <span>显示等待 ≥ {minimumWaitSeconds} 秒（{number(minimumWaitSeconds / 60)} 分钟）</span>
              <Slider min={0} max={3600} step={30} value={minimumWaitSeconds} onChange={setMinimumWaitSeconds} tooltip={{ formatter: (value) => `${value ?? 0} 秒` }} />
            </div>
          </div>
          <div className="ws-command-bar__end npu-demand-toolbar-actions">
            <Button type="text" shape="circle" size="small" icon={<ReloadOutlined />} title="重置到最近 24 小时" aria-label="重置到最近 24 小时" onClick={resetTimelineWindow} />
          </div>
        </div>
        {taskTimelineQuery.isLoading && !timelineTaskPods.length && !timelineCiWaitingJobs.length ? (
          <div className="npu-demand-state">
            <LoadingState layout="section" label="正在加载任务排队时间线…" />
          </div>
        ) : taskTimelineQuery.isError ? (
          <Alert type="error" showIcon message="任务资源快照获取失败" />
        ) : (
          <div className="npu-demand-timeline" ref={timelineRef} aria-label="任务等待与运行时间线，按住 Ctrl 或 Shift 滚轮可缩放至最近两天">
            <div className="npu-demand-timeline-axis">
              <span>任务 / 资源</span>
              <div>{[0, 0.25, 0.5, 0.75, 1].map((ratio) => <span key={ratio}>{taskTimelineStart.add(timelineHours * ratio, "hour").format(ratio === 0 ? "MM-DD HH:mm" : "HH:mm")}</span>)}</div>
              <div className="npu-demand-timeline-nav" aria-label="页面导航">
                <Button type="text" shape="circle" size="small" icon={<ArrowUpOutlined />} title="回到顶部" aria-label="回到顶部" onClick={scrollToTop} />
                <Button type="text" shape="circle" size="small" icon={<ArrowDownOutlined />} title="前往当前资源" aria-label="前往当前资源" onClick={scrollToNextSection} />
              </div>
            </div>
            {timelineTaskPods.map((pod) => {
              const waitingEnd = pod.timelineStartedAt ?? (
                pod.isCurrentPending
                  ? taskTimelineEnd.toISOString()
                  : pod.last_observed_at ?? taskTimelineEnd.toISOString()
              );
              const runningEnd = pod.timelineRunEndedAt;
              const diagnosis = pod.waitSeconds >= 120
                ? diagnoseWait(pod)
                : null;
              const workflowUrl = pod.workflow_url ?? (
                pod.repository_url && pod.workflow_path
                  ? `${pod.repository_url}/actions/workflows/${pod.workflow_path.split("/").pop()}`
                  : null
              );
              const runUrl = pod.run_url ?? (
                pod.repository_url && pod.workflow_run_id
                  ? `${pod.repository_url}/actions/runs/${pod.workflow_run_id}`
                  : null
              );
              const rowEndedAt = pod.finished_at ?? pod.last_observed_at ?? taskTimelineEnd.toISOString();
              const isVisibleInWindow = isInTimelineWindow(pod.created_at, rowEndedAt);
              const severityTagClass =
                pod.severity === "阻塞"
                  ? "npu-demand-tag--danger"
                  : pod.severity === "严重" || pod.severity === "关注"
                    ? "npu-demand-tag--warning"
                    : "npu-demand-tag--neutral";
              return (
                <div className={`npu-demand-timeline-row${isVisibleInWindow ? "" : " is-out-of-window"}`} key={`${pod.cluster_id}/${pod.namespace}/${pod.name}`}>
                  <div className="npu-demand-timeline-meta">
                    <strong className="npu-demand-timeline-pod-name">{pod.name}</strong>
                    <div className="npu-demand-timeline-links">
                      {pod.repository && (pod.repository_url ? <a href={pod.repository_url} target="_blank" rel="noreferrer">仓库：{pod.repository}</a> : <span>仓库：{pod.repository}</span>)}
                      {pod.workflow_path && (workflowUrl ? <a href={workflowUrl} target="_blank" rel="noreferrer">Workflow：{pod.workflow_path}</a> : <span>Workflow：{pod.workflow_path}</span>)}
                      {runUrl ? <a href={runUrl} target="_blank" rel="noreferrer">Run #{pod.workflow_run_id ?? "详情"}</a> : null}
                    </div>
                    <div className="npu-demand-timeline-hover-card" role="tooltip">
                      <strong>{pod.name}</strong>
                      <span>{pod.namespace} · {pod.pool} · {number(pod.requests.npu)} NPU</span>
                      <span>等待 {formatDuration(pod.waitSeconds)}{pod.runSeconds !== null ? ` · 运行 ${formatDuration(pod.runSeconds)}` : ""}</span>
                      {pod.repository && (pod.repository_url ? <a href={pod.repository_url} target="_blank" rel="noreferrer">Repository：{pod.repository}</a> : <span>Repository：{pod.repository}</span>)}
                      {pod.workflow_path && (workflowUrl ? <a href={workflowUrl} target="_blank" rel="noreferrer">Workflow：{pod.workflow_path}</a> : <span>Workflow：{pod.workflow_path}</span>)}
                      {runUrl && <a href={runUrl} target="_blank" rel="noreferrer">Run #{pod.workflow_run_id ?? "详情"}</a>}
                    </div>
                  </div>
                  <Tag className={`npu-demand-timeline-status npu-demand-tag ${severityTagClass}`}>
                    {pod.severity}
                  </Tag>
                  <div className="npu-demand-timeline-track">
                    <span className="npu-demand-timeline-wait-wrap" style={timelineSegmentStyle(pod.created_at, waitingEnd)}>
                      <i className="npu-demand-timeline-wait" title={`等待调度：${formatDuration(pod.waitSeconds)}`} />
                      {diagnosis && (
                        <span className="npu-demand-wait-analysis" role="tooltip">
                          <strong>等待分析（该等待阶段的调度器记录）</strong>
                          <span>{diagnosis.summary}</span>
                          {diagnosis.schedulerMessage && <span>{diagnosis.schedulerMessage}</span>}
                          <details className="npu-demand-wait-analysis-details">
                            <summary>展开调度详情</summary>
                            <span>Reason：{pod.scheduling_reason || "本次快照未记录"}</span>
                            <span>Message：{pod.scheduling_message || "本次快照未记录"}</span>
                            {pod.node_selector && Object.keys(pod.node_selector).length > 0 && <span>节点选择条件：{JSON.stringify(pod.node_selector)}</span>}
                          </details>
                        </span>
                      )}
                    </span>
                    <i className="npu-demand-timeline-run" style={timelineSegmentStyle(pod.timelineStartedAt, runningEnd)} title={`上卡运行：${formatDuration(pod.runSeconds)}`} />
                  </div>
                </div>
              );
            })}
            {timelineCiWaitingJobs.map((job: CiWaitingItem) => {
              const createdAt = job.createdAt ?? taskTimelineEnd.toISOString();
              const endedAt = job.endedAt ?? taskTimelineEnd.toISOString();
              const waitSeconds = Math.max(0, Math.floor(dayjs(endedAt).diff(dayjs(createdAt), "second")));
              const isVisibleInWindow = isInTimelineWindow(createdAt, endedAt);
              return (
                <div className={`npu-demand-timeline-row${isVisibleInWindow ? "" : " is-out-of-window"}`} key={job.key}>
                  <div className="npu-demand-timeline-meta">
                    <strong className="npu-demand-timeline-pod-name">{job.title}</strong>
                    <div className="npu-demand-timeline-links">
                      {job.repository && (job.repositoryUrl ? <a href={job.repositoryUrl} target="_blank" rel="noreferrer">仓库：{job.repository}</a> : <span>仓库：{job.repository}</span>)}
                      {job.workflowName && <span>Workflow：{job.workflowName}</span>}
                      {job.runUrl ? <a href={job.runUrl} target="_blank" rel="noreferrer">Run</a> : <span>Run：—</span>}
                    </div>
                    <div className="npu-demand-timeline-hover-card" role="tooltip">
                      <strong>{job.title}</strong>
                      <span>{job.isCurrent ? "GitHub Job 尚未开始，尚未产生 Kubernetes Pod。" : "该 GitHub Job 已离开 queued 状态。"}</span>
                      <span>CI 等待 {formatDuration(waitSeconds)}{job.cards ? ` · 映射 ${number(job.cards)} NPU` : ""}</span>
                    </div>
                  </div>
                  <Tag className={`npu-demand-timeline-status npu-demand-tag ${job.isCurrent ? "npu-demand-tag--info" : "npu-demand-tag--neutral"}`}>
                    {job.isCurrent ? "CI 等待" : "CI 已结束"}
                  </Tag>
                  <div className="npu-demand-timeline-track">
                    <i className="npu-demand-timeline-ci-wait" style={timelineSegmentStyle(createdAt, endedAt)} title={`CI 等待：${formatDuration(waitSeconds)}`} />
                  </div>
                </div>
              );
            })}
            {!timelineTaskPods.length && !timelineCiWaitingJobs.length && (
              <div className="npu-demand-state npu-demand-timeline-empty">
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description="当前时间窗口没有符合筛选条件的任务；可按住 Ctrl/Shift 滚轮缩放，或点击“重置到最近 24 小时”。"
                />
              </div>
            )}
          </div>
        )}
      </section>

      <section
        ref={poolSectionRef}
        className="npu-demand-card npu-demand-pool-section"
        aria-labelledby="npu-pool-title"
        aria-busy={poolSectionFetching || undefined}
      >
        {poolSectionFetching && <RefreshProgress label="正在刷新资源视图" />}
        <div className="npu-demand-section-heading">
          <div>
            <h2 id="npu-pool-title">03 当前资源</h2>
            <Text type="secondary">
              Kubernetes 实时资源快照；Pending Pod 单独展示为等待需求。
            </Text>
          </div>
        </div>
        <div className="ws-command-bar ws-command-bar--subtle npu-demand-toolbar">
          <div className="ws-command-bar__start npu-demand-toolbar-filters">
            <Select
              value={sectionPool}
              style={{ minWidth: 180 }}
              onChange={(value) => {
                setCurrentMachineEnd(dayjs().startOf("minute"));
                setSectionPool(value);
                setExpandedPoolKeys([]);
              }}
              options={[
                { value: "all", label: "全部资源池" },
                ...(clusterConfigQuery.data ?? []).map((cluster) => ({
                  value: cluster.name,
                  label: cluster.name,
                })),
              ]}
            />
          </div>
          <div className="ws-command-bar__end npu-demand-toolbar-actions">
            <Segmented
              value={poolMode}
              onChange={(value) => {
                const modes = ["current", "usage", "machines"]
                const next = value as "current" | "usage" | "machines"
                setPoolModeDirection(modes.indexOf(next) < modes.indexOf(poolMode) ? "backward" : "forward")
                setCurrentMachineEnd(dayjs().startOf("minute"));
                setPoolMode(next)
              }}
              options={[
                { label: "当前资源", value: "current" },
                { label: "资源消耗", value: "usage" },
                { label: "机器使用率", value: "machines" },
              ]}
            />
          </div>
        </div>
        <div className={`npu-demand-section-scroll is-${poolModeDirection}`} key={poolMode}>
        {poolMode === "current" ? (
          resourceQuery.isLoading && physicalRows.length === 0 ? (
            <div className="npu-demand-state">
              <LoadingState layout="section" label="正在加载 Kubernetes 资源快照…" />
            </div>
          ) : (
          <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="资源池实时容量与占用">
          <Table
            rowKey="key"
            className="npu-demand-pool-table"
            size="middle"
            pagination={false}
            loading={false}
            scroll={{ x: 960 }}
            locale={{
              emptyText: (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={
                    resourceQuery.isError
                      ? "Kubernetes 资源快照获取失败"
                      : "暂无已配置的 Kubernetes 资源池"
                  }
                />
              ),
            }}
            dataSource={physicalRows}
            expandable={{
              expandedRowKeys: expandedPoolKeys,
              onExpandedRowsChange: (keys) =>
                setExpandedPoolKeys(keys.map(String)),
              expandIconColumnIndex: 5,
              expandIcon: ({ expanded, onExpand, record }) => (
                <button
                  type="button"
                  className={`npu-occupancy-expand ${expanded ? "is-expanded" : ""}`}
                  aria-label={
                    expanded
                      ? `收起 ${record.name} 明细`
                      : `展开 ${record.name} 明细`
                  }
                  onClick={(event) => onExpand(record, event)}
                >
                  <span className="npu-occupancy-expand-dot" />
                  <span className="npu-occupancy-expand-arrow" />
                </button>
              ),
              expandedRowRender: (record) => (
                <div className="npu-demand-pool-details">
                  <div>
                    <h4>运行中与等待调度的 Pod</h4>
                    <Text type="secondary">资源名：{record.resourceName}</Text>
                    {record.pods.length ? (
                      <div className="npu-demand-pod-list">
                        <div className="npu-demand-pod-head">
                          <span>Pod</span>
                          <span>命名空间</span>
                          <span>状态</span>
                          <span>申请卡数</span>
                          <span>关联链接</span>
                        </div>
                        {record.pods.map((pod) => (
                          <div className="npu-demand-pod-entry" key={`${pod.namespace}/${pod.name}`}>
                            <div className="npu-demand-pod-row">
                              <strong>{pod.name}</strong>
                              <span>{pod.namespace || "—"}</span>
                              <span>{pod.phase || "Unknown"}</span>
                              <span>申请 {number(pod.requests.npu)} 卡</span>
                              <span className="npu-demand-pod-links">
                                {pod.repository && (pod.repository_url ? <a href={pod.repository_url} target="_blank" rel="noreferrer">仓库：{pod.repository}</a> : <span>仓库：{pod.repository}</span>)}
                                {pod.workflow_path && (pod.workflow_url ? <a href={pod.workflow_url} target="_blank" rel="noreferrer">Workflow：{pod.workflow_path}</a> : <span>Workflow：{pod.workflow_path}</span>)}
                                {pod.run_url && <a href={pod.run_url} target="_blank" rel="noreferrer">Run #{pod.workflow_run_id ?? "详情"}</a>}
                              </span>
                            </div>
                            {(pod.scheduling_reason || pod.scheduling_message) && (
                              <div className="npu-demand-pod-scheduling">
                                <strong>调度器记录</strong>
                                {pod.scheduling_reason && <span>Reason：{pod.scheduling_reason}</span>}
                                {pod.scheduling_message && <span>Message：{pod.scheduling_message}</span>}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="npu-demand-state npu-demand-state--compact">
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无执行中 Pod 明细" />
                      </div>
                    )}
                  </div>
                </div>
              ),
            }}
            columns={physicalPoolColumns}
          />
          </div>
          )
        ) : poolMode === "usage" ? (
          <div className="npu-demand-single-history">
            <h3>每日资源消耗（卡时）</h3>
            <Text type="secondary">基于 Kubernetes NPU 快照积分计算</Text>
            {usageQuery.isLoading && dailyPoolUsage.length === 0 ? (
              <div className="npu-demand-state">
                <LoadingState layout="section" label="正在计算资源消耗…" />
              </div>
            ) : usageQuery.isError ? (
              <Alert type="error" showIcon message="资源消耗加载失败" />
            ) : dailyPoolUsage.length === 0 ? (
              <div className="npu-demand-state">
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="所选资源池暂无资源消耗快照" />
              </div>
            ) : (
            <ResponsiveContainer width="100%" height={280}>
              <ComposedChart
                data={dailyPoolUsage}
                margin={{ top: 18, right: 18, left: -18, bottom: 0 }}
              >
                <CartesianGrid {...gridProps} />
                <XAxis {...axisProps} dataKey="date" axisLine={false} />
                <YAxis {...axisProps} yAxisId="left" axisLine={false} />
                <Tooltip {...tooltipProps} />
                <Legend wrapperStyle={{ color: ct.textSecondary }} />
                <Bar
                  yAxisId="left"
                  dataKey="cardHours"
                  fill={ct.success}
                  maxBarSize={36}
                  radius={[4, 4, 0, 0]}
                  name="卡时"
                />
              </ComposedChart>
            </ResponsiveContainer>
            )}
          </div>
        ) : (
          <div className="npu-machine-heatmap-wrap">
            <div className="npu-machine-heatmap-summary">
              <strong>机器时间利用率</strong>
              <span>{heatmapQuery.data?.overall_utilization ?? 0}%</span>
              <Text type="secondary">最近 7 天</Text>
            </div>
            {heatmapQuery.isLoading && !heatmapQuery.data ? (
              <div className="npu-demand-state">
                <LoadingState layout="section" label="正在计算机器使用率…" />
              </div>
            ) : heatmapQuery.isError ? (
              <Alert type="error" showIcon message="机器使用率加载失败" />
            ) : heatmapQuery.data?.nodes.length ? (
              <div className="npu-machine-heatmap-scroll" tabIndex={0} role="region" aria-label="机器时间利用率热力图">
                <div
                  className="npu-machine-heatmap"
                  style={{
                    gridTemplateColumns: `180px repeat(${heatmapQuery.data.nodes[0].buckets.length}, minmax(76px, 1fr))`,
                  }}
                >
                  <div />
                  {heatmapQuery.data.nodes[0].buckets.map((bucket) => (
                    <div className="npu-machine-heatmap-date" key={bucket.start}>
                      {dayjs(bucket.start).format("MM/DD")}
                    </div>
                  ))}
                  {heatmapQuery.data.nodes.flatMap((node) => [
                    <div className="npu-machine-heatmap-node" key={`${node.cluster_id}/${node.node_name}/label`}>
                      <strong>{node.node_name}</strong>
                      <span>{node.cluster_name}</span>
                    </div>,
                    ...node.buckets.map((bucket) => (
                      <div
                        className="npu-machine-heatmap-cell"
                        key={`${node.cluster_id}/${node.node_name}/${bucket.start}`}
                        style={{ background: heatColor(bucket.utilization) }}
                        title={`${node.cluster_name} / ${node.node_name}\n${dayjs(bucket.start).format("YYYY-MM-DD")}\n利用率：${bucket.utilization === null ? "无数据" : `${bucket.utilization}%`}\n活跃：${(bucket.active_seconds / 3600).toFixed(1)}h / ${(bucket.window_seconds / 3600).toFixed(1)}h\n采样覆盖：${Math.round(bucket.coverage * 100)}%`}
                      />
                    )),
                  ])}
                </div>
              </div>
            ) : (
              <div className="npu-demand-state">
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="所选资源池暂无机器快照" />
              </div>
            )}
            <div className="npu-machine-heatmap-legend">
              {[
                ["0%", 0],
                ["0–25%", 20],
                ["25–50%", 40],
                ["50–75%", 60],
                ["75–100%", 80],
                ["无数据", null],
              ].map(([label, value]) => (
                <span key={String(label)}>
                  <i style={{ background: heatColor(value as number | null) }} />
                  {label}
                </span>
              ))}
            </div>
          </div>
        )}
        </div>
      </section>

      <section
        className="npu-demand-card npu-demand-trend-section"
        aria-labelledby="npu-running-trend-title"
        aria-busy={trendQuery.isFetching || undefined}
      >
        {trendQuery.isFetching && trend.length > 0 && (
          <RefreshProgress label="正在刷新排队与运行趋势" />
        )}
        <div className="npu-demand-section-heading">
          <div>
            <h2 id="npu-running-trend-title">04 Queue / Running 趋势</h2>
            <Text type="secondary">
              Kubernetes 口径采集 Pending / Running Pod 数与申请卡数；运行卡数居底、等待需求堆叠其上，虚线标示物理总容量。
            </Text>
          </div>
        </div>
        <div className="ws-command-bar ws-command-bar--subtle npu-demand-toolbar">
          <div className="ws-command-bar__start npu-demand-toolbar-filters">
            <Select
              value={trendPool}
              style={{ minWidth: 180 }}
              onChange={(value) => {
                setTrendPool(value);
                setSelectedPoint(null);
              }}
              options={[
                { value: "all", label: "全部资源池" },
                ...(resourceQuery.data?.clusters ?? []).map((cluster) => ({
                  value: cluster.cluster_name,
                  label: cluster.cluster_name,
                })),
              ]}
            />
          </div>
          <div className="ws-command-bar__end npu-demand-toolbar-actions">
            <Segmented
              value={trendMode}
              onChange={(value) => {
                const next = value as "current" | "history"
                setTrendModeDirection(next === "current" && trendMode === "history" ? "backward" : "forward")
                setTrendMode(next)
              }}
              options={[
                { label: "当前 / 近 24h", value: "current" },
                { label: "历史", value: "history" },
              ]}
            />
          </div>
        </div>
        <div className={`npu-demand-section-scroll is-${trendModeDirection}${trendQuery.isPlaceholderData ? " ws-stale" : ""}`}>
        {trendQuery.isLoading && !trend.length ? (
          <div className="npu-demand-state">
            <LoadingState layout="section" label="正在加载排队与运行趋势…" />
          </div>
        ) : trendQuery.isError ? (
          <Alert type="error" showIcon message="排队与运行趋势加载失败" />
        ) : trend.length === 0 ? (
          <div className="npu-demand-state">
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无排队与运行趋势数据" />
          </div>
        ) : trendMode === "current" ? (
          <>
            <ResponsiveContainer width="100%" height={320}>
              <AreaChart
                data={trend}
                onClick={(state: {
                  activePayload?: Array<{ payload: QueueTrendPoint }>;
                }) =>
                  setSelectedPoint(state?.activePayload?.[0]?.payload ?? null)
                }
              >
                <defs>
                  <linearGradient id="npuRunningCardsGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor={ct.primary} stopOpacity={ct.isDark ? 0.32 : 0.24} />
                    <stop offset="95%" stopColor={ct.primary} stopOpacity={0.04} />
                  </linearGradient>
                  <linearGradient id="npuWaitingCardsGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor={waitingSeriesColor} stopOpacity={ct.isDark ? 0.36 : 0.26} />
                    <stop offset="95%" stopColor={waitingSeriesColor} stopOpacity={0.04} />
                  </linearGradient>
                </defs>
                <CartesianGrid {...gridProps} />
                <XAxis {...axisProps} dataKey="timestamp" minTickGap={28} />
                <YAxis
                  {...axisProps}
                  axisLine={false}
                  allowDecimals={false}
                  domain={trendYMax ? [0, trendYMax] : [0, "auto"]}
                />
                <Tooltip {...tooltipProps} />
                <Legend wrapperStyle={{ color: ct.textSecondary }} />
                {trendCapacity ? (
                  <ReferenceLine
                    y={trendCapacity}
                    stroke={ct.neutral}
                    strokeDasharray="6 4"
                    strokeWidth={1.5}
                    label={{
                      value: `物理容量 ${number(trendCapacity)} 卡`,
                      position: "insideTopRight",
                      fill: ct.textSecondary,
                      fontSize: 11,
                    }}
                  />
                ) : null}
                <Area
                  type="monotone"
                  dataKey="runningCards"
                  name="运行卡数"
                  stackId="cards"
                  stroke={ct.primary}
                  strokeWidth={2}
                  fill="url(#npuRunningCardsGrad)"
                />
                <Area
                  type="monotone"
                  dataKey="waitingCards"
                  name="等待卡数"
                  stackId="cards"
                  stroke={waitingSeriesColor}
                  strokeWidth={2}
                  fill="url(#npuWaitingCardsGrad)"
                />
              </AreaChart>
            </ResponsiveContainer>
            <Text type="secondary" className="npu-demand-trend-note">
              最近 24h；点击图中的时间点，可查看对应时刻的排队与运行明细。
            </Text>
          </>
        ) : (
          <div className="npu-demand-single-history">
            <ResponsiveContainer width="100%" height={280}>
              <LineChart
                data={trend}
                margin={{ top: 18, right: 18, left: -18, bottom: 0 }}
                onClick={(state: {
                  activePayload?: Array<{ payload: QueueTrendPoint }>;
                }) =>
                  setSelectedPoint(state?.activePayload?.[0]?.payload ?? null)
                }
              >
                <CartesianGrid {...gridProps} />
                <XAxis {...axisProps} dataKey="timestamp" axisLine={false} minTickGap={32} />
                <YAxis
                  {...axisProps}
                  axisLine={false}
                  allowDecimals={false}
                  domain={historyYMax ? [0, historyYMax] : [0, "auto"]}
                />
                <Tooltip {...tooltipProps} />
                <Legend wrapperStyle={{ color: ct.textSecondary }} />
                {trendCapacity ? (
                  <ReferenceLine
                    y={trendCapacity}
                    stroke={ct.neutral}
                    strokeDasharray="6 4"
                    strokeWidth={1.5}
                    label={{
                      value: `物理容量 ${number(trendCapacity)} 卡`,
                      position: "insideTopRight",
                      fill: ct.textSecondary,
                      fontSize: 11,
                    }}
                  />
                ) : null}
                <Line
                  type="monotone"
                  dataKey="runningCards"
                  stroke={ct.primary}
                  strokeWidth={2.5}
                  dot={false}
                  animationBegin={0}
                  animationDuration={500}
                  animationEasing="linear"
                  name="运行卡数"
                />
                <Line
                  type="monotone"
                  dataKey="waitingCards"
                  stroke={waitingSeriesColor}
                  strokeWidth={2.5}
                  dot={false}
                  animationBegin={0}
                  animationDuration={500}
                  animationEasing="linear"
                  name="等待卡数"
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
        </div>
      </section>

      <section
        className="npu-demand-card npu-demand-task-section"
        aria-labelledby="npu-task-title"
        aria-busy={costQuery.isFetching || undefined}
      >
        {costQuery.isFetching && costData.length > 0 && (
          <RefreshProgress label="正在刷新消耗排行" />
        )}
        <div className="npu-demand-section-heading npu-demand-section-heading--center">
          <div>
            <h2 id="npu-task-title">05 任务与资源需求分析</h2>
            {taskMode === "cost" && (
              <Text type="secondary">
                按 GitHub Actions Run 聚合资源消耗；关联 PR 时一并展示。成功卡时仅统计成功 Job，总卡时包含成功、失败和取消的已完成 Job。
              </Text>
            )}
          </div>
          <Segmented
            value={taskMode}
            onChange={(value) => setTaskMode(value as "queue" | "cost")}
            options={[{ label: "按 Run 消耗", value: "cost" }]}
          />
        </div>
        {taskMode === "queue" ? (
          <>
            <div className="npu-demand-queue-filter">
              <Select
                mode="multiple"
                allowClear
                value={queuePools}
                onChange={setQueuePools}
                placeholder="全部资源池"
                options={pools.map((pool) => ({
                  value: pool.key,
                  label: pool.name,
                }))}
              />
            </div>
            {pendingPods.length && queue.length === 0 ? (
              <>
                <Text strong>Kubernetes 等待调度 Pod</Text>
                <Text
                  type="secondary"
                  style={{ display: "block", margin: "4px 0 10px" }}
                >
                  来自资源快照；当前筛选条件下没有匹配的 Pending Pod。
                </Text>
                <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="Kubernetes 等待调度 Pod">
                <Table
                  rowKey={(pod) =>
                    `${pod.cluster_id}/${pod.namespace}/${pod.name}`
                  }
                  className="npu-demand-queue-table"
                  dataSource={pendingPods}
                  pagination={false}
                  scroll={{ x: 1080 }}
                  columns={PENDING_POD_COLUMNS}
                />
                </div>
                <div style={{ height: 16 }} />
              </>
            ) : null}
            <Text strong>Kubernetes Pending Pod</Text>
            <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="Kubernetes Pending Pod 列表">
            <Table<QueueItem>
              rowKey="key"
              className="npu-demand-queue-table"
              dataSource={queue}
              pagination={false}
              scroll={{ x: 820 }}
              locale={{
                emptyText: (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description="当前没有处于 Pending 状态的匹配 Pod"
                  />
                ),
              }}
              columns={queueColumns}
            />
            </div>
          </>
        ) : (
          <div className={`npu-demand-cost-view${costQuery.isPlaceholderData ? " ws-stale" : ""}`}>
            <div className="ws-command-bar ws-command-bar--subtle npu-demand-toolbar npu-demand-cost-toolbar">
              <div className="ws-command-bar__start npu-demand-toolbar-filters npu-demand-cost-filter">
                <Select
                  value={costPool}
                  style={{ minWidth: 180 }}
                  onChange={setCostPool}
                  options={[
                    { value: "all", label: "全部资源池" },
                    ...(clusterConfigQuery.data ?? []).map((cluster) => ({ value: cluster.name, label: cluster.name })),
                  ]}
                />
                <Segmented
                  value={costDays}
                  onChange={(value) => setCostDays(value as 1 | 7)}
                  options={[{ label: "最近 7 天", value: 7 }, { label: "最近 1 天", value: 1 }]}
                />
                <Text type="secondary">
                  按总卡时排序，展示前 10 条 Run
                  {costQuery.data?.usagePeriod?.startDate
                    ? ` · 数据范围：${data.usagePeriod.startDate} 至 ${data.usagePeriod.endDate}`
                    : ""}
                </Text>
              </div>
              <div className="ws-command-bar__end npu-demand-toolbar-actions">
                <div className="npu-demand-cost-toggle">
                  <button
                    type="button"
                    aria-pressed={costScopes.includes("actual")}
                    className={`npu-demand-scope-actual ${costScopes.includes("actual") ? "is-active" : ""}`}
                    onClick={() =>
                      setCostScopes((scopes) =>
                        scopes.includes("actual")
                          ? scopes.length > 1
                            ? scopes.filter((scope) => scope !== "actual")
                            : scopes
                          : [...scopes, "actual"],
                      )
                    }
                  >
                    <span className="npu-demand-scope-dot" aria-hidden="true" />
                    成功 Job 卡时
                  </button>
                  <button
                    type="button"
                    aria-pressed={costScopes.includes("full")}
                    className={`npu-demand-scope-full ${costScopes.includes("full") ? "is-active" : ""}`}
                    onClick={() =>
                      setCostScopes((scopes) =>
                        scopes.includes("full")
                          ? scopes.length > 1
                            ? scopes.filter((scope) => scope !== "full")
                            : scopes
                          : [...scopes, "full"],
                      )
                    }
                  >
                    <span className="npu-demand-scope-dot" aria-hidden="true" />
                    全部 Job 尝试卡时
                  </button>
                </div>
              </div>
            </div>
            {costQuery.isLoading && !costData.length ? (
              <div className="npu-demand-state">
                <LoadingState layout="section" label="正在加载消耗排行…" />
              </div>
            ) : costData.length === 0 ? (
              <div className="npu-demand-state">
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无已完成的匹配 CI Job" />
              </div>
            ) : (
              <ResponsiveContainer width="100%" height={336}>
                <ComposedChart
                  layout="vertical"
                  data={costData}
                  margin={{ top: 8, right: 72, left: 12, bottom: 8 }}
                  barGap={2}
                  barCategoryGap="30%"
                >
                  <CartesianGrid {...gridProps} horizontal={false} vertical />
                  <XAxis
                    {...axisProps}
                    type="number"
                    label={{
                      value: "卡时",
                      position: "insideBottomRight",
                      offset: -2,
                      fill: ct.textSecondary,
                      fontSize: 12,
                    }}
                  />
                  <YAxis
                    {...axisProps}
                    type="category"
                    dataKey="branch"
                    width={260}
                    tick={({ x, y, payload }: { x: number; y: number; payload: { value: string } }) => {
                      const record = costByBranch.get(payload.value);
                      const text = <text x={x} y={y} textAnchor="end" fill={record?.detailUrl ? "var(--brand-text, var(--brand-700))" : ct.textSecondary} fontSize={12}>{payload.value}</text>;
                      return record?.detailUrl ? (
                        <a href={record.detailUrl} target="_blank" rel="noreferrer">{text}</a>
                      ) : text;
                    }}
                  />
                  <Tooltip
                    cursor={tooltipProps.cursor}
                    content={({ active, payload }) => {
                      const record = payload?.[0]?.payload;
                      if (!active || !record) return null;
                      return (
                        <div className="npu-demand-tooltip">
                          <div>Run: {record.runDisplayName || record.branch}</div>
                          {record.prNumber ? <div>PR: #{record.prNumber}</div> : record.event ? <div>Trigger: {record.event}</div> : <div>Ref: {record.triggerScope || "—"}</div>}
                          <div>成功 Job 卡时: {number(record.cardHours)} 卡时</div>
                          <div>全部 Job 尝试卡时: {number(record.allCardHours)} 卡时</div>
                        </div>
                      );
                    }}
                  />
                  {costScopes.includes("actual") && (
                    <Bar
                      dataKey="cardHours"
                      name="成功 Job 卡时"
                      fill={ct.primary}
                      barSize={10}
                      radius={[0, 4, 4, 0]}
                    >
                      <LabelList
                        dataKey="cardHours"
                        position="right"
                        offset={6}
                        formatter={(value: number) =>
                          value ? number(value) : ""
                        }
                        fill="var(--brand-text, var(--brand-700))"
                        fontSize={11}
                      />
                    </Bar>
                  )}
                  {costScopes.includes("full") && (
                    <Bar
                      dataKey="allCardHours"
                      name="全部 Job 尝试卡时"
                      fill={ct.series[1]}
                      barSize={10}
                      radius={[0, 4, 4, 0]}
                    >
                      <LabelList
                        dataKey="allCardHours"
                        position="right"
                        offset={6}
                        formatter={(value: number) =>
                          value ? number(value) : ""
                        }
                        fill={ct.series[1]}
                        fontSize={11}
                      />
                    </Bar>
                  )}
                </ComposedChart>
              </ResponsiveContainer>
            )}
          </div>
        )}
      </section>

      <Drawer
        rootClassName="npu-demand-drawer"
        title={
          selectedPoint
            ? `队列时点明细 · ${dayjs(
                trendDetailQuery.data?.capturedAt ?? selectedPoint.capturedAt,
              ).format("YYYY-MM-DD HH:mm")}`
            : "队列时点明细"
        }
        open={Boolean(selectedPoint)}
        onClose={() => setSelectedPoint(null)}
        width={760}
      >
        {selectedPoint && trendDetailQuery.isLoading && !trendDetailQuery.data && (
          <div className="npu-demand-state">
            <LoadingState layout="section" label="正在加载历史快照…" />
          </div>
        )}
        {selectedPoint && trendDetailQuery.isError && (
          <Alert
            type="error"
            showIcon
            message="历史快照加载失败"
            description="该时点的 Kubernetes 资源快照不可用，请稍后重试。"
          />
        )}
        {selectedPoint && trendDetailQuery.data && (
          <div className="ws-stack" style={{ position: "relative" }} aria-busy={trendDetailQuery.isFetching || undefined}>
            {trendDetailQuery.isFetching && <RefreshProgress label="正在刷新历史快照" />}
            <Alert
              type="info"
              showIcon
              message={`${dayjs(trendDetailQuery.data.capturedAt).format("YYYY-MM-DD HH:mm")}：等待 ${trendDetailQuery.data.waitingCards} 卡 / ${trendDetailQuery.data.waitingJobs} Pod；运行 ${trendDetailQuery.data.runningCards} 卡 / ${trendDetailQuery.data.runningJobs} Pod`}
            />
            <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="时点 Pod 明细">
              <Table<QueueTrendPod>
                className="workspace-table"
                rowKey={(pod) =>
                  `${pod.cluster_id}/${pod.namespace ?? ""}/${pod.name}`
                }
                dataSource={trendDetailQuery.data.pods}
                pagination={false}
                scroll={{ x: 640 }}
                locale={{
                  emptyText: (
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="该时点暂无 Pod 明细" />
                  ),
                }}
                columns={TREND_DETAIL_COLUMNS}
              />
            </div>
          </div>
        )}
      </Drawer>
      <Drawer
        rootClassName="npu-demand-drawer"
        title={
          selectedQueue ? `排队任务详情 · ${selectedQueue.job}` : "排队任务详情"
        }
        open={Boolean(selectedQueue)}
        onClose={() => setSelectedQueue(null)}
        width={560}
      >
        {selectedQueue && (
          <Space direction="vertical" size={16} style={{ width: "100%" }}>
            <div className="npu-demand-detail-grid">
              <Text type="secondary">命名空间</Text>
              <strong>{selectedQueue.repository}</strong>
              <Text type="secondary">等待时长</Text>
              <strong>{selectedQueue.waitMinutes} 分钟</strong>
              <Text type="secondary">申请卡数</Text>
              <strong>{selectedQueue.cards} 卡</strong>
              <Text type="secondary">等待资源池</Text>
              <strong>{selectedQueue.pool}</strong>
              <Text type="secondary">Run</Text>
              <span>{selectedQueue.run}</span>
              <Text type="secondary">创建时间</Text>
              <span>{selectedQueue.createdAt}</span>
            </div>
            <div>
              <Text strong>PR / 标题</Text>
              <br />
              <Text>{selectedQueue.title}</Text>
            </div>
          </Space>
        )}
      </Drawer>
    </div>
  );
}
