import { useCallback, useEffect, useState } from "react";

import activityApi from "../api/activityApi";
import { useRemoteChange } from "../../../shared/sync/useRemoteChange";

import type { Activity } from "../types/activity";

export function useActivity() {
  const [activities, setActivities] =
    useState<Activity[]>([]);

  const [loading, setLoading] =
    useState(true);

  const load = useCallback(async () => {
    try {
      const data =
        await activityApi.getActivities();

      setActivities(data);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load().catch(() => undefined);
  }, [load]);

  // What was played on another device shows up without reopening the page.
  useRemoteChange(() => void load().catch(() => undefined));

  return {
    activities,
    loading,
  };
}
