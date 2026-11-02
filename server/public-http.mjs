import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

function blockedIpv4(parts) {
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

export function blockedIpAddress(address) {
  const ip = String(address)
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (isIP(ip) === 4) return blockedIpv4(ip.split(".").map(Number));
  if (isIP(ip) !== 6) return true;
  // Expand IPv6, including mapped dotted quads, before checking its address class.
  let value = ip;
  const dotted = value.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const bytes = dotted[1].split(".").map(Number);
    value =
      value.slice(0, -dotted[1].length) +
      ((bytes[0] << 8) | bytes[1]).toString(16) +
      ":" +
      ((bytes[2] << 8) | bytes[3]).toString(16);
  }
  const halves = value.split("::");
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves[1] ? halves[1].split(":") : [];
  const groups = (
    halves.length === 2
      ? [...left, ...Array(8 - left.length - right.length).fill("0"), ...right]
      : left
  ).map((part) => parseInt(part, 16));
  if (groups.slice(0, 5).every((part) => part === 0) && groups[5] === 0xffff) {
    return blockedIpv4([
      groups[6] >> 8,
      groups[6] & 255,
      groups[7] >> 8,
      groups[7] & 255,
    ]);
  }
  // Only globally routable unicast; exclude transition, documentation and special ranges.
  return (
    (groups[0] & 0xe000) !== 0x2000 ||
    groups[0] === 0x2002 ||
    (groups[0] === 0x2001 && (groups[1] < 0x200 || groups[1] === 0xdb8))
  );
}

async function resolvePublicUrl(value, label, resolver) {
  const url = new URL(String(value).trim());
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  ) {
    throw new Error(`${label}仅支持不含用户名或密码的 HTTP / HTTPS 地址`);
  }
  const host = url.hostname
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
    .toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local")
  ) {
    throw new Error(`${label}不允许指向本机或局域网`);
  }
  const addresses = isIP(host)
    ? [{ address: host, family: isIP(host) }]
    : await resolver(host, { all: true, verbatim: true });
  if (
    !addresses.length ||
    addresses.some(({ address }) => blockedIpAddress(address))
  ) {
    throw new Error(`${label}不允许指向本机、私有网络或链路本地地址`);
  }
  return { url, addresses };
}

export async function validatePublicHttpUrl(
  value,
  label = "地址",
  resolver = lookup,
) {
  return (await resolvePublicUrl(value, label, resolver)).url;
}

// Keep the original Host / TLS SNI, but connect only to the DNS addresses we checked.
export async function fetchPublicHttp(
  value,
  options = {},
  transport = { lookup, httpRequest, httpsRequest },
) {
  let current = String(value);
  let method = options.method || "GET";
  const headers = new Headers(options.headers);
  headers.set("accept-encoding", "identity");
  let body;
  if (options.body != null) {
    const serialized = new Request(current, {
      method,
      headers,
      body: options.body,
    });
    body = Buffer.from(await serialized.arrayBuffer());
    for (const [key, val] of serialized.headers) headers.set(key, val);
    headers.set("content-length", String(body.length));
  }
  const signal = options.signal || AbortSignal.timeout(30_000);
  for (let count = 0; count <= 5; count++) {
    signal.throwIfAborted();
    const { url, addresses } = await resolvePublicUrl(
      current,
      "接口地址",
      transport.lookup,
    );
    signal.throwIfAborted();
    const response = await new Promise((resolve, reject) => {
      const req = (
        url.protocol === "https:"
          ? transport.httpsRequest
          : transport.httpRequest
      )(
        url,
        {
          method,
          signal,
          headers: Object.fromEntries(headers),
          lookup(_hostname, opts, callback) {
            const candidates = addresses.filter(
              (item) => !opts.family || item.family === opts.family,
            );
            const selected = candidates.length ? candidates : addresses;
            if (opts.all) callback(null, selected);
            else callback(null, selected[0].address, selected[0].family);
          },
        },
        (incoming) => {
          if (incoming.statusCode < 200 || incoming.statusCode > 599) {
            incoming.destroy();
            reject(new Error("接口返回了无效的 HTTP 状态"));
            return;
          }
          const resultHeaders = new Headers();
          for (const [key, val] of Object.entries(incoming.headers)) {
            if (Array.isArray(val))
              val.forEach((item) => resultHeaders.append(key, item));
            else if (val != null) resultHeaders.set(key, val);
          }
          let stream = incoming;
          const encoding = resultHeaders.get("content-encoding");
          const decoder =
            encoding === "gzip"
              ? createGunzip()
              : encoding === "br"
                ? createBrotliDecompress()
                : encoding === "deflate"
                  ? createInflate()
                  : null;
          if (decoder) {
            incoming.on("error", (error) => decoder.destroy(error));
            decoder.on("close", () => incoming.destroy());
            stream = incoming.pipe(decoder);
            resultHeaders.delete("content-encoding");
            resultHeaders.delete("content-length");
          }
          const status = incoming.statusCode || 502;
          const empty = method === "HEAD" || [204, 205, 304].includes(status);
          if (empty) incoming.resume();
          const response = new Response(empty ? null : Readable.toWeb(stream), {
            status,
            headers: resultHeaders,
          });
          Object.defineProperty(response, "url", { value: url.toString() });
          resolve(response);
        },
      );
      req.on("error", reject);
      req.end(body);
    });
    if (
      options.redirect === "manual" ||
      ![301, 302, 303, 307, 308].includes(response.status)
    ) {
      return response;
    }
    const location = response.headers.get("location");
    if (!location) return response;
    await response.body?.cancel();
    if (count === 5) throw new Error("接口重定向次数超过 5 次");
    const next = new URL(location, current);
    if (next.origin !== new URL(current).origin) {
      headers.delete("authorization");
      headers.delete("cookie");
    }
    if (
      response.status === 303 ||
      ((response.status === 301 || response.status === 302) &&
        method === "POST")
    ) {
      method = "GET";
      body = undefined;
      headers.delete("content-length");
      headers.delete("content-type");
    }
    current = next.toString();
  }
  throw new Error("接口请求失败");
}

export async function readResponseBytes(response, maxBytes, label = "响应") {
  if (Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel();
    throw new Error(`${label}过大`);
  }
  if (!response.body) return Buffer.alloc(0);
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.length;
    if (total > maxBytes) throw new Error(`${label}过大`);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks, total);
}
