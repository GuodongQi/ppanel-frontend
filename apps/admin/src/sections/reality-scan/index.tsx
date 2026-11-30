import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui/components/card";
import { Input } from "@workspace/ui/components/input";
import { Label } from "@workspace/ui/components/label";
import { Switch } from "@workspace/ui/components/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui/components/table";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@workspace/ui/components/tabs";
import { Textarea } from "@workspace/ui/components/textarea";
import { GripVertical } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  applyRealityTarget,
  getRealityScan,
  type RealityScanCatalogEntry,
  type RealityScanConfig,
  type RealityScanLog,
  type RealityScanResult,
  type RealityScanServerConfig,
  type RealityScanServerSummary,
  type RealityScanSwitch,
  type RealityScanView,
  runRealityScan,
  updateRealityScan,
} from "./api";

const domainPattern =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;

const emptyConfig: RealityScanConfig = {
  enabled: false,
  daily_time: "04:00",
  port: 443,
  radius: 16,
  scan_server_neighbors: true,
  seeds: [],
  candidates: [],
  auto_switch: false,
  score_margin: 400,
  cooldown_hours: 12,
  server_ids: [],
  servers: [],
  threads: 8,
  timeout_seconds: 5,
  max_cert_bytes: 8192,
  monitor_interval_minutes: 10,
  monitor_jitter_seconds: 60,
  geoip_download: false,
  geoip_city_url: "",
  geoip_city_sha256: "",
  geoip_asn_url: "",
  geoip_asn_sha256: "",
  ssh_user: "root",
  ssh_port: 22,
  ssh_private_key: "",
  ssh_key_set: false,
};

function formatWhen(value?: string) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

function hydrateConfig(view?: RealityScanView): RealityScanConfig {
  if (!view?.config) {
    return emptyConfig;
  }
  const base: RealityScanConfig = {
    ...emptyConfig,
    ...view.config,
    ssh_user: view.config.ssh_user || "root",
    ssh_port: view.config.ssh_port || 22,
    ssh_private_key: "",
    servers: view.config.servers ?? [],
  };
  const list = view.servers ?? [];
  if (list.length === 0) {
    return base;
  }
  const known = new Map(
    base.servers.map((item) => [
      item.server_id,
      {
        ...item,
        result_order: item.result_order ?? [],
        custom_domains: item.custom_domains ?? [],
        unreachable_domains: item.unreachable_domains ?? [],
      },
    ])
  );
  const enabledIds = new Set(base.server_ids ?? []);
  const servers = list.map(
    (server) =>
      known.get(server.id) ?? {
        server_id: server.id,
        enabled: enabledIds.has(server.id),
        auto_switch: false,
        score_margin: base.score_margin || 400,
        cooldown_hours: base.cooldown_hours || 12,
        result_order: [],
        custom_domains: [],
        unreachable_domains: [],
      }
  );
  return { ...base, servers };
}

function serverPolicy(
  config: RealityScanConfig,
  id: number
): RealityScanServerConfig {
  const enabledIds = new Set(config.server_ids ?? []);
  return (
    config.servers.find((item) => item.server_id === id) ?? {
      server_id: id,
      enabled: enabledIds.has(id),
      auto_switch: false,
      score_margin: config.score_margin,
      cooldown_hours: config.cooldown_hours,
      result_order: [],
      custom_domains: [],
      unreachable_domains: [],
    }
  );
}

function resultKey(item: RealityScanResult) {
  return (item.cert_domain || item.dial_host || "").trim();
}

function numericDomain(name: string) {
  const labels = name.toLowerCase().replace(/\.$/, "").split(".");
  const label = labels.at(-2) ?? "";
  return Boolean(label) && /^\d+$/.test(label);
}

const sourceNames: Record<string, string> = {
  candidate: "候选",
  catalog: "候选库",
  current: "当前",
  edu: "教育站",
  institution: "机构",
  neighbor: "邻居",
  seed: "额外域名",
  server: "服务器",
};

const sourceOrder = [
  "current",
  "neighbor",
  "edu",
  "institution",
  "catalog",
  "candidate",
  "seed",
  "server",
];

function sourceRank(name: string) {
  const index = sourceOrder.indexOf(name);
  return index < 0 ? sourceOrder.length : index;
}

function sourceList(item: Pick<RealityScanResult, "source" | "sources">) {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const name of [...(item.sources ?? []), item.source]) {
    const trimmed = name?.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    names.push(trimmed);
  }
  return names.sort(
    (left, right) =>
      sourceRank(left) - sourceRank(right) || left.localeCompare(right)
  );
}

function mergeResults(results: RealityScanResult[]) {
  const order: string[] = [];
  const merged = new Map<string, RealityScanResult>();
  for (const item of results) {
    const key = resultKey(item).toLowerCase();
    if (!key) {
      continue;
    }
    const existing = merged.get(key);
    if (!existing) {
      order.push(key);
      merged.set(key, { ...item, sources: sourceList(item) });
      continue;
    }
    const sources = sourceList({
      source: item.source,
      sources: [...sourceList(existing), ...sourceList(item)],
    });
    const winner = item.score > existing.score ? item : existing;
    merged.set(key, { ...winner, sources });
  }
  return order.flatMap((key) => {
    const item = merged.get(key);
    return item ? [item] : [];
  });
}

function orderedResults(results: RealityScanResult[], order: string[]) {
  const rank = new Map(order.map((name, index) => [name.toLowerCase(), index]));
  return [...results].sort((left, right) => {
    const leftRank = rank.get(resultKey(left).toLowerCase());
    const rightRank = rank.get(resultKey(right).toLowerCase());
    const leftOrder = leftRank ?? 1_000_000;
    const rightOrder = rightRank ?? 1_000_000;
    if (leftOrder !== rightOrder) {
      return leftOrder - rightOrder;
    }
    return right.score - left.score;
  });
}

function formatServerPlace(server: RealityScanServerSummary) {
  const parts = [server.country, server.city].filter(Boolean);
  if (parts.length === 0) {
    return server.address;
  }
  return `${server.address} · ${parts.join(" / ")}`;
}

export default function RealityScan() {
  const { t } = useTranslation("reality-scan");
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<RealityScanConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const [runningID, setRunningID] = useState<number | "all" | null>(null);
  const [applyingKey, setApplyingKey] = useState<string | null>(null);

  const scan = useQuery({
    queryKey: ["reality-scan"],
    queryFn: getRealityScan,
    refetchInterval: (query) =>
      query.state.data?.report?.running ? 2000 : false,
  });

  const hydrated = useMemo(() => hydrateConfig(scan.data), [scan.data]);
  const config = draft ?? hydrated;
  const vless = scan.data?.servers ?? [];
  const serverNames = useMemo(
    () => new Map(vless.map((server) => [server.id, server.name])),
    [vless]
  );

  function patch(partial: Partial<RealityScanConfig>) {
    setDraft((current) => ({ ...(current ?? hydrated), ...partial }));
  }

  function patchServer(id: number, partial: Partial<RealityScanServerConfig>) {
    setDraft((current) => {
      const base = current ?? hydrated;
      const exists = base.servers.some((item) => item.server_id === id);
      const servers = exists
        ? base.servers.map((item) =>
            item.server_id === id ? { ...item, ...partial } : item
          )
        : [...base.servers, { ...serverPolicy(base, id), ...partial }];
      return { ...base, servers };
    });
  }

  function applyView(view: RealityScanView, resetDraft: boolean) {
    queryClient.setQueryData(["reality-scan"], view);
    if (resetDraft) {
      setDraft(null);
    }
  }

  function withServer(
    id: number,
    partial: Partial<RealityScanServerConfig>,
    base = draft ?? hydrated
  ): RealityScanConfig {
    const exists = base.servers.some((item) => item.server_id === id);
    const servers = exists
      ? base.servers.map((item) =>
          item.server_id === id ? { ...item, ...partial } : item
        )
      : [...base.servers, { ...serverPolicy(base, id), ...partial }];
    return { ...base, servers };
  }

  function setUnreachable(domain: string, blocked: boolean) {
    const key = domain.trim().toLowerCase();
    let next = draft ?? hydrated;
    const targets = vless.length > 0 ? vless.map((item) => item.id) : [];
    for (const id of targets) {
      const current = serverPolicy(next, id);
      const names = current.unreachable_domains ?? [];
      const unreachable_domains = blocked
        ? names.some((name) => name.trim().toLowerCase() === key)
          ? names
          : [...names, domain]
        : names.filter((name) => name.trim().toLowerCase() !== key);
      const result_order = blocked
        ? (current.result_order ?? []).filter(
            (name) => name.trim().toLowerCase() !== key
          )
        : current.result_order;
      next = withServer(id, { unreachable_domains, result_order }, next);
    }
    return next;
  }

  async function persist(next: RealityScanConfig, message?: string) {
    setSaving(true);
    try {
      const servers =
        vless.length > 0
          ? next.servers.filter((item) =>
              vless.some((server) => server.id === item.server_id)
            )
          : next.servers;
      const view = await updateRealityScan({
        ...next,
        servers,
        server_ids: servers
          .filter((item) => item.enabled)
          .map((item) => item.server_id),
      });
      applyView(view, true);
      if (view.geoip?.error) {
        toast.error(view.geoip.error);
      } else if (message) {
        toast.success(message);
      }
    } catch {
      toast.error(t("saveFailed", "Save failed"));
    } finally {
      setSaving(false);
    }
  }

  async function save() {
    await persist(config, t("saved", "Saved"));
  }

  async function runNow(serverId?: number) {
    setRunningID(serverId ?? "all");
    try {
      const view = await runRealityScan(serverId);
      applyView(view, false);
      toast.success(t("started", "Scan started"));
    } catch {
      toast.error(t("startFailed", "Could not start the scan"));
    } finally {
      setRunningID(null);
    }
  }

  async function applyTarget(
    serverId: number,
    key: string,
    body: Parameters<typeof applyRealityTarget>[0]
  ) {
    setApplyingKey(key);
    try {
      const view = await applyRealityTarget(body);
      applyView(view, false);
      const applied = view.config.servers.find(
        (item) => item.server_id === serverId
      )?.applied;
      setDraft((current) => {
        if (!(current && applied)) {
          return current;
        }
        return withServer(serverId, { applied }, current);
      });
      toast.success(t("applied", "Applied to this server"));
    } catch {
      toast.error(t("applyFailed", "Could not apply this target"));
    } finally {
      setApplyingKey(null);
    }
  }

  const report = scan.data?.report;
  const geoip = scan.data?.geoip;
  const allLogs = report?.logs ?? [];
  const reasons: Record<string, string> = {
    higher_score: t("reason.higher_score", "Switched to a higher score"),
    current_down: t("reason.current_down", "Current target is unreachable"),
    already_best: t("reason.already_best", "Current target remains the best"),
    margin: t("reason.margin", "Kept: the gain is inside the margin"),
    cooldown: t("reason.cooldown", "Kept: still in the cooldown"),
    no_feasible: t("reason.no_feasible", "No usable target"),
    conflict: t(
      "reason.conflict",
      "Skipped: the server changed during the scan"
    ),
    unreadable: t("reason.unreadable", "Protocols could not be read"),
    store_failed: t("reason.store_failed", "Protocols could not be stored"),
    manual: t("reason.manual", "Applied by hand"),
    failover: t(
      "reason.failover",
      "Current target was down, switched by the saved order"
    ),
  };
  const scanBusy = runningID !== null || Boolean(report?.running);

  if (scan.isPending && !scan.data) {
    return (
      <div className="flex flex-col gap-6 p-4 md:p-6">
        <Card>
          <CardHeader>
            <CardTitle>{t("title", "Reality camouflage")}</CardTitle>
            <CardDescription>
              {t("loading", "Loading scan settings…")}
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6 p-4 md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-semibold text-2xl">
            {t("title", "Reality camouflage")}
          </h1>
          <p className="mt-1 max-w-3xl text-muted-foreground text-sm">
            {t(
              "subtitle",
              "Only a VLESS server whose scan switch is on is scanned. Each server uses its own address, /24, ASN and region. Education sites are searched for that region; they are not typed in by hand."
            )}
          </p>
        </div>
        <div className="flex gap-2">
          <Button disabled={saving} onClick={save} variant="outline">
            {saving ? t("saving", "Saving…") : t("save", "Save")}
          </Button>
          <Button disabled={scanBusy} onClick={() => runNow()}>
            {report?.running || runningID === "all"
              ? t("scanning", "Scanning…")
              : t("runNow", "立即扫描全部")}
          </Button>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-4">
        <Stat
          label={t("stat.schedule", "Daily time")}
          value={config.enabled ? config.daily_time : t("stat.off", "Off")}
        />
        <Stat
          label={t("stat.last", "Last finished")}
          value={formatWhen(report?.finished_at)}
        />
        <Stat
          label={t("stat.feasible", "Usable targets")}
          value={String(report?.feasible ?? 0)}
        />
        <Stat
          label={t("stat.switched", "Protocols updated")}
          value={String(
            report?.switches?.filter((item) => item.to_addr).length ?? 0
          )}
        />
      </div>

      {report?.error ? (
        <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-destructive text-sm">
          {report.error}
        </p>
      ) : null}

      <Tabs defaultValue="global">
        <TabsList className="mb-4 h-auto flex-wrap">
          <TabsTrigger value="global">{t("tabs.global", "Global")}</TabsTrigger>
          {vless.map((server) => (
            <TabsTrigger key={server.id} value={`server-${server.id}`}>
              {server.name}
              {serverPolicy(config, server.id).enabled
                ? ""
                : ` · ${t("stat.off", "Off")}`}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="global">
          <div className="grid gap-4 xl:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>{t("schedule.title", "Schedule")}</CardTitle>
                <CardDescription>
                  {t(
                    "schedule.description",
                    "The clock uses the panel time zone. A finished day does not run again. Only servers with their own scan switch on are included."
                  )}
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <Toggle
                  checked={config.enabled}
                  label={t("schedule.enabled", "Run every day")}
                  onChange={(enabled) => patch({ enabled })}
                />
                <Field label={t("schedule.time", "Time")}>
                  <Input
                    onChange={(event) =>
                      patch({ daily_time: event.target.value })
                    }
                    type="time"
                    value={config.daily_time}
                  />
                </Field>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field
                    label={t(
                      "schedule.monitorInterval",
                      "Monitor interval, minutes"
                    )}
                  >
                    <Input
                      max={1440}
                      min={1}
                      onChange={(event) =>
                        patch({
                          monitor_interval_minutes: Number(event.target.value),
                        })
                      }
                      type="number"
                      value={config.monitor_interval_minutes}
                    />
                  </Field>
                  <Field
                    label={t(
                      "schedule.monitorJitter",
                      "Jitter per server, seconds"
                    )}
                  >
                    <Input
                      max={3600}
                      min={0}
                      onChange={(event) =>
                        patch({
                          monitor_jitter_seconds: Number(event.target.value),
                        })
                      }
                      type="number"
                      value={config.monitor_jitter_seconds}
                    />
                  </Field>
                </div>
                <p className="text-muted-foreground text-xs">
                  {t(
                    "schedule.monitorHint",
                    "Each applied server is checked again after the interval, plus a random delay up to the jitter. That keeps the checks off the same second."
                  )}
                </p>
                <div className="grid grid-cols-3 gap-3">
                  <Field label={t("switch.threads", "Threads")}>
                    <Input
                      max={20}
                      min={1}
                      onChange={(event) =>
                        patch({ threads: Number(event.target.value) })
                      }
                      type="number"
                      value={config.threads}
                    />
                  </Field>
                  <Field label={t("switch.timeout", "Timeout, seconds")}>
                    <Input
                      max={10}
                      min={3}
                      onChange={(event) =>
                        patch({ timeout_seconds: Number(event.target.value) })
                      }
                      type="number"
                      value={config.timeout_seconds}
                    />
                  </Field>
                  <Field label={t("switch.cert", "Max certificate bytes")}>
                    <Input
                      min={1024}
                      onChange={(event) =>
                        patch({ max_cert_bytes: Number(event.target.value) })
                      }
                      type="number"
                      value={config.max_cert_bytes}
                    />
                  </Field>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>
                  {t("ssh.title", "Neighbor latency login")}
                </CardTitle>
                <CardDescription>
                  {t(
                    "ssh.description",
                    "Neighbor domains come from the VLESS server IP's BGP prefix and certificate records. After TLS checks, the panel logs in with this key and pings each target from that server. The account defaults to root and the port to 22. A saved key is not shown again; leave the box empty to keep it."
                  )}
                </CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3 md:grid-cols-2">
                <Field label={t("ssh.user", "SSH user")}>
                  <Input
                    onChange={(event) =>
                      patch({ ssh_user: event.target.value })
                    }
                    value={config.ssh_user}
                  />
                </Field>
                <Field label={t("ssh.port", "SSH port")}>
                  <Input
                    min={1}
                    onChange={(event) =>
                      patch({ ssh_port: Number(event.target.value) })
                    }
                    type="number"
                    value={config.ssh_port}
                  />
                </Field>
                <div className="md:col-span-2">
                  <Field label={t("ssh.key", "SSH private key")}>
                    <Textarea
                      onChange={(event) =>
                        patch({ ssh_private_key: event.target.value })
                      }
                      placeholder={
                        config.ssh_key_set
                          ? t(
                              "ssh.keySaved",
                              "A key is saved. Leave this empty to keep it."
                            )
                          : t(
                              "ssh.keyEmpty",
                              "Paste an unencrypted private key"
                            )
                      }
                      rows={6}
                      spellCheck={false}
                      value={config.ssh_private_key}
                    />
                  </Field>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>{t("global.servers", "VLESS servers")}</CardTitle>
                <CardDescription>
                  {t(
                    "global.serversHint",
                    "Turn a server on to scan its /24 and, when needed, education sites in its region. A server that is off is skipped."
                  )}
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                {vless.map((server) => {
                  const policy = serverPolicy(config, server.id);
                  return (
                    <div
                      className="flex items-center justify-between gap-3 rounded-lg border p-3"
                      key={server.id}
                    >
                      <div>
                        <div className="font-medium">{server.name}</div>
                        <div className="text-muted-foreground text-xs">
                          {formatServerPlace(server)}
                        </div>
                      </div>
                      <Switch
                        checked={policy.enabled}
                        onCheckedChange={(enabled) =>
                          patchServer(server.id, { enabled })
                        }
                      />
                    </div>
                  );
                })}
                {vless.length === 0 ? (
                  <p className="text-muted-foreground text-sm">
                    {t("switch.noServers", "No VLESS Reality servers yet")}
                  </p>
                ) : null}
              </CardContent>
            </Card>

            <Card className="xl:col-span-2">
              <CardHeader>
                <CardTitle>{t("geoip.title", "IP geolocation")}</CardTitle>
                <CardDescription>
                  {t(
                    "geoip.description",
                    "The City database gives the server's country and region. The ASN database gives the network, which is how CDN edges are told apart from the VLESS server. Leave a URL blank to use the built-in mirror. A download is accepted only when it is a real GeoLite2-City or GeoLite2-ASN database. SHA256 is an optional pin."
                  )}
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <Toggle
                  checked={config.geoip_download}
                  label={t(
                    "geoip.download",
                    "Allow download and verification of the databases"
                  )}
                  onChange={(geoip_download) => patch({ geoip_download })}
                />
                <div className="grid gap-3 md:grid-cols-2">
                  <Field label={t("geoip.cityUrl", "City database URL")}>
                    <Input
                      onChange={(event) =>
                        patch({ geoip_city_url: event.target.value })
                      }
                      placeholder="https://"
                      value={config.geoip_city_url}
                    />
                  </Field>
                  <Field label={t("geoip.citySha", "City SHA256")}>
                    <Input
                      onChange={(event) =>
                        patch({ geoip_city_sha256: event.target.value })
                      }
                      spellCheck={false}
                      value={config.geoip_city_sha256}
                    />
                  </Field>
                  <Field label={t("geoip.asnUrl", "ASN database URL")}>
                    <Input
                      onChange={(event) =>
                        patch({ geoip_asn_url: event.target.value })
                      }
                      placeholder="https://"
                      value={config.geoip_asn_url}
                    />
                  </Field>
                  <Field label={t("geoip.asnSha", "ASN SHA256")}>
                    <Input
                      onChange={(event) =>
                        patch({ geoip_asn_sha256: event.target.value })
                      }
                      spellCheck={false}
                      value={config.geoip_asn_sha256}
                    />
                  </Field>
                </div>
                <p className="text-muted-foreground text-sm">
                  {t("geoip.cityStatus", "City database")}:{" "}
                  {geoip?.city_ready
                    ? t("geoip.ready", "ready")
                    : t("geoip.missing", "not ready")}
                  {" · "}
                  {t("geoip.asnStatus", "ASN database")}:{" "}
                  {geoip?.asn_ready
                    ? t("geoip.ready", "ready")
                    : t("geoip.missing", "not ready")}
                </p>
                {geoip?.error ? (
                  <p className="text-destructive text-sm">{geoip.error}</p>
                ) : null}
              </CardContent>
            </Card>

            <div className="xl:col-span-2">
              <LogCard
                logs={allLogs}
                onRefresh={() => scan.refetch()}
                running={Boolean(report?.running)}
                scanned={report?.scanned ?? 0}
                serverNames={serverNames}
                startedAt={report?.started_at}
              />
            </div>
          </div>
        </TabsContent>

        {vless.map((server) => {
          const policy = serverPolicy(config, server.id);
          const results = (report?.results ?? []).filter(
            (item) =>
              item.server_ids?.includes(server.id) &&
              !numericDomain(resultKey(item))
          );
          const switches = (report?.switches ?? []).filter(
            (item) => item.server_id === server.id
          );
          const edu = (report?.edu_searches ?? []).find(
            (item) => item.server_id === server.id
          );
          const serverLogs = allLogs.filter(
            (item) => !item.server_id || item.server_id === server.id
          );
          const ranked = orderedResults(
            mergeResults(results),
            policy.result_order ?? []
          );
          const blockedNames = new Set(
            (policy.unreachable_domains ?? []).map((name) =>
              name.trim().toLowerCase()
            )
          );
          const usable = ranked.filter(
            (item) => !blockedNames.has(resultKey(item).toLowerCase())
          );
          return (
            <TabsContent key={server.id} value={`server-${server.id}`}>
              <div className="flex flex-col gap-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-semibold text-lg">{server.name}</h2>
                    <p className="text-muted-foreground text-sm">
                      {formatServerPlace(server)}
                    </p>
                  </div>
                  <Button disabled={scanBusy} onClick={() => runNow(server.id)}>
                    {report?.running || runningID === server.id
                      ? t("scanning", "Scanning…")
                      : t("runThis", "立即扫描")}
                  </Button>
                </div>

                <ResultTable
                  applyingKey={applyingKey}
                  empty={t("results.empty", "No scan yet")}
                  onApply={(item) => {
                    const domain = resultKey(item);
                    applyTarget(server.id, `${server.id}:${domain}`, {
                      server_id: server.id,
                      source: item.source,
                      dial_host: item.dial_host,
                      ip: item.ip,
                      cert_domain: item.cert_domain,
                      port: item.port,
                      sni: domain,
                      addr: domain,
                    });
                  }}
                  onMark={(item) => {
                    const domain = resultKey(item);
                    if (!domain || blockedNames.has(domain.toLowerCase())) {
                      return;
                    }
                    const nextConfig = setUnreachable(domain, true);
                    setDraft(nextConfig);
                    persist(
                      nextConfig,
                      t("unreachable.saved", "已移到无法访问池")
                    ).catch(() => {
                      // persist already reports the failure.
                    });
                  }}
                  onReorder={(from, to) => {
                    if (
                      from === to ||
                      from < 0 ||
                      to < 0 ||
                      from >= usable.length ||
                      to >= usable.length
                    ) {
                      return;
                    }
                    const next = [...usable];
                    const [item] = next.splice(from, 1);
                    if (!item) {
                      return;
                    }
                    next.splice(to, 0, item);
                    const nextConfig = withServer(server.id, {
                      result_order: next.map(resultKey).filter(Boolean),
                    });
                    setDraft(nextConfig);
                    persist(nextConfig).catch(() => {
                      // persist already reports the failure.
                    });
                  }}
                  results={usable}
                  title={t("results.title", "Latest usable targets")}
                  watched={policy.applied?.sni}
                />

                <UnreachablePool
                  domains={policy.unreachable_domains ?? []}
                  onRestore={(domain) => {
                    const nextConfig = setUnreachable(domain, false);
                    setDraft(nextConfig);
                    persist(
                      nextConfig,
                      t("unreachable.restored", "已移回可用目标")
                    ).catch(() => {
                      // persist already reports the failure.
                    });
                  }}
                  results={ranked}
                  watched={policy.applied?.sni}
                />

                <SwitchTable
                  empty={
                    policy.auto_switch
                      ? t("changes.none", "Nothing needed a change")
                      : t(
                          "changes.notApplied",
                          "This server records targets and does not change its protocol until apply is on."
                        )
                  }
                  reasons={reasons}
                  switches={switches}
                  title={t("changes.title", "Switch log")}
                />

                <CustomDomainCard
                  applyingKey={applyingKey}
                  domains={policy.custom_domains ?? []}
                  onAdd={(domain) =>
                    persist(
                      withServer(server.id, {
                        custom_domains: [
                          ...(policy.custom_domains ?? []),
                          domain,
                        ],
                      }),
                      t("domainSaved", "Custom domains saved")
                    )
                  }
                  onApply={(domain) =>
                    applyTarget(server.id, `${server.id}:custom:${domain}`, {
                      server_id: server.id,
                      sni: domain,
                      addr: domain,
                      port: 443,
                    })
                  }
                  onRemove={(domain) =>
                    persist(
                      withServer(server.id, {
                        custom_domains: (policy.custom_domains ?? []).filter(
                          (item) => item.toLowerCase() !== domain.toLowerCase()
                        ),
                      }),
                      t("domainSaved", "Custom domains saved")
                    )
                  }
                />

                <Card>
                  <CardHeader>
                    <CardTitle>
                      {t("server.settings", "Scan settings")}
                    </CardTitle>
                    <CardDescription>
                      {formatServerPlace(server)}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="grid gap-4 md:grid-cols-2">
                    <div className="flex flex-wrap items-center gap-x-8 gap-y-3 md:col-span-2">
                      <Toggle
                        checked={policy.enabled}
                        label={t("server.scan", "Scan this server")}
                        onChange={(enabled) =>
                          patchServer(server.id, { enabled })
                        }
                      />
                      <Toggle
                        checked={policy.auto_switch}
                        label={t("server.apply", "Apply the winning target")}
                        onChange={(auto_switch) =>
                          patchServer(server.id, { auto_switch })
                        }
                      />
                    </div>
                    <Field label={t("switch.margin", "Score margin")}>
                      <Input
                        min={0}
                        onChange={(event) =>
                          patchServer(server.id, {
                            score_margin: Number(event.target.value),
                          })
                        }
                        type="number"
                        value={policy.score_margin}
                      />
                    </Field>
                    <Field label={t("switch.cooldown", "Cooldown, hours")}>
                      <Input
                        min={1}
                        onChange={(event) =>
                          patchServer(server.id, {
                            cooldown_hours: Number(event.target.value),
                          })
                        }
                        type="number"
                        value={policy.cooldown_hours}
                      />
                    </Field>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle>{t("server.edu", "Education search")}</CardTitle>
                    <CardDescription>
                      {edu?.query ||
                        t(
                          "server.eduHint",
                          "Every scan searches the web for education sites in this server's region and tests them. A passing education site is preferred as the SNI."
                        )}
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    {edu?.error ? (
                      <p className="mb-2 text-destructive text-sm">
                        {edu.error}
                      </p>
                    ) : null}
                    {(edu?.domains ?? []).length > 0 ? (
                      <div className="flex flex-wrap gap-2">
                        {edu?.domains.map((domain) => (
                          <Badge key={domain} variant="secondary">
                            {domain}
                          </Badge>
                        ))}
                      </div>
                    ) : (
                      <p className="text-muted-foreground text-sm">
                        {t(
                          "server.eduEmpty",
                          "No education search for this server yet."
                        )}
                      </p>
                    )}
                  </CardContent>
                </Card>

                <CatalogCard
                  entries={(scan.data?.catalog ?? []).filter(
                    (item) =>
                      item.server_ids?.includes(server.id) &&
                      !numericDomain(item.domain)
                  )}
                />

                <LogCard
                  logs={serverLogs}
                  onRefresh={() => scan.refetch()}
                  running={Boolean(report?.running)}
                  scanned={report?.scanned ?? 0}
                  serverNames={serverNames}
                  startedAt={report?.started_at}
                />
              </div>
            </TabsContent>
          );
        })}
      </Tabs>
    </div>
  );
}

function logTextClass(level: string) {
  if (level === "error") {
    return "text-destructive";
  }
  if (level === "warn") {
    return "text-amber-600 dark:text-amber-400";
  }
  return "text-foreground";
}

function LogCard({
  logs,
  running,
  scanned,
  startedAt,
  serverNames,
  onRefresh,
}: {
  logs: RealityScanLog[];
  running: boolean;
  scanned: number;
  startedAt?: string;
  serverNames: Map<number, string>;
  onRefresh: () => void;
}) {
  const { t } = useTranslation("reality-scan");
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <div>
          <CardTitle className="flex items-center gap-2">
            <span>{t("logs.title", "Scan log")}</span>
            {running ? (
              <Badge variant="default">{t("scanning", "Scanning…")}</Badge>
            ) : null}
          </CardTitle>
          <CardDescription>
            {startedAt
              ? `${formatWhen(startedAt)} · ${t("results.scanned", {
                  count: scanned,
                  defaultValue: "{{count}} targets probed",
                })}`
              : t(
                  "logs.description",
                  "Step-by-step details for /24 probing, GeoIP placement, education site search, and rejection reasons."
                )}
          </CardDescription>
        </div>
        <Button onClick={onRefresh} size="sm" variant="outline">
          {t("logs.refresh", "Refresh")}
        </Button>
      </CardHeader>
      <CardContent>
        {logs.length > 0 ? (
          <div className="max-h-96 overflow-y-auto rounded-lg border bg-muted/30 p-3 font-mono text-xs leading-6">
            {logs.map((entry, index) => {
              const serverName = entry.server_id
                ? serverNames.get(entry.server_id)
                : undefined;
              return (
                <div
                  className="flex flex-wrap items-baseline gap-2 border-border/40 border-b py-1 last:border-b-0"
                  key={`${entry.time}-${index}`}
                >
                  <span className="shrink-0 text-muted-foreground">
                    [{entry.time}]
                  </span>
                  {serverName ? (
                    <Badge className="text-[10px]" variant="outline">
                      {serverName}
                    </Badge>
                  ) : null}
                  <span className={logTextClass(entry.level)}>
                    {entry.message}
                  </span>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-muted-foreground text-sm">
            {t(
              "logs.empty",
              "No scan log yet. Start a scan to see detailed steps and filter reasons."
            )}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function CatalogCard({ entries }: { entries: RealityScanCatalogEntry[] }) {
  const { t } = useTranslation("reality-scan");
  const kinds: Record<string, string> = {
    university: t("catalog.kind.university", "University"),
    research: t("catalog.kind.research", "Research"),
    library: t("catalog.kind.library", "Library"),
    government: t("catalog.kind.government", "Government"),
    museum: t("catalog.kind.museum", "Museum"),
    nonprofit: t("catalog.kind.nonprofit", "Nonprofit"),
    business: t("catalog.kind.business", "Local business"),
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("catalog.title", "Candidate library")}</CardTitle>
        <CardDescription>
          {t(
            "catalog.description",
            "Universities, libraries, research labs, government sites, museums, nonprofits, and local businesses found for this server are kept here and retested on later scans. An entry drops out of retesting after four consecutive failures."
          )}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("catalog.kind", "Type")}</TableHead>
              <TableHead>{t("catalog.domain", "Domain")}</TableHead>
              <TableHead>{t("catalog.network", "Network")}</TableHead>
              <TableHead>{t("results.score", "Score")}</TableHead>
              <TableHead>{t("catalog.status", "Status")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {entries.map((item) => (
              <TableRow key={item.domain}>
                <TableCell>
                  <Badge variant="secondary">
                    {kinds[item.kind] ?? item.kind}
                  </Badge>
                </TableCell>
                <TableCell>
                  <div>{item.domain}</div>
                  <div className="text-muted-foreground text-xs">
                    {[item.country, item.region, item.city]
                      .filter(Boolean)
                      .join(" / ") || "—"}
                  </div>
                </TableCell>
                <TableCell>
                  <div>{item.ip || "—"}</div>
                  <div className="text-muted-foreground text-xs">
                    {item.asn ? `AS${item.asn}` : "—"}
                    {item.as_org ? ` ${item.as_org}` : ""}
                  </div>
                </TableCell>
                <TableCell>{item.feasible ? item.score : "—"}</TableCell>
                <TableCell>
                  {item.feasible
                    ? t("catalog.usable", "Usable")
                    : t("catalog.failed", {
                        count: item.consecutive_fails,
                        defaultValue: "Failed {{count}} times",
                      })}
                </TableCell>
              </TableRow>
            ))}
            {entries.length === 0 ? (
              <TableRow>
                <TableCell className="text-muted-foreground" colSpan={5}>
                  {t(
                    "catalog.empty",
                    "No saved candidates for this server yet."
                  )}
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function UnreachablePool({
  domains,
  results,
  watched,
  onRestore,
}: {
  domains: string[];
  results: RealityScanResult[];
  watched?: string;
  onRestore: (domain: string) => void;
}) {
  const { t } = useTranslation("reality-scan");
  const byName = new Map(
    results.map((item) => [resultKey(item).toLowerCase(), item])
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("unreachable.title", "无法访问池")}</CardTitle>
        <CardDescription>
          {t(
            "unreachable.description",
            "本地打开后确认国内打不开的域名放在这里。标记后会从所有服务器的可用目标里移走，也不会被自动切换选中。移回后可以重新排序和应用。"
          )}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("results.target", "目标")}</TableHead>
              <TableHead>{t("results.source", "来源")}</TableHead>
              <TableHead className="text-right">
                {t("results.action", "操作")}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {domains.map((domain) => {
              const item = byName.get(domain.trim().toLowerCase());
              const tags = sourceList(item ?? { source: "" });
              const watching =
                watched?.trim().toLowerCase() === domain.trim().toLowerCase();
              return (
                <TableRow key={domain}>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{domain}</span>
                      <Badge variant="destructive">
                        {t("unreachable.tag", "国内无法访问")}
                      </Badge>
                      {watching ? (
                        <Badge>{t("results.watching", "监控中")}</Badge>
                      ) : null}
                    </div>
                    {item?.ip ? (
                      <div className="text-muted-foreground text-xs">
                        {item.ip}:{item.port}
                      </div>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1">
                      {tags.map((source) => (
                        <Badge key={source} variant="secondary">
                          {t(`source.${source}`, sourceNames[source] ?? source)}
                        </Badge>
                      ))}
                    </div>
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      onClick={() => onRestore(domain)}
                      size="sm"
                      variant="outline"
                    >
                      {t("unreachable.restore", "移回可用")}
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
            {domains.length === 0 ? (
              <TableRow>
                <TableCell className="text-muted-foreground" colSpan={3}>
                  {t("unreachable.empty", "还没有标记为国内无法访问的域名")}
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function ResultTable({
  title,
  results,
  empty,
  watched,
  applyingKey,
  onApply,
  onMark,
  onReorder,
}: {
  title: string;
  results: RealityScanResult[];
  empty: string;
  watched?: string;
  applyingKey: string | null;
  onApply: (item: RealityScanResult) => void;
  onMark: (item: RealityScanResult) => void;
  onReorder: (from: number, to: number) => void;
}) {
  const { t } = useTranslation("reality-scan");
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);

  function finishDrag() {
    setDragIndex(null);
    setOverIndex(null);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>
          {t(
            "results.description",
            "Drag a row by the handle to save this server's order. If the applied target goes down, the monitor switches to the first name in that order that is still reachable and emails the administrators."
          )}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-16">
                {t("results.order", "Order")}
              </TableHead>
              <TableHead>{t("results.score", "Score")}</TableHead>
              <TableHead>{t("results.target", "Target")}</TableHead>
              <TableHead>{t("results.certificate", "Certificate")}</TableHead>
              <TableHead>{t("results.latency", "Latency")}</TableHead>
              <TableHead>{t("results.source", "Source")}</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {results.map((item, index) => {
              const name = resultKey(item);
              const tags = sourceList(item);
              const key = name || `${item.dial_host}-${item.port}`;
              const watching =
                watched && name.toLowerCase() === watched.toLowerCase();
              return (
                <TableRow
                  className={overIndex === index ? "bg-muted/60" : undefined}
                  key={key}
                  onDragEnd={finishDrag}
                  onDragOver={(event) => {
                    event.preventDefault();
                    if (dragIndex !== null && dragIndex !== index) {
                      setOverIndex(index);
                    }
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    const raw = event.dataTransfer.getData("text/plain");
                    const from = Number(raw);
                    if (raw !== "" && Number.isInteger(from)) {
                      onReorder(from, index);
                    }
                    finishDrag();
                  }}
                >
                  <TableCell>
                    <div className="flex items-center gap-1">
                      <button
                        aria-label={t("results.drag", "Drag to reorder")}
                        className="cursor-grab rounded p-1 text-muted-foreground active:cursor-grabbing"
                        draggable
                        onDragStart={(event) => {
                          event.dataTransfer.effectAllowed = "move";
                          event.dataTransfer.setData(
                            "text/plain",
                            String(index)
                          );
                          setDragIndex(index);
                        }}
                        type="button"
                      >
                        <GripVertical className="size-4" />
                      </button>
                      <span className="w-4 text-muted-foreground text-xs">
                        {index + 1}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell className="font-medium">{item.score}</TableCell>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <span>{name || item.dial_host}</span>
                      {watching ? (
                        <Badge>{t("results.watching", "监控中")}</Badge>
                      ) : null}
                    </div>
                    <div className="text-muted-foreground text-xs">
                      {item.ip || item.dial_host}:{item.port} · {item.tls} ·{" "}
                      {item.alpn}
                    </div>
                  </TableCell>
                  <TableCell>
                    <div>{item.cert_issuer || "—"}</div>
                    <div className="text-muted-foreground text-xs">
                      {item.cert_bytes ?? 0} B
                    </div>
                  </TableCell>
                  <TableCell>{item.latency_ms ?? "—"} ms</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1">
                      {tags.map((source) => (
                        <Badge key={source} variant="secondary">
                          {t(`source.${source}`, sourceNames[source] ?? source)}
                        </Badge>
                      ))}
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        disabled={applyingKey !== null}
                        onClick={() => onApply(item)}
                        size="sm"
                      >
                        {applyingKey?.endsWith(`:${name}`)
                          ? t("results.applying", "应用中…")
                          : t("results.apply", "应用")}
                      </Button>
                      <Button
                        onClick={() => onMark(item)}
                        size="sm"
                        variant="outline"
                      >
                        {t("unreachable.mark", "国内无法访问")}
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
            {results.length === 0 ? (
              <TableRow>
                <TableCell className="text-muted-foreground" colSpan={7}>
                  {empty}
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function CustomDomainCard({
  domains,
  applyingKey,
  onAdd,
  onRemove,
  onApply,
}: {
  domains: string[];
  applyingKey: string | null;
  onAdd: (domain: string) => void;
  onRemove: (domain: string) => void;
  onApply: (domain: string) => void;
}) {
  const { t } = useTranslation("reality-scan");
  const [value, setValue] = useState("");

  function add() {
    const domain = value.trim().toLowerCase();
    if (!domainPattern.test(domain)) {
      toast.error(t("domainInvalid", "Enter a full domain"));
      return;
    }
    if (domains.some((item) => item.toLowerCase() === domain)) {
      setValue("");
      return;
    }
    setValue("");
    onAdd(domain);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("custom.title", "Custom domains")}</CardTitle>
        <CardDescription>
          {t(
            "custom.description",
            "Add a domain and apply it to this server. SNI and the Reality destination both become that domain, on port 443."
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-2">
          <Input
            className="max-w-sm"
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                add();
              }
            }}
            placeholder={t("custom.placeholder", "e.g. math.example.edu")}
            value={value}
          />
          <Button onClick={add} type="button" variant="outline">
            {t("custom.add", "添加")}
          </Button>
        </div>
        {domains.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {t("custom.empty", "No custom domains yet.")}
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {domains.map((domain) => (
              <div
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2"
                key={domain}
              >
                <span className="font-medium text-sm">{domain}</span>
                <div className="flex gap-2">
                  <Button
                    disabled={applyingKey !== null}
                    onClick={() => onApply(domain)}
                    size="sm"
                  >
                    {applyingKey?.endsWith(`:custom:${domain}`)
                      ? t("results.applying", "应用中…")
                      : t("results.apply", "应用")}
                  </Button>
                  <Button
                    onClick={() => onRemove(domain)}
                    size="sm"
                    variant="outline"
                  >
                    {t("custom.remove", "删除")}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function SwitchTable({
  title,
  switches,
  reasons,
  empty,
}: {
  title: string;
  switches: RealityScanSwitch[];
  reasons: Record<string, string>;
  empty: string;
}) {
  const { t } = useTranslation("reality-scan");
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("changes.protocol", "Protocol")}</TableHead>
              <TableHead>{t("changes.from", "From")}</TableHead>
              <TableHead>{t("changes.to", "To")}</TableHead>
              <TableHead>{t("changes.reason", "Result")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {switches.map((item) => (
              <TableRow
                key={`${item.protocol}-${item.reason}-${item.from_addr}`}
              >
                <TableCell>{item.protocol}</TableCell>
                <TableCell>
                  {item.from_sni || "—"}
                  <div className="text-muted-foreground text-xs">
                    {item.from_addr}
                  </div>
                </TableCell>
                <TableCell>
                  {item.to_sni || "—"}
                  <div className="text-muted-foreground text-xs">
                    {item.to_addr
                      ? `${item.to_addr}:${item.to_port ?? ""}`
                      : ""}
                  </div>
                </TableCell>
                <TableCell>{reasons[item.reason] ?? item.reason}</TableCell>
              </TableRow>
            ))}
            {switches.length === 0 ? (
              <TableRow>
                <TableCell className="text-muted-foreground" colSpan={4}>
                  {empty}
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-xl">{value}</CardTitle>
      </CardHeader>
    </Card>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <Label>{label}</Label>
      {children}
    </div>
  );
}

function Toggle({
  checked,
  label,
  onChange,
}: {
  checked: boolean;
  label: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="inline-flex w-fit items-center gap-2">
      <Label>{label}</Label>
      <Switch checked={checked} onCheckedChange={onChange} />
    </div>
  );
}
