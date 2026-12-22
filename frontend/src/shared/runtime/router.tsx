/* eslint-disable react-refresh/only-export-components */
/**
 * The router the screens use: react-router's, with every path written without the mount point (`host.basePath`).
 * `navigate("/library")` and `useLocation().pathname` mean the same whether the app owns the window or sits under a prefix.
 */
import { forwardRef, useCallback, useMemo } from "react";
import {
  Link as RouterLink,
  Navigate as RouterNavigate,
  useLocation as useRouterLocation,
  useNavigate as useRouterNavigate,
  type LinkProps,
  type Location,
  type NavigateOptions,
  type NavigateProps,
  type To,
} from "react-router-dom";

import { host } from "./host";

export { Outlet, Route, Routes, useNavigationType, useParams, useSearchParams } from "react-router-dom";

const mountPath = (path: string) => {
  if (!host.basePath || !path.startsWith("/")) return path;
  return path === "/" ? host.basePath : `${host.basePath}${path}`;
};

const mount = (to: To): To => (typeof to === "string" ? mountPath(to) : { ...to, pathname: to.pathname && mountPath(to.pathname) });

export function useNavigate() {
  const navigate = useRouterNavigate();
  return useCallback(
    (to: To | number, options?: NavigateOptions) => (typeof to === "number" ? navigate(to) : navigate(mount(to), options)),
    [navigate],
  );
}

export function useLocation(): Location {
  const location = useRouterLocation();
  return useMemo(
    () => (host.basePath ? { ...location, pathname: location.pathname.slice(host.basePath.length) || "/" } : location),
    [location],
  );
}

export const Link = forwardRef<HTMLAnchorElement, LinkProps>(function Link({ to, ...rest }, ref) {
  return <RouterLink ref={ref} to={mount(to)} {...rest} />;
});

export function Navigate({ to, ...rest }: NavigateProps) {
  return <RouterNavigate to={mount(to)} {...rest} />;
}
