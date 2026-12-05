import api from "../../../shared/api/axiosInstance";

// Accounts are linked to the cloud automatically at sign-up; the only call the UI still makes is "forgot password".
const forgotPassword = async (identifier: string) =>
  (await api.post<{ Status: string; Message: string }>("auth/forgot-password", { identifier }, { timeout: 20_000 })).data;

export default { forgotPassword };
