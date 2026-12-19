import { Route } from "../../shared/runtime/router";

import LibraryPage from "../../features/library/pages/LibraryPage";
import BrowsePage from "../../features/library/pages/BrowsePage";
import GameDetailsPage from "../../features/library/pages/GameDetailsPage";
import DashboardPage from "../../features/dashboard/pages/Dashboard";
import SettingsPage from "../../features/settings/pages/SettingsPage";
import AIPage from "../../features/ai/pages/AIPage";
import CollectionDetailsPage from "../../features/collections/pages/CollectionDetailsPage";
import HallHome from "../../features/hall/HallHome";
import RecommendationsPage from "../../features/recommendations/pages/RecommendationsPage";

/** The screens behind the sign-in: what both entry points show. */
export const signedInRoutes = (
  <>
    <Route path="/" element={<HallHome />} />
    <Route path="/library" element={<LibraryPage />} />
    <Route path="/library/browse" element={<BrowsePage />} />
    <Route path="/dashboard" element={<DashboardPage />} />
    <Route path="/settings" element={<SettingsPage />} />
    <Route path="/ai" element={<AIPage />} />
    <Route path="/recommendations" element={<RecommendationsPage />} />
    <Route path="/library/game/:igdbId" element={<GameDetailsPage />} />
    <Route path="/collections/:collectionId" element={<CollectionDetailsPage />} />
  </>
);
