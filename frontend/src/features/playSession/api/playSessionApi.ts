import api from "../../../shared/api/axiosInstance";

const startSession = async (
  gameId: string
) => {
  const response =
    await api.post(
      `/play-session/start/${gameId}`
    );

  return response.data.Data;
};

/** endedAt: when the game was last seen running; the server uses now when it's missing. */
const endSession = async (
  gameId: string,
  endedAt?: string
) => {
  const response =
    await api.post(
      `/play-session/end/${gameId}`,
      endedAt ? { endedAt } : undefined
    );

  return response.data.Data;
};

const getRecentSessions =
  async () => {
    const response =
      await api.get(
        "/play-session/recent"
      );

    return response.data.Data;
  };

const getPlaytimeStats =
  async () => {
    const response =
      await api.get(
        "/play-session/stats"
      );

    return response.data.Data;
  };

const getGamePlaytime = async (gameId: string) => {
  const response = await api.get(`/play-session/game/${gameId}`);
  return response.data.Data;
};

/** Earlier play dated by hand: `when` is "2023-12-25", "2023-12" or "2023". */
const addPastPlay = async (gameId: string, minutes: number, when: string) => {
  const response = await api.post(`/play-session/past/${gameId}`, { minutes, when });
  return response.data.Data;
};

const getPastPlay = async (gameId: string) => {
  const response = await api.get(`/play-session/past/${gameId}`);
  return response.data.Data;
};

const deletePastPlay = async (gameId: string, sessionId: string) => {
  await api.delete(`/play-session/past/${gameId}/${sessionId}`);
};

export default {
  addPastPlay,
  getPastPlay,
  deletePastPlay,
  startSession,
  endSession,
  getRecentSessions,
  getPlaytimeStats,
  getGamePlaytime,
};