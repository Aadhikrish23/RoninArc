import AuthShell from "../../features/auth/components/AuthShell";
import { PageSkeleton } from "../../shared/components/Skeletons";
import { Navigate, Route, Routes } from "../../shared/runtime/router";
import type { JSX } from "react";

import Login from "../../features/auth/pages/Login";
import Signup from "../../features/auth/pages/Signup";

import ProtectedLayout from "../layouts/ProtectedLayout";

import NotFound from "./NotFound";
import { signedInRoutes } from "./signedInRoutes";

import { useAuth } from "../../features/auth/context/AuthContext";
import EpicOAuthCallback from "../../features/providers/epic/pages/EpicOAuthCallback";

function RequireAuth({ children }: { children: JSX.Element }) {
  const { isAuthenticated, isLoading } = useAuth();

  if (isLoading) return <PageSkeleton />;

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  return children;
}

export default function AppRouter() {
  return (
    <Routes>
      <Route element={<AuthShell />}>
        <Route path="/login" element={<Login />} />
        <Route path="/signup" element={<Signup />} />
      </Route>

      <Route
        element={
          <RequireAuth>
            <ProtectedLayout />
          </RequireAuth>
        }
      >
        {signedInRoutes}
        <Route path="/providers/epic/callback" element={<EpicOAuthCallback />} />
      </Route>
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
