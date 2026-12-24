import { execFile } from "node:child_process";
import { get } from "node:https";
import { Readable } from "node:stream";
import { promisify } from "node:util";
import { HttpsProxyAgent } from "https-proxy-agent";
import { SocksProxyAgent } from "socks-proxy-agent";
import { updateNetworkSchema, type UpdateNetwork } from "@superpm/shared";

export type Route = { label: string; proxy?: string };
const direct = { label: "直连" };
export class TransferError extends Error {
  constructor(
    message: string,
    readonly retry = true,
    readonly status?: number,
  ) {
    super(message);
  }
}
export function transportError(err: unknown) {
  if (err instanceof TransferError) return err;
  const code = (err as NodeJS.ErrnoException)?.code;
  const name = (err as Error)?.name;
  if (name === "TimeoutError" || name === "AbortError" || code === "ETIMEDOUT")
    return new TransferError("连接超时，请切换线路或使用本地更新");
  if (code === "ENOTFOUND" || code === "EAI_AGAIN")
    return new TransferError("域名解析失败，请检查 DNS 或代理");
  if (code === "ECONNREFUSED")
    return new TransferError("连接被拒绝，请检查代理端口和服务状态");
  if (
    code?.includes("CERT") ||
    code?.includes("TLS") ||
    code?.includes("ISSUER")
  )
    return new TransferError("证书验证失败，请检查系统时间和网络证书");
  if (code === "ENOSPC" || code === "EPERM" || code === "EACCES")
    return new TransferError("无法写入更新包，请检查磁盘空间和目录权限", false);
  return new TransferError("连接失败或传输中断，请检查代理或改用本地更新");
}

async function windowsProxy() {
  if (process.platform !== "win32") return "";
  try {
    const { stdout } = await promisify(execFile)(
      "reg.exe",
      [
        "query",
        "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
      ],
      { windowsHide: true, timeout: 2500 },
    );
    if (!/ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(stdout)) return "";
    const setting =
      stdout.match(/ProxyServer\s+REG_SZ\s+([^\r\n]+)/i)?.[1].trim() ?? "";
    if (!setting.includes("=")) return setting;
    const map = new URLSearchParams(setting.replaceAll(";", "&"));
    return (
      map.get("https") ||
      map.get("http") ||
      (map.get("socks") ? "socks5h://" + map.get("socks") : "")
    );
  } catch {
    return "";
  }
}
export async function updateRoutes(config: UpdateNetwork): Promise<Route[]> {
  if (config.mode === "direct") return [direct];
  if (config.mode === "manual")
    return [{ label: "手动代理", proxy: config.proxy }];
  const env = process.env;
  const routes: Route[] = [];
  for (const [label, value] of [
    ["系统代理", await windowsProxy()],
    [
      "环境代理",
      env.HTTPS_PROXY ||
        env.https_proxy ||
        env.ALL_PROXY ||
        env.all_proxy ||
        env.HTTP_PROXY ||
        env.http_proxy,
    ],
  ]) {
    if (!value) continue;
    const proxy = value.includes("://") ? value : "http://" + value;
    if (
      updateNetworkSchema.safeParse({ mode: "manual", proxy }).success &&
      !routes.some((r) => r.proxy === proxy)
    )
      routes.push({ label: label!, proxy });
  }
  return [...routes, direct];
}

// Use an explicit per-request agent. Never change global proxy settings or
// follow a redirect until the update service has checked the destination.
export function fetchUpdate(
  url: string,
  init: RequestInit,
  route: Route,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const p = route.proxy ? new URL(route.proxy).href : undefined;
    const agent = !p
      ? false
      : p.startsWith("socks")
        ? new SocksProxyAgent(p.replace(/^socks5:/, "socks5h:"), {
            timeout: 15000,
          })
        : new HttpsProxyAgent(p, { negotiate: false, timeout: 15000 });
    const req = get(
      url,
      {
        agent,
        headers: {
          ...Object.fromEntries(new Headers(init.headers)),
          "accept-encoding": "identity",
        },
        signal: init.signal ?? undefined,
      },
      (res) => {
        clearTimeout(connectTimer);
        const status = res.statusCode ?? 500;
        const headers = new Headers();
        for (const key of ["location", "content-range", "content-length"]) {
          const v = res.headers[key];
          if (typeof v === "string") headers.set(key, v);
        }
        if (status !== 200 && status !== 206) {
          res.destroy();
          resolve(new Response(null, { status, headers }));
          return;
        }
        resolve(
          new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, {
            status,
            headers,
          }),
        );
      },
    );
    const timeout = () =>
      req.destroy(new TransferError("线路响应超时，请检查连接"));
    const connectTimer = setTimeout(timeout, 20000);
    connectTimer.unref();
    req.setTimeout(30000, timeout);
    req.once("close", () => clearTimeout(connectTimer));
    req.once("error", (err) => {
      clearTimeout(connectTimer);
      reject(err);
    });
  });
}
