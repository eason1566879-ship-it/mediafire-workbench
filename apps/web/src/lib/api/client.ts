/*
 * 全站统一 API 客户端（公共层）。
 * 所有页面只通过它访问 /api；统一解析 { error, message, details? } 错误信封并抛出 ApiError。
 * 禁止各页面自行写 fetch 拼接或绕过错误处理。
 */

export class ApiError extends Error {
  code: string;
  status: number;
  details?: unknown;

  constructor(code: string, message: string, status: number, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path.startsWith('/api/')?path:`/api${path}`, {
      method,
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw new ApiError("NETWORK", "无法连接本地服务，请确认服务已启动", 0);
  }

  const contentType = res.headers.get("content-type") ?? "";
  if (!res.ok) {
    if (contentType.includes("application/json")) {
      const data = (await res.json()) as {
        error?: string;
        message?: string;
        details?: unknown;
      };
      throw new ApiError(
        data.error ?? "INTERNAL",
        data.message ?? "请求失败",
        res.status,
        data.details,
      );
    }
    throw new ApiError("INTERNAL", `请求失败（${res.status}）`, res.status);
  }

  if (contentType.includes("application/json")) {
    return (await res.json()) as T;
  }
  return undefined as T;
}

export const api = {
  get: <T>(path: string) => request<T>("GET", path),
  post: <T>(path: string, body?: unknown) => request<T>("POST", path, body),
  put: <T>(path: string, body?: unknown) => request<T>("PUT", path, body),
  del: <T>(path: string) => request<T>("DELETE", path),
};

/**
 * 提交并下载二进制文件（如导出 Excel）。返回 Blob，由调用方触发下载。
 */
export async function postForBlob(path: string, body?: unknown): Promise<Blob> {
  const res = await fetch(path.startsWith('/api/')?path:`/api${path}`, {
    method: "POST",
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new ApiError(
      data?.error ?? "INTERNAL",
      data?.message ?? "导出失败",
      res.status,
    );
  }
  return res.blob();
}
