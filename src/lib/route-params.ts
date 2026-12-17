"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

export interface RouteParams {
  steamId?: string;
  appid?: number;
  /** Query string without "?". */
  query: string;
}

/** Params of /u/<steamId>, /u/<steamId>/app/<appid> and /app/<appid> (null = not a valid URL). */
export function parseRoute(pathname: string, search = ""): RouteParams | null {
  const query = search.replace(/^\?/, "");
  let m = /^\/u\/(\d{17})\/?$/.exec(pathname);
  if (m) return { steamId: m[1], query };
  m = /^\/u\/(\d{17})\/app\/(\d+)\/?$/.exec(pathname);
  if (m) return { steamId: m[1], appid: Number(m[2]), query };
  m = /^\/app\/(\d+)\/?$/.exec(pathname);
  if (m) return { appid: Number(m[1]), query };
  return null;
}

/**
 * Route params read from the browser URL after mount: the static pages are shared by every id (the CDN serves
 * /u.html for /u/<id>), so params can't come from the build. undefined until mounted.
 */
export function useRouteParams(): RouteParams | null | undefined {
  const pathname = usePathname();
  const [params, setParams] = useState<RouteParams | null | undefined>(undefined);
  useEffect(() => {
    setParams(parseRoute(window.location.pathname, window.location.search));
  }, [pathname]);
  return params;
}
