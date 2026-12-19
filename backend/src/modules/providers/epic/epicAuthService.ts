import AppError from "../../../shared/errors/AppError";
import { profiles } from "../../profile/profileStore";
import epicApiService from "./epicApiService";
import { db } from "../../../db/client";

const getStatus = async (userId: string) => {
  const { epic } = await profiles().readProviders(userId);
  const count = epic
    ? await db().epicOwnership.count({ where: { userId, provider: "epic" } })
    : 0;

  return {
    connected: !!epic,

    displayName: epic?.displayName || null,

    connectedAt: epic?.connectedAt || null,

    importedGames: count,

    lastSync: epic?.lastSyncAt || null,
  };
};

const connect = async (
  userId: string,
  provider: {
    epicAccountId: string;
    displayName: string;
    refreshToken: string;
    accessToken?: string;
    accessTokenExpiresAt?: Date;
  },
) => {
  await profiles().setProvider(userId, "epic", {
    ...provider,
    connectedAt: new Date(),
  });

  return (await profiles().readProviders(userId)).epic;
};

const disconnect = async (userId: string) => {
  await profiles().clearProvider(userId, "epic");
};

const verifyConnection = async (userId: string) => {
  const { epic } = await profiles().readProviders(userId);

  if (!epic) {
    return {
      connected: false,
    };
  }

  return {
    connected: true,
    displayName: epic.displayName,
    epicAccountId: epic.epicAccountId,
  };
};

const verifyEpicToken = async (userId: string) => {
  const { epic } = await profiles().readProviders(userId);

  if (!epic?.accessToken) {
    throw new Error("No Epic token found");
  }

  const profile = await epicApiService.verifyToken(
    epic.accessToken,
  );

  return profile;
};

const getLoginUrl = () => {
  const clientId = "34a02cf8f4414e29b15921876da36f9a";

  const redirectUrl = `https://www.epicgames.com/id/api/redirect?clientId=${clientId}&responseType=code`;

  return (
    "https://www.epicgames.com/id/login?redirectUrl=" +
    encodeURIComponent(redirectUrl)
  );
};
const getValidAccessToken = async (userId: string) => {
  const { epic } = await profiles().readProviders(userId);

  if (!epic) {
    throw new AppError("Epic account is not connected. Please reconnect.", 400);
  }

  const expired =
    !epic.accessTokenExpiresAt || epic.accessTokenExpiresAt < new Date();

  if (!expired && epic.accessToken) {
    return epic.accessToken;
  }

  const tokenData = await epicApiService.refreshAccessToken(epic.refreshToken);

  await profiles().patchProvider(userId, "epic", {
    accessToken: tokenData.access_token,

    accessTokenExpiresAt: new Date(tokenData.expires_at),

    refreshToken: tokenData.refresh_token,
  });

  return tokenData.access_token;
};

export default {
  getStatus,
  connect,
  disconnect,
  verifyConnection,
  verifyEpicToken,
  getLoginUrl,
  getValidAccessToken,
};
