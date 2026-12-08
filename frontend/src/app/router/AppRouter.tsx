import AuthShell from "../../features/auth/components/AuthShell";
import { PageSkeleton } from "../../shared/components/Skeletons";
import { Navigate, Route, Routes } from "react-router-dom";
import type { JSX } from "react";

import Login from "../../features/auth/pages/Login";
import Signup from "../../features/auth/pages/Signup";

import LibraryPage from "../../features/library/pages/LibraryPage";
import BrowsePage from "../../features/library/pages/BrowsePage";
import DashboardPage from "../../features/dashboard/pages/Dashboard";
import SettingsPage from "../../features/settings/pages/SettingsPage";
import AIPage from "../../features/ai/pages/AIPage";
import ProtectedLayout from "../layouts/ProtectedLayout";

import NotFound from "./NotFound";

import { useAuth } from "../../features/auth/context/AuthContext";
import GameDetailsPage from "../../features/library/pages/GameDetailsPage";
import EpicOAuthCallback from "../../features/providers/epic/pages/EpicOAuthCallback";
import CollectionDetailsPage from "../../features/collections/pages/CollectionDetailsPage";
import HallHome from "../../features/hall/HallHome";
import RecommendationsPage from "../../features/recommendations/pages/RecommendationsPage";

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
        <Route path="/" element={<HallHome />} />
        <Route path="/library" element={<LibraryPage />} />
        <Route path="/library/browse" element={<BrowsePage />} />

        <Route path="/dashboard" element={<DashboardPage />} />

        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/ai" element={<AIPage />} />
        <Route path="/recommendations" element={<RecommendationsPage />} />
        <Route
          path="/providers/epic/callback"
          element={<EpicOAuthCallback />}
        />
        <Route path="/library/game/:igdbId" element={<GameDetailsPage />} />
        <Route
          path="/collections/:collectionId"
          element={<CollectionDetailsPage />}
        />
      </Route>
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
