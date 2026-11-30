import request from "@workspace/ui/lib/request";

const prefix = import.meta.env.VITE_API_PREFIX || "";

export interface RealityScanConfig {
  enabled: boolean;
  daily_time: string;
  port: number;
  radius: number;
  scan_server_neighbors: boolean;
  seeds: string[];
  candidates: string[];
  auto_switch: boolean;
  score_margin: number;
  cooldown_hours: number;
  server_ids: number[];
  servers: RealityScanServerConfig[];
  threads: number;
  timeout_seconds: number;
  max_cert_bytes: number;
  monitor_interval_minutes: number;
  monitor_jitter_seconds: number;
  geoip_download: boolean;
  geoip_city_url: string;
  geoip_city_sha256: string;
  geoip_asn_url: string;
  geoip_asn_sha256: string;
  ssh_user: string;
  ssh_port: number;
  ssh_private_key?: string;
  ssh_key_set?: boolean;
}

export interface RealityScanGeoStatus {
  city_ready: boolean;
  asn_ready: boolean;
  path?: string;
  asn_path?: string;
  error?: string;
}

export interface RealityScanServerSummary {
  id: number;
  name: string;
  address: string;
  country?: string;
  city?: string;
}

export interface RealityScanApplied {
  sni: string;
  addr: string;
  port: number;
  applied_at: string;
  last_status?: string;
  alert_key?: string;
}

export interface RealityScanServerConfig {
  server_id: number;
  enabled: boolean;
  auto_switch: boolean;
  score_margin: number;
  cooldown_hours: number;
  result_order: string[];
  custom_domains: string[];
  unreachable_domains: string[];
  applied?: RealityScanApplied;
}

export interface RealityScanApplyRequest {
  server_id: number;
  sni?: string;
  addr?: string;
  port?: number;
  source?: string;
  dial_host?: string;
  ip?: string;
  cert_domain?: string;
}

export interface RealityScanResult {
  ip: string;
  origin: string;
  dial_host: string;
  source: string;
  sources?: string[];
  port: number;
  tls?: string;
  alpn?: string;
  curve?: string;
  cert_domain?: string;
  cert_issuer?: string;
  cert_bytes?: number;
  latency_ms?: number;
  feasible: boolean;
  score: number;
  error?: string;
  server_ids?: number[];
}

export interface RealityScanSwitch {
  server_id: number;
  server_name: string;
  protocol: string;
  from_sni: string;
  from_addr: string;
  to_sni?: string;
  to_addr?: string;
  to_port?: number;
  score?: number;
  reason: string;
}

export interface RealityScanLog {
  time: string;
  level: string;
  server_id?: number;
  message: string;
}

export interface RealityScanReport {
  running: boolean;
  started_at?: string;
  finished_at?: string;
  last_completed?: string;
  last_attempt?: string;
  error?: string;
  scanned: number;
  feasible: number;
  truncated: boolean;
  applied: boolean;
  results: RealityScanResult[];
  switches: RealityScanSwitch[];
  edu_searches: RealityScanEduSearch[];
  logs?: RealityScanLog[];
}

export interface RealityScanEduSearch {
  server_id: number;
  query?: string;
  domains: string[];
  error?: string;
}

export interface RealityScanCatalogEntry {
  domain: string;
  kind: string;
  source: string;
  ip?: string;
  asn?: number;
  as_org?: string;
  country?: string;
  region?: string;
  city?: string;
  tls?: string;
  alpn?: string;
  cert_domain?: string;
  cert_issuer?: string;
  cert_bytes?: number;
  latency_ms?: number;
  feasible: boolean;
  score?: number;
  error?: string;
  first_seen: string;
  last_probed?: string;
  consecutive_fails: number;
  server_ids?: number[];
}

export interface RealityScanView {
  config: RealityScanConfig;
  report: RealityScanReport;
  catalog?: RealityScanCatalogEntry[];
  geoip?: RealityScanGeoStatus;
  servers?: RealityScanServerSummary[];
}

export async function getRealityScan() {
  const { data } = await request.get<{ data: RealityScanView }>(
    `${prefix}/v1/admin/reality-scan/`
  );
  return data.data;
}

export async function updateRealityScan(config: RealityScanConfig) {
  const { data } = await request.put<{ data: RealityScanView }>(
    `${prefix}/v1/admin/reality-scan/`,
    config
  );
  return data.data;
}

export async function runRealityScan(serverId?: number) {
  const { data } = await request.post<{ data: RealityScanView }>(
    `${prefix}/v1/admin/reality-scan/run`,
    serverId ? { server_id: serverId } : {}
  );
  return data.data;
}

export async function applyRealityTarget(body: RealityScanApplyRequest) {
  const { data } = await request.post<{ data: RealityScanView }>(
    `${prefix}/v1/admin/reality-scan/apply`,
    body
  );
  return data.data;
}
